#import <AppKit/AppKit.h>
#import <CommonCrypto/CommonDigest.h>
#import <Security/Security.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdlib.h>
#include <string.h>
#include <signal.h>
#include <stdio.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>

static BOOL run(NSString *tool, NSArray<NSString *> *arguments) {
    NSTask *task = [NSTask new];
    task.executableURL = [NSURL fileURLWithPath:tool];
    task.arguments = arguments;
    task.standardInput = NSFileHandle.fileHandleWithNullDevice;
    task.standardOutput = NSFileHandle.fileHandleWithNullDevice;
    if (![task launchAndReturnError:nil]) return NO;
    [task waitUntilExit];
    return task.terminationStatus == 0;
}

static BOOL verifiedArchive(NSString *path, NSString *expected) {
    int fd = open(path.fileSystemRepresentation, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) return NO;
    struct stat info;
    if (fstat(fd, &info) || !S_ISREG(info.st_mode) || info.st_uid != getuid() || info.st_nlink != 1 || info.st_size <= 0 || info.st_size > INT_MAX) {
        close(fd);
        return NO;
    }
    CC_SHA256_CTX hash;
    CC_SHA256_Init(&hash);
    unsigned char buffer[65536], digest[CC_SHA256_DIGEST_LENGTH];
    ssize_t count;
    while ((count = read(fd, buffer, sizeof(buffer))) > 0)
        CC_SHA256_Update(&hash, buffer, (CC_LONG)count);
    close(fd);
    if (count < 0) return NO;
    CC_SHA256_Final(digest, &hash);
    NSMutableString *actual = [NSMutableString string];
    for (NSUInteger i = 0; i < sizeof(digest); i++) [actual appendFormat:@"%02x", digest[i]];
    return [actual isEqualToString:expected];
}

static BOOL samePublisher(NSString *current, NSString *next) {
    SecStaticCodeRef source = NULL, replacement = NULL;
    SecRequirementRef requirement = NULL;
    BOOL ok = NO;
    if (SecStaticCodeCreateWithPath((__bridge CFURLRef)[NSURL fileURLWithPath:current],
                                    kSecCSDefaultFlags, &source) == errSecSuccess &&
        SecStaticCodeCreateWithPath((__bridge CFURLRef)[NSURL fileURLWithPath:next],
                                    kSecCSDefaultFlags, &replacement) == errSecSuccess &&
        SecCodeCopyDesignatedRequirement(source, kSecCSDefaultFlags, &requirement) == errSecSuccess)
        ok = SecStaticCodeCheckValidity(replacement, kSecCSStrictValidate | kSecCSCheckNestedCode,
                                        requirement) == errSecSuccess;
    if (requirement) CFRelease(requirement);
    if (source) CFRelease(source);
    if (replacement) CFRelease(replacement);
    return ok;
}

static int lockUse(NSString *app, NSString *name) {
    NSString *path = [app stringByAppendingPathComponent:name];
    int fd = open(path.fileSystemRepresentation, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
    if (fd >= 0 && flock(fd, LOCK_EX | LOCK_NB) == 0) return fd;
    if (fd >= 0) close(fd);
    return -1;
}

#include "update-data.h"
#include "update-recovery.h"

static BOOL eligible(NSString *app, NSString *next, NSString *version) {
    NSString *current = releaseVersion(app);
    struct stat info;
    return current && [current compare:version options:NSNumericSearch] == NSOrderedAscending &&
        !lstat(next.fileSystemRepresentation, &info) && S_ISDIR(info.st_mode) &&
        [next.stringByResolvingSymlinksInPath isEqualToString:next] &&
        [releaseVersion(next) isEqualToString:version] &&
        samePublisher(app,next) &&
        run(@"/usr/sbin/spctl", @[@"--assess", @"--type", @"execute", next]);
}

// The helper never interprets EOF or a dead parent as consent to install.
static BOOL authorized(void) {
    const char ready[] = "KITE_UPDATE_PREPARED\n";
    if (write(STDOUT_FILENO,ready,sizeof(ready)-1) != sizeof(ready)-1) return NO;
    char command[9] = {};
    const char accepted[] = "KITE_UPDATE_ACCEPTED\n";
    return fgets(command,sizeof(command),stdin) && !strcmp(command,"INSTALL\n") &&
           write(STDOUT_FILENO,accepted,sizeof(accepted)-1) == sizeof(accepted)-1;
}

static BOOL waitForExit(pid_t parent) {
    for (int i = 0; i < 600; ++i) {
        if (kill(parent,0)) return errno == ESRCH;
        usleep(100000);
    }
    return NO;
}

static BOOL install(NSString *app, NSString *archive, NSString *version, NSString *hash,
                    pid_t parent, BOOL *exited) {
    NSFileManager *files = NSFileManager.defaultManager;
    NSString *stage = [app.stringByDeletingLastPathComponent stringByAppendingPathComponent:
        [@".kite-update-" stringByAppendingString:NSUUID.UUID.UUIDString]];
    NSString *next = [stage stringByAppendingPathComponent:@"Kite.app"];
    NSString *snapshot = [stage stringByAppendingPathComponent:@"download.zip"];
    struct stat installed;
    if (![app.pathExtension isEqualToString:@"app"] || !archive.isAbsolutePath ||
        ![archive.lastPathComponent isEqualToString:@"KiteDesktop-arm64.zip"] ||
        lstat(app.fileSystemRepresentation,&installed) || !S_ISDIR(installed.st_mode) ||
        mkdir(stage.fileSystemRepresentation,0700)) return NO;
    BOOL swapped = NO, success = NO;
    int outer = -1, inner = -1, marker = -1;
    @try {
        // Hash and expand the same private copy, not a mutable cache pathname.
        if (![files copyItemAtPath:archive toPath:snapshot error:NULL] ||
            !verifiedArchive(snapshot,hash) ||
            !run(@"/usr/bin/ditto", @[@"-x",@"-k",snapshot,stage]) ||
            unlink(snapshot.fileSystemRepresentation)) return NO;
        NSArray *entries = [files contentsOfDirectoryAtPath:stage error:NULL];
        if (entries.count != 1 || ![entries.firstObject isEqual:@"Kite.app"] ||
            !eligible(app,next,version)) return NO;
        NSString *candidate = candidateId(next);
        if (!candidate || !authorized() || !waitForExit(parent)) return NO;
        *exited = YES;
        outer = lockUse(app, @"Contents/Resources/.use-native.lock");
        inner = lockUse(app, @"Contents/Resources/native/.use-terminal.lock");
        struct stat current;
        if (outer < 0 || inner < 0 || lstat(app.fileSystemRepresentation,&current) ||
            current.st_ino != installed.st_ino || current.st_dev != installed.st_dev ||
            ![candidate isEqual:candidateId(next)] || !eligible(app,next,version) ||
            !syncParent(next)) return NO;
        marker = beginRecovery(app, stage);
        if (marker < 0 || stageData(app,next,NO) != DataStaged) return NO;
        if (renamex_np(app.fileSystemRepresentation, next.fileSystemRepresentation, RENAME_SWAP))
            return NO;
        swapped = YES;
        if (syncParent(next) && syncParent(app) && trialLaunch(app)) {
            success = unlink(markerPath(app).fileSystemRepresentation) == 0 && syncParent(app);
        }
        return success;
    } @finally {
        if (inner >= 0) close(inner);
        if (outer >= 0) close(outer);
        if (marker >= 0) close(marker);
        // Never delete the original after a failed exchange or failed trial.
        if (!swapped || success) [files removeItemAtPath:stage error:NULL];
    }
}

int main(int argc, const char **argv) {
    @autoreleasepool {
        signal(SIGPIPE,SIG_IGN);
        BOOL recovering = argc == 2 && !strcmp(argv[1],"--recover");
        if (!recovering && argc != 5) return 1;
        NSString *helper = NSProcessInfo.processInfo.arguments.firstObject.stringByResolvingSymlinksInPath;
        NSString *app = helper.stringByDeletingLastPathComponent.stringByDeletingLastPathComponent.stringByDeletingLastPathComponent;
        if (![helper hasSuffix:@".app/Contents/MacOS/KiteUpdate"] || !releaseVersion(app)) return 1;
        if (!recovering) {
            char *end;
            long parent = strtol(argv[1],&end,10);
            if (*end || parent <= 1 || parent > INT_MAX || parent != getppid()) return 1;
            BOOL exited = NO;
            if (install(app,@(argv[3]),@(argv[2]),@(argv[4]),(pid_t)parent,&exited)) return 0;
            // Preparation errors go back to the live UI; no relaunch on veto or EOF.
            if (!exited) return 1;
        }
        BOOL kept = NO;
        struct stat info;
        BOOL absent = lstat(markerPath(app).fileSystemRepresentation,&info) && errno == ENOENT;
        BOOL restored = absent || recover(app,&kept);
        BOOL opened = restored && run(@"/usr/bin/open", @[@"-n",app]);
        if (opened && recovering && !kept) return 0;
        [NSApplication sharedApplication];
        NSAlert *alert = [NSAlert new];
        alert.messageText = @"Kite 更新失败 / Kite update failed";
        alert.informativeText = kept
          ? @"无法无损回退，已保留新版与最新数据。 / Kept the newer app to preserve your data."
          : opened ? @"已重新打开 Kite。 / Kite has reopened."
                   : @"请重新打开 Kite 后重试。 / Reopen Kite and try again.";
        [alert runModal];
        return 1;
    }
}

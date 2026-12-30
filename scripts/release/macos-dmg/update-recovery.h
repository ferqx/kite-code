#pragma once
#include <poll.h>

// The marker is published before the exchange. Its inode identifies the old
// bundle even if the process dies between renamex_np and the next instruction.
static NSString *markerPath(NSString *app) {
    return [app stringByAppendingString:@".kite-recovery"];
}

static BOOL syncParent(NSString *app) {
    int fd = open(app.stringByDeletingLastPathComponent.fileSystemRepresentation,
                  O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (fd < 0) return NO;
    BOOL synced = fsync(fd) == 0;
    close(fd);
    return synced;
}

static int beginRecovery(NSString *app, NSString *stage) {
    struct stat old, next;
    NSString *candidate = [stage stringByAppendingPathComponent:@"Kite.app"];
    if (lstat(app.fileSystemRepresentation, &old) || !S_ISDIR(old.st_mode) ||
        lstat(candidate.fileSystemRepresentation, &next) || !S_ISDIR(next.st_mode) ||
        next.st_dev != old.st_dev) return -1;
    NSString *temporary = [stage stringByAppendingPathComponent:@"original"];
    NSString *record = [NSString stringWithFormat:@"%llu\n%@\n%llu",
        (unsigned long long)old.st_ino, stage.lastPathComponent, (unsigned long long)next.st_ino];
    NSData *bytes = [record dataUsingEncoding:NSUTF8StringEncoding];
    int fd = open(temporary.fileSystemRepresentation, O_CREAT | O_EXCL | O_WRONLY | O_CLOEXEC, 0600);
    if (fd < 0) return -1;
    if (flock(fd, LOCK_EX | LOCK_NB) || write(fd, bytes.bytes, bytes.length) != (ssize_t)bytes.length ||
        fcntl(fd, F_FULLFSYNC) || renamex_np(temporary.fileSystemRepresentation,
            markerPath(app).fileSystemRepresentation, RENAME_EXCL)) {
        close(fd);
        unlink(temporary.fileSystemRepresentation);
        return -1;
    }
    if (syncParent(app)) return fd;
    unlink(markerPath(app).fileSystemRepresentation);
    close(fd);
    return -1;
}

static BOOL recover(NSString *app, BOOL *keptNewer) {
    NSString *marker = markerPath(app);
    int fd = open(marker.fileSystemRepresentation, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) return NO;
    int outer = -1, inner = -1;
    @try {
        struct stat info, current, saved;
        if (flock(fd, LOCK_EX | LOCK_NB) || fstat(fd, &info) || !S_ISREG(info.st_mode) ||
            info.st_uid != getuid() || info.st_nlink != 1 || (info.st_mode & 0077) || info.st_size > 128 || info.st_size < 1 ||
            lstat(app.fileSystemRepresentation, &current) || !S_ISDIR(current.st_mode)) return NO;
        char data[129] = {};
        if (read(fd, data, sizeof(data)-1) != info.st_size) return NO;
        NSArray<NSString *> *fields = [[NSString stringWithUTF8String:data] componentsSeparatedByString:@"\n"];
        if (fields.count != 3 || ![fields[1] hasPrefix:@".kite-update-"] ||
            ![[NSUUID alloc] initWithUUIDString:[fields[1] substringFromIndex:13]]) return NO;
        ino_t original = (ino_t)strtoull(fields[0].UTF8String, NULL, 10);
        if (!original) return NO;
        if (current.st_ino != original) {
            if (current.st_ino != (ino_t)strtoull(fields[2].UTF8String, NULL, 10)) return NO;
            NSString *stage = [app.stringByDeletingLastPathComponent stringByAppendingPathComponent:fields[1]];
            NSString *previous = [stage stringByAppendingPathComponent:@"Kite.app"];
            if (![previous.stringByResolvingSymlinksInPath isEqual:previous] ||
                lstat(previous.fileSystemRepresentation, &saved) || !S_ISDIR(saved.st_mode) ||
                saved.st_ino != original || saved.st_dev != current.st_dev ||
                !samePublisher(app, previous) || !samePublisher(previous,app)) return NO;
            outer = lockUse(app, @"Contents/Resources/.use-native.lock");
            inner = lockUse(app, @"Contents/Resources/native/.use-terminal.lock");
            if (outer < 0 || inner < 0) return NO;
            const DataResult result = stageData(app, previous, YES);
            if (result == DataBlocked) return NO;
            if (result == DataKeepNewer) *keptNewer = YES;
            else if (renamex_np(app.fileSystemRepresentation,
                    previous.fileSystemRepresentation, RENAME_SWAP) || !syncParent(previous)) return NO;
        }
        return syncParent(app) && !unlink(marker.fileSystemRepresentation) && syncParent(app);
    } @finally {
        if (inner >= 0) close(inner);
        if (outer >= 0) close(outer);
        close(fd);
    }
}

static BOOL trialLaunch(NSString *app) {
    NSString *root = [app stringByAppendingPathComponent:@"Contents/Resources/native"];
    NSString *token = [NSUUID.UUID.UUIDString.lowercaseString
        stringByReplacingOccurrencesOfString:@"-" withString:@""];
    NSMutableDictionary *env = NSProcessInfo.processInfo.environment.mutableCopy;
    [env removeObjectsForKeys:@[@"NODE_PATH", @"NODE_OPTIONS", @"BUN_OPTIONS", @"ELECTRON_RUN_AS_NODE"]];
    env[@"KITE_DESKTOP_UPDATE_TRIAL"] = token;
    NSTask *task = [NSTask new];
    task.executableURL = [NSURL fileURLWithPath:[root stringByAppendingPathComponent:
        @"electron/Electron.app/Contents/MacOS/Electron"]];
    task.arguments = @[[root stringByAppendingPathComponent:@"app"]];
    task.standardInput = NSFileHandle.fileHandleWithNullDevice;
    task.environment = env;
    NSPipe *pipe = [NSPipe pipe];
    task.standardOutput = pipe;
    if (![task launchAndReturnError:nil]) return NO;
    struct pollfd input = {pipe.fileHandleForReading.fileDescriptor, POLLIN, 0};
    NSString *receipt = [NSString stringWithFormat:@"KITE_UPDATE_READY %@\n", token];
    NSMutableData *output = [NSMutableData data];
    NSTimeInterval deadline = NSProcessInfo.processInfo.systemUptime + 90;
    while (task.running && NSProcessInfo.processInfo.systemUptime < deadline) {
        int result = poll(&input, 1, 100);
        if (result < 0 && errno != EINTR) break;
        if (result <= 0) continue;
        char bytes[1024];
        ssize_t count = read(input.fd, bytes, sizeof(bytes));
        if (count <= 0) break;
        [output appendBytes:bytes length:count];
        if ([output rangeOfData:[receipt dataUsingEncoding:NSUTF8StringEncoding]
                         options:0 range:NSMakeRange(0, output.length)].location != NSNotFound) {
            sleep(2);
            return task.running;
        }
        if (output.length > 4096) [output replaceBytesInRange:NSMakeRange(0, 3072) withBytes:NULL length:0];
    }
    if (task.running) [task terminate];
    for (int i = 0; task.running && i < 100; ++i) usleep(100000);
    return NO;
}

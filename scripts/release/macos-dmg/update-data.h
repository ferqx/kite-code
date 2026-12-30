#pragma once

// Read from the actual bundle on disk. NSBundle may still cache the pre-swap
// Info.plist at the same URL after RENAME_SWAP.
static NSString *releaseVersion(NSString *app) {
    NSDictionary *info = [NSDictionary dictionaryWithContentsOfFile:
        [app stringByAppendingPathComponent:@"Contents/Info.plist"]];
    NSString *version = info[@"CFBundleShortVersionString"];
    if (![info[@"CFBundleIdentifier"] isEqual:@"com.kitecode.desktop"] ||
        ![info[@"CFBundleExecutable"] isEqual:@"KiteDesktop"] ||
        ![version isKindOfClass:NSString.class] || ![info[@"CFBundleVersion"] isEqual:version] ||
        ![[NSPredicate predicateWithFormat:@"SELF MATCHES %@",
           @"(0|[1-9][0-9]{0,4})(\\.(0|[1-9][0-9]{0,4})){2}"] evaluateWithObject:version])
        return nil;
    return version;
}

static NSString *candidateId(NSString *app) {
    NSData *manifest = [NSData dataWithContentsOfFile:[app stringByAppendingPathComponent:
        @"Contents/Resources/native/native-manifest.json"]];
    if (!manifest.length || manifest.length > UINT_MAX) return nil;
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(manifest.bytes, (CC_LONG)manifest.length, digest);
    NSMutableString *result = [NSMutableString string];
    for (NSUInteger i=0; i<sizeof(digest); i++) [result appendFormat:@"%02x",digest[i]];
    return result;
}

typedef enum { DataBlocked, DataStaged, DataKeepNewer } DataResult;

// Both directions use the newer signed app's catalogue. Neither GitHub nor
// the downloaded metadata supplies SQL, paths or the profile selection.
static DataResult stageData(NSString *from, NSString *to, BOOL rollback) {
    NSString *source = releaseVersion(from), *target = releaseVersion(to);
    NSString *a = candidateId(from), *b = candidateId(to);
    if (!source || !target || !a || !b || [a isEqual:b] ||
        [source compare:target options:NSNumericSearch] !=
            (rollback ? NSOrderedDescending : NSOrderedAscending)) return DataBlocked;
    NSString *owner = rollback ? from : to;
    NSString *root = [owner stringByAppendingPathComponent:@"Contents/Resources/native"];
    NSString *home = NSHomeDirectory();
    if (!home.isAbsolutePath) return DataBlocked;
    NSDictionary *profile = @{@"dataRoot":[home stringByAppendingPathComponent:@".kite-code/unified-agent"],
                              @"profile":@"default"};
    NSDictionary *pair = @{@"source":source,@"target":target,@"from":a,@"to":b};
    NSMutableArray *args = [NSMutableArray arrayWithObject:
        [root stringByAppendingPathComponent:@"app/profile-access.js"]];
    for (NSDictionary *record in @[profile,pair]) {
        NSData *json = [NSJSONSerialization dataWithJSONObject:record options:0 error:NULL];
        if (!json) return DataBlocked;
        [args addObject:[[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding]];
    }
    [args insertObject:@"--stage-desktop-data" atIndex:2];
    NSTask *task = [NSTask new];
    task.executableURL = [NSURL fileURLWithPath:[root stringByAppendingPathComponent:
        @"electron/Electron.app/Contents/MacOS/Electron"]];
    task.environment = @{@"ELECTRON_RUN_AS_NODE":@"1", @"HOME":home, @"PATH":@"/usr/bin:/bin",
                         @"LANG":@"en_US.UTF-8"};
    task.arguments = args;
    task.standardInput = NSFileHandle.fileHandleWithNullDevice;
    NSPipe *pipe = [NSPipe pipe];
    task.standardOutput = pipe;
    if (![task launchAndReturnError:NULL]) return DataBlocked;
    NSData *output = [pipe.fileHandleForReading readDataToEndOfFile];
    [task waitUntilExit];
    NSString *receipt = [[NSString alloc] initWithData:output encoding:NSUTF8StringEncoding];
    if (task.terminationReason != NSTaskTerminationReasonExit) return DataBlocked;
    if (!task.terminationStatus && [receipt isEqualToString:@"desktop-data-staged\n"]) return DataStaged;
    if (rollback && task.terminationStatus == 1 && [receipt isEqualToString:@"desktop-data-loss\n"])
        return DataKeepNewer;
    return DataBlocked;
}

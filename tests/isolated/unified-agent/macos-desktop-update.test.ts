import { expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { archiveApplication } from '../../../scripts/release/macos-dmg/package';

const mac = process.platform === 'darwin' ? test : test.skip;
mac(
  'native Mac helper, ZIP layout, explicit commit and recovery before the app exchange',
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite mac update-')));
    try {
      const src = resolve(import.meta.dir, '../../../scripts/release/macos-dmg');
      const app = join(root, 'Kite.app');
      mkdirSync(join(app, 'Contents/MacOS'), { recursive: true });
      const bin = join(app, 'Contents/MacOS/KiteDesktop');
      const helper = join(app, 'Contents/MacOS/KiteUpdate');
      const target = ['-mmacosx-version-min=13.5', '-O2'];
      const objc = [
        'clang',
        ...target,
        '-fobjc-arc',
        '-framework',
        'AppKit',
        '-framework',
        'Security',
      ];
      execFileSync('/usr/bin/xcrun', ['clang', ...target, join(src, 'launcher.c'), '-o', bin]);
      execFileSync('/usr/bin/xcrun', [...objc, join(src, 'update.m'), '-o', helper]);
      const plist = (
        version: string,
      ) => `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
   <key>CFBundleIdentifier</key><string>com.kitecode.desktop</string>
   <key>CFBundleExecutable</key><string>KiteDesktop</string>
   <key>CFBundleVersion</key><string>${version}</string>
   <key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`;
      writeFileSync(join(app, 'Contents/Info.plist'), plist('0.4.0'));
      symlinkSync('KiteDesktop', join(app, 'Contents/MacOS/link'));
      const zip = join(root, 'KiteDesktop-arm64.zip');
      await archiveApplication(app, zip);
      const out = join(root, 'expanded');
      mkdirSync(out);
      execFileSync('/usr/bin/ditto', ['-x', '-k', zip, out]);
      const copy = join(out, 'Kite.app/Contents/MacOS');
      expect(realpathSync(join(copy, 'link'))).toBe(join(copy, 'KiteDesktop'));
      expect(readFileSync(join(copy, 'KiteUpdate')).equals(readFileSync(helper))).toBe(true);
      writeFileSync(join(app, 'Contents/Info.plist'), plist('0.1.0'));
      // The test harness is a separate binary. Production has no test mode.
      const harness = join(root, 'fixture.m');
      writeFileSync(
        harness,
        `#define main kiteUpdaterMain
#include "update.m"
#undef main
int main(int argc, const char **argv) {
 @autoreleasepool {
   NSString *app = @(argv[1]);
   if (![releaseVersion(app) isEqualToString:@"0.1.0"]) return 2;
   NSString *stage = [app.stringByDeletingLastPathComponent stringByAppendingPathComponent:
     [@".kite-update-" stringByAppendingString:NSUUID.UUID.UUIDString]];
   NSString *next=[stage stringByAppendingPathComponent:@"Kite.app"];
   if (mkdir(stage.fileSystemRepresentation,0700) || mkdir(next.fileSystemRepresentation,0700)) return 3;
   int marker=beginRecovery(app,stage);
   if(marker<0)return 4;
   close(marker);
   BOOL kept=NO;
   if(!recover(app,&kept)||kept||!access(markerPath(app).fileSystemRepresentation,F_OK))return 5;
   return authorized()?0:6;
 }
}`,
      );
      const probe = join(root, 'probe');
      execFileSync('/usr/bin/xcrun', [...objc, '-I', src, harness, '-o', probe]);
      for (const input of ['', 'CANCEL\\n', 'INSTALL\\n']) {
        const child = spawnSync(probe, [app], { input, encoding: 'utf8', timeout: 10000 });
        expect(child.status, child.stderr).toBe(input === 'INSTALL\\n' ? 0 : 6);
        expect(child.stdout).toBe(
          'KITE_UPDATE_PREPARED\\n' + (input === 'INSTALL\\n' ? 'KITE_UPDATE_ACCEPTED\\n' : ''),
        );
      }
      const { createHash } = await import('node:crypto');
      const digest = createHash('sha256').update(readFileSync(zip)).digest('hex');
      const child = spawnSync(helper, [String(process.pid), '0.4.0', zip, digest], {
        encoding: 'utf8',
        input: 'INSTALL\\n',
        timeout: 15000,
      });
      expect(child.status, child.stderr).toBe(1);
      expect(child.stdout).toBe('');
      expect(readFileSync(join(app, 'Contents/Info.plist'), 'utf8')).toBe(plist('0.1.0'));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  90000,
);

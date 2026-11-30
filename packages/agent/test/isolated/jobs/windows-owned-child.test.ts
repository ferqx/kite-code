import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import { startWindowsOwnedChild } from '../../../src/platform/process/windows-owned-child';

test.skipIf(process.platform === 'win32')('Windows owned child import is inert on POSIX', () => {
  expect(() =>
    startWindowsOwnedChild({
      executable: 'C:\\trusted\\child.exe',
      argv: [],
      cwd: 'C:\\work',
      env: {},
      stdin: 'ignore',
    }),
  ).toThrow('windows_owned_child_unsupported');
});

test('Windows original HANDLE/Job creation, stdio completion and unknown close contract', () => {
  const module = fileURLToPath(
    new URL('../../../src/platform/process/windows-owned-child.ts', import.meta.url),
  );
  const code = `
import * as originalFFI from 'bun:ffi';
import {mock} from 'bun:test';
import assert from 'node:assert/strict';
assert.equal(typeof require('bun:ffi').dlopen,'function');
Object.defineProperty(process,'platform',{value:'win32'});
Object.defineProperty(process,'arch',{value:'x64'});
let error=0, next=1n, address=4096, loads=0, assigned=false, resumed=false;
let failClose, failAssign=false, blockedWrite=false, failMembership=false, failJobAccounting=false, currentRoot;
const handles=new Map(), memory=new Map(), calls=[], writes=[];
const ptr=value=>{const key=address;address+=65536;memory.set(key,value);return key;};
const bytes=value=>memory.get(Number(value));
const take=value=>{const h=next++;handles.set(h,value);return h;};
const sd=()=>{const slot=ptr(Buffer.alloc(32));return BigInt(slot);};
const processes=new Map([[42,{pid:42,birth:134123456789012345n,wait:258}]]);
const kernel={
 GetLastError:()=>error,
 CreateJobObjectW(sa,name){assert.equal(sa,null);assert.equal(name,null);assigned=false;resumed=false;calls.push('job');return Number(take({kind:'job',active:0}));},
 SetInformationJobObject(h,kind,value,size){assert.equal(kind,9);assert.equal(size,144);assert.equal(bytes(value).readUInt32LE(16),0x2000);calls.push('limits');return true;},
 QueryInformationJobObject(h,kind,value,size,length){if(kind===3){const p=bytes(value);p.writeUInt32LE(1,0);p.writeUInt32LE(1,4);p.writeBigUInt64LE(123n,8);bytes(length)[0]=16;return true;}assert.equal(kind,1);assert.equal(size,48);if(failJobAccounting){failJobAccounting=false;error=5;return false;}bytes(value).writeUInt32LE(handles.get(h).active,40);return true;},
 AssignProcessToJobObject(job,process){calls.push('assign');assert.equal(resumed,false);if(failAssign){error=5;return false;}assigned=true;handles.get(job).active=1;handles.get(process).job=job;return true;},
 TerminateJobObject(job){calls.push('terminate');handles.get(job).active=0;currentRoot.wait=0;return true;},
 InitializeProcThreadAttributeList(list,count,flags,size){assert.equal(count,1);bytes(size)[0]=64n;return list!==null;},
 UpdateProcThreadAttribute(list,flags,attribute,values,size){assert.equal(attribute,0x20002n);assert.equal(size,24n);const hs=bytes(values);assert.equal(hs.length,3);for(const h of hs)assert.ok(handles.get(h).inherit);handles.get(hs[0]).childStdin=true;return true;},
 DeleteProcThreadAttributeList(){calls.push('delete_attributes');},
 CreateProcessW(exe,command,pa,ta,inherit,flags,env,cwd,start,info){
  assert.equal(flags,0x08080404);assert.equal(inherit,true);assert.equal(bytes(start).readUInt32LE(0),112);assert.equal(bytes(start).readUInt32LE(60),0x101);assert.equal(bytes(start).readUInt16LE(64),0);
  assert.equal(bytes(exe).toString('utf16le'),'C:\\\\trusted\\\\child.exe\\0');
  assert.equal(bytes(command).toString('utf16le'), '"C:\\\\trusted\\\\child.exe" "a b" "q\\\\"z" "tail\\\\\\\\"\\0');
  assert.equal(bytes(env).toString('utf16le'),'EMPTY=\\0SELECTED=original\\0\\0');
  assert.equal(bytes(cwd).toString('utf16le'),'C:\\\\work\\0');
  calls.push('create_suspended');currentRoot={pid:123,birth:134123456789012999n,wait:258,code:23};
  processes.set(123,currentRoot);const root=take(currentRoot),thread=take({kind:'thread'});const p=bytes(info);p.writeBigUInt64LE(root,0);p.writeBigUInt64LE(thread,8);p.writeUInt32LE(123,16);return true;
 },
 ResumeThread(){assert.equal(assigned,true);resumed=true;calls.push('resume');return 1;},
 GetProcessId:h=>handles.get(h).pid,
 GetProcessTimes(h,start){bytes(start)[0]=handles.get(h).birth;return true;},
 WaitForSingleObject(h){const v=handles.get(h);return v.kind==='event'?(v.done?0:258):v.wait;},
 GetExitCodeProcess(h,code){assert.equal(handles.get(h).wait,0);bytes(code)[0]=handles.get(h).code;return true;},
 OpenProcess(access,inherit,pid){assert.equal(access,0x101000);assert.equal(inherit,false);return processes.has(pid)?Number(take(processes.get(pid))):0;},
 CreateToolhelp32Snapshot(flags,pid){assert.equal(flags,2);assert.equal(pid,0);return Number(take({kind:'snapshot'}));},
 Process32FirstW(h,entry){assert.equal(handles.get(h).kind,'snapshot');assert.equal(bytes(entry).readUInt32LE(0),568);bytes(entry).writeUInt32LE(123,8);bytes(entry).writeUInt32LE(100,32);return true;},
 Process32NextW(){error=18;return false;},
 IsProcessInJob(h,job,result){bytes(result)[0]=!failMembership&&handles.get(h).job===job?1:0;return true;},
 QueryFullProcessImageNameW(h,flags,out,size){const image=Buffer.from('C:\\\\trusted\\\\child.exe','utf16le');image.copy(Buffer.from(bytes(out).buffer));bytes(size)[0]=image.length/2;return true;},
 TerminateProcess(h){handles.get(h).wait=0;return true;},
 CloseHandle(h){calls.push(['close',h]);if(h===failClose){error=5;return false;}assert.ok(handles.delete(h));return true;},
 CreatePipe(read,write,sa){const pair={data:Buffer.from('完整尾部'),offset:0};bytes(read)[0]=take({kind:'read',pair,inherit:true});bytes(write)[0]=take({kind:'write',pair,inherit:true});return true;},
 SetHandleInformation(h,mask,flags){assert.equal(mask,1);assert.equal(flags,0);handles.get(h).inherit=false;return true;},
 PeekNamedPipe(h,data,size,read,available){const pair=handles.get(h).pair;const count=pair.data.length-pair.offset;if(count){bytes(available)[0]=count;return true;}error=109;return false;},
 ReadFile(h,out,size,read){const pair=handles.get(h).pair;const count=Math.min(size,pair.data.length-pair.offset);pair.data.copy(bytes(out),0,pair.offset,pair.offset+count);pair.offset+=count;bytes(read)[0]=count;return true;},
 CreateNamedPipeW(name,flags,mode,count,out,inSize,timeout,sa){assert.equal(flags,0x40080002);assert.equal(mode,8);assert.equal(count,1);assert.equal(bytes(sa).readUInt32LE(16),0);return Number(take({kind:'stdin',inherit:false}));},
 CreateFileW(name,access,share,sa){assert.equal(bytes(sa).readUInt32LE(16),1);return Number(take({kind:'child_stdin',inherit:true}));},
 ConnectNamedPipe(){error=535;return false;},
 CreateEventW(sa,manual,initial){assert.equal(manual,true);assert.equal(initial,false);return Number(take({kind:'event',done:false}));},
 WriteFile(h,data,size,count,overlap){const op=bytes(overlap),event=op.readBigUInt64LE(24);op.testCount=size;op.testBlocked=blockedWrite;writes.push(Buffer.from(bytes(data).subarray(0,size)));handles.get(event).done=!blockedWrite;error=997;return false;},
 GetOverlappedResult(h,overlap,count,wait){assert.equal(wait,false);const op=bytes(overlap);if(op.testBlocked&&!op.cancelled){error=996;return false;}if(op.cancelled){error=995;return false;}bytes(count)[0]=op.testCount;return true;},
 CancelIoEx(h,overlap){const op=bytes(overlap);op.cancelled=true;handles.get(op.readBigUInt64LE(24)).done=true;calls.push('cancel_io');return true;},
 GetCurrentProcess:()=>999,
 LocalFree(p){memory.delete(Number(p));return 0;},
};
const adv={
 OpenProcessToken(h,access,out){bytes(out)[0]=take({kind:'token'});return true;},
 GetTokenInformation(h,kind,out,size,length){bytes(length)[0]=32;if(out!==null)bytes(out).writeBigUInt64LE(888n,0);return out!==null;},
 ConvertSidToStringSidW(sid,out){bytes(out)[0]=BigInt(ptr(Buffer.from('S-1-5-21-1-2-3-4\\0','utf16le')));return true;},
 ConvertStringSecurityDescriptorToSecurityDescriptorW(text,version,out){assert.equal(bytes(text).toString('utf16le'),'O:S-1-5-21-1-2-3-4D:P(A;;FA;;;S-1-5-21-1-2-3-4)\\0');bytes(out)[0]=sd();return true;},
};
mock.module('bun:ffi',()=>({...originalFFI,ptr,toArrayBuffer(address,offset,length){return bytes(address).buffer.slice(bytes(address).byteOffset+offset,bytes(address).byteOffset+offset+length);},
 dlopen(name){loads++;assert.ok(['kernel32.dll','advapi32.dll'].includes(name));return{symbols:name==='kernel32.dll'?kernel:adv,close(){}};}}));
const {startWindowsOwnedChild,retainWindowsOwnedProcessObservation,WindowsOwnedChildStartError}=await import(${JSON.stringify(module)});
assert.equal(loads,0);
const input={executable:'C:\\\\trusted\\\\child.exe',argv:['a b','q"z','tail\\\\'],cwd:'C:\\\\work',env:{SELECTED:'original',EMPTY:''},stdin:'pipe'};
const child=startWindowsOwnedChild(input);
assert.deepEqual(calls.filter(x=>typeof x==='string').slice(0,5),['job','limits','create_suspended','assign','resume']);
assert.equal(child.pid,123);assert.equal(child.rootCreationTime,'134123456789012999');
assert.equal(child.readEvidence().root.exitCode,null);assert.equal(child.readEvidence().job.treeStopped,false);
assert.ok(Object.isFrozen(child.readEvidence().root));
assert.equal(child.readEvidence().job.terminationRequested,false);
failMembership=true;const priorHandles=handles.size;assert.throws(()=>child.retainMembers(),/member_membership_unknown/);assert.equal(handles.size,priorHandles+1);failMembership=false;
const members=child.retainMembers();assert.equal(members.length,1);assert.ok(Object.isFrozen(members));
const member=members[0];assert.equal(member.pid,123);assert.equal(member.parentPid,100);assert.equal(member.creationTime,child.rootCreationTime);assert.equal(member.executablePath,input.executable);assert.equal(member.inspect(),'alive');
await child.writeStdin(Buffer.from('original input'));assert.equal(Buffer.concat(writes).toString(),'original input');
const drain=async stream=>{const chunks=[];for await(const chunk of stream)chunks.push(Buffer.from(chunk));return Buffer.concat(chunks).toString();};
assert.equal(await drain(child.stdout),'完整尾部');assert.equal(await drain(child.stderr),'完整尾部');
await assert.rejects(drain(child.stdout),/output_consumer_conflict/);
blockedWrite=true;const pending=child.writeStdin(Buffer.from('cancel this'));const rejected=pending.catch(e=>e);
await new Promise(r=>setTimeout(r,10));
const proof=await child.stop({graceMs:0});assert.equal(proof.root.waitConfirmed,true);assert.equal(proof.root.exitCode,23);assert.equal(proof.job.activeProcesses,0);assert.equal(proof.job.treeStopped,true);assert.equal(proof.job.terminationRequested,true);assert.equal(member.inspect(),'dead');
assert.match((await rejected).message,/stdin_write/);assert.ok(calls.includes('cancel_io'));assert.equal(await child.exited,23);
const job=[...handles].find(([,v])=>v.kind==='job')[0];
const memberHandle=[...handles].filter(([,v])=>v===currentRoot).at(-1)[0];
failClose=memberHandle;assert.throws(()=>member.close(),/close_unknown/);assert.ok(handles.has(memberHandle));assert.ok(handles.has(job));assert.equal(member.inspect(),'uncertain');failClose=undefined;member.close();
const read=[...handles].find(([,v])=>v.kind==='read')[0];failClose=read;
await assert.rejects(child.close(),/close_unknown/);assert.ok(handles.has(job));assert.equal(child.readEvidence().closed,false);assert.equal(child.readEvidence().closeUnknown,true);
failClose=undefined;await child.close();assert.equal(member.inspect(),'uncertain');member.close();await child.close();assert.equal(child.readEvidence().closed,true);assert.equal(handles.size,0);
const owner=retainWindowsOwnedProcessObservation(42);assert.equal(owner.creationTime,'134123456789012345');assert.equal(owner.inspect(),'alive');
const first=processes.get(42);processes.set(42,{pid:42,birth:134123456789012346n,wait:258});assert.equal(owner.inspect(),'alive');first.wait=0;assert.equal(owner.inspect(),'dead');owner.close();assert.equal(owner.inspect(),'uncertain');
const unavailable=retainWindowsOwnedProcessObservation(99);assert.equal(unavailable.creationTime,undefined);assert.equal(unavailable.inspect(),'uncertain');unavailable.close();
failAssign=true;const before=calls.filter(x=>x==='resume').length;
let startError;try{startWindowsOwnedChild(input);}catch(error){startError=error;}assert.ok(startError instanceof WindowsOwnedChildStartError);assert.match(startError.cause.message,/assign/);await startError.cleanup;assert.equal(calls.filter(x=>x==='resume').length,before);assert.equal(handles.size,0);
failAssign=false;const unknown=startWindowsOwnedChild({...input,observeNaturalJobDrainUntil:Date.now()+2000});
currentRoot.code=0;currentRoot.wait=0;failJobAccounting=true;
const stopBefore=calls.filter(x=>x==='terminate').length;
await assert.rejects(unknown.exited,/job_query_unknown/);
assert.equal(calls.filter(x=>x==='terminate').length,stopBefore+1);
assert.equal(unknown.readEvidence().job.terminationRequested,true);
assert.equal(unknown.readEvidence().closeUnknown,true);
await unknown.close();assert.equal(handles.size,0);
console.log('windows_owned_child_contract_passed');
`;
  const result = spawnSync(process.execPath, ['-e', code], {
    encoding: 'utf8',
    timeout: 5000,
    env: { ...process.env, BUN_BE_BUN: undefined },
  });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toBe('');
  expect(result.stdout.trim()).toBe('windows_owned_child_contract_passed');
}, 10000);

test.skipIf(process.platform !== 'win32')(
  'Windows background children hide console windows while their piped output remains readable',
  async () => {
    const root = temporaryDirectory('kite-console-child-');
    const executable = join(root, 'probe.exe');
    const source = `using System; using System.Runtime.InteropServices; class ConsoleProbe {
      [StructLayout(LayoutKind.Sequential)] struct StartupInfo {
        public uint cb; public IntPtr reserved, desktop, title;
        public uint x, y, width, height, charsX, charsY, fill, flags;
        public ushort show, reservedBytes; public IntPtr reservedData, stdin, stdout, stderr;
      }
      [DllImport("kernel32.dll")] static extern void GetStartupInfo(out StartupInfo info);
      [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
      [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
      static void Main() { StartupInfo info; GetStartupInfo(out info);
        IntPtr window = GetConsoleWindow();
        Console.WriteLine("{0}:{1}:{2}", (info.flags & 1) != 0, info.show,
          window != IntPtr.Zero && IsWindowVisible(window)); }
    }`;
    const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
    const compiled = spawnSync(
      join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Add-Type -TypeDefinition ${quote(source)} -OutputAssembly ${quote(executable)} -OutputType ConsoleApplication`,
      ],
      { encoding: 'utf8', timeout: 10000, windowsHide: true },
    );
    expect(compiled.status, compiled.stderr).toBe(0);
    const child = startWindowsOwnedChild({
      executable,
      argv: [],
      cwd: process.cwd(),
      env: Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      ),
      stdin: 'ignore',
    });
    let output = '',
      error = '';
    const stdout = (async () => {
      for await (const chunk of child.stdout) output += Buffer.from(chunk).toString();
    })();
    const stderr = (async () => {
      for await (const chunk of child.stderr) error += Buffer.from(chunk).toString();
    })();
    const deadline = setTimeout(() => void child.stop({ graceMs: 0 }), 10000);
    try {
      expect(await child.exited).toBe(0);
      await Promise.all([stdout, stderr]);
      expect(error).toBe('');
      expect(output.trim()).toBe('True:0:False');
    } finally {
      clearTimeout(deadline);
      await child.close();
      await Promise.all([stdout, stderr]);
      removeTemporaryDirectory(root);
    }
  },
  25000,
);

test.skipIf(process.platform !== 'win32')(
  'Windows native original Job observes children and headless console hosts through full cleanup',
  async () => {
    const script = `const c=Bun.spawn([process.execPath,'-e','await Bun.stdin.text()'],{stdin:'pipe',stdout:'ignore',stderr:'ignore',windowsHide:true});console.log(JSON.stringify({pid:c.pid}));await Bun.stdin.text();c.stdin.end();if(await c.exited!==0)process.exit(2);`;
    const child = startWindowsOwnedChild({
      executable: process.execPath,
      argv: ['-e', script],
      cwd: process.cwd(),
      env: Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      ),
      stdin: 'pipe',
    });
    let output = '';
    const stdout = (async () => {
      for await (const chunk of child.stdout) output += Buffer.from(chunk).toString();
    })();
    const stderr = (async () => {
      for await (const _chunk of child.stderr) {
      }
    })();
    try {
      const deadline = Date.now() + 5000;
      while (!output.includes('\n') && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 5));
      const descendant = JSON.parse(output.trim()) as { pid: number };
      const members = child.retainMembers();
      const business = members.filter((member) => [child.pid, descendant.pid].includes(member.pid));
      expect(business.map((member) => member.pid).sort()).toEqual(
        [child.pid, descendant.pid].sort(),
      );
      for (const member of members) {
        expect(member.creationTime).toMatch(/^[1-9][0-9]*$/);
        expect(member.inspect()).toBe('alive');
        if (business.includes(member)) {
          expect(member.parentPid).toBe(member.pid === child.pid ? process.pid : child.pid);
          expect(member.executablePath.toLowerCase()).toBe(process.execPath.toLowerCase());
        } else {
          // Windows may own a headless console host for a no-window console process.
          expect(member.executablePath.toLowerCase().endsWith('\\conhost.exe')).toBe(true);
        }
      }
      await child.endStdin();
      expect(await child.exited).toBe(0);
      const proof = await child.stop({ graceMs: 0 });
      expect(proof.root.waitConfirmed).toBe(true);
      expect(proof.job.activeProcesses).toBe(0);
      expect(proof.root.exitCode).toBe(0);
      if (members.length === business.length) expect(proof.job.terminationRequested).toBe(false);
      await Promise.all([stdout, stderr]);
      for (const member of members) expect(member.inspect()).toBe('dead');
      await child.close();
      for (const member of members) expect(member.inspect()).toBe('uncertain');
      expect(child.readEvidence().closed).toBe(true);
    } finally {
      await child.close();
      await Promise.all([stdout, stderr]);
    }
  },
  10000,
);

test.skipIf(process.platform !== 'win32')(
  'Windows original Job opt-in observes only a bounded successful natural drain',
  async () => {
    const root = temporaryDirectory('kite-native-job-drain-');
    const executable = join(root, 'drain-probe.exe');
    // A minimal OS child (not Bun's child-process lifetime management) waits on a
    // private release marker, then drains or remains deliberately alive.
    const source = `
      using System;
      using System.Diagnostics;
      using System.IO;
      using System.Threading;
      class DrainProbe {
        static bool WaitFile(string path, int milliseconds) {
          var clock = Stopwatch.StartNew();
          while (!File.Exists(path) && clock.ElapsedMilliseconds < milliseconds) Thread.Sleep(2);
          return File.Exists(path);
        }
        static int Main(string[] args) {
          var path = args[1];
          var ready = path + ".ready";
          var release = path + ".release";
          if (args[0] == "child") {
            File.WriteAllText(ready, "ready");
            if (!WaitFile(release, 5000)) return 23;
            Thread.Sleep(Int32.Parse(args[2]));
            File.WriteAllText(path, "done");
            return 0;
          }
          string quote = ((char)34).ToString();
          var info = new ProcessStartInfo(typeof(DrainProbe).Assembly.Location,
            "child " + quote + path + quote + " " + args[2]);
          info.UseShellExecute = false;
          info.CreateNoWindow = true;
          using (var child = Process.Start(info)) {
            if (!WaitFile(ready, 2000)) return 24;
            Console.WriteLine(child.Id);
            Console.In.ReadToEnd();
            File.WriteAllText(release, "released");
            return Int32.Parse(args[3]);
          }
        }
      }`;
    const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
    const pairs = [
      { id: 'transient', delay: 45, observe: true, code: 0, forced: false },
      { id: 'default', delay: 45, observe: false, code: 0, forced: true },
      { id: 'persistent', delay: 2000, observe: true, code: 0, forced: true },
      { id: 'nonzero', delay: 45, observe: true, code: 9, forced: true },
      { id: 'explicit', delay: 2000, observe: true, code: null, forced: true },
    ];
    try {
      const compiled = spawnSync(
        join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Add-Type -TypeDefinition ${quote(source)} -OutputAssembly ${quote(executable)} -OutputType ConsoleApplication`,
        ],
        { encoding: 'utf8', timeout: 10000, windowsHide: true },
      );
      expect(compiled.status, compiled.stderr).toBe(0);
      for (const probe of pairs) {
        const marker = join(root, probe.id);
        const child = startWindowsOwnedChild({
          executable,
          argv: ['parent', marker, String(probe.delay), String(probe.code ?? 29)],
          cwd: root,
          env: Object.fromEntries(
            Object.entries(process.env).filter(
              (entry): entry is [string, string] => entry[1] !== undefined,
            ),
          ),
          stdin: 'pipe',
          ...(probe.observe ? { observeNaturalJobDrainUntil: Date.now() + 5000 } : {}),
        });
        let output = '';
        const stdout = (async () => {
          for await (const chunk of child.stdout) output += Buffer.from(chunk).toString();
        })();
        const stderr = (async () => {
          for await (const _chunk of child.stderr) {
          }
        })();
        try {
          const readyBy = Date.now() + 3000;
          while (!output.includes('\n') && Date.now() < readyBy) await Bun.sleep(5);
          expect(output.trim(), probe.id).toMatch(/^[1-9][0-9]*$/);
          const members = child.retainMembers();
          const known = members.find((member) => member.pid === Number(output.trim()));
          expect(known?.parentPid, probe.id).toBe(child.pid);
          expect(known?.inspect(), probe.id).toBe('alive');
          if (probe.code === null) await child.stop({ graceMs: 0 });
          else {
            await child.endStdin();
            expect(await child.exited, probe.id).toBe(probe.code);
          }
          await child.close();
          const proof = child.readEvidence();
          expect(proof.closeUnknown, probe.id).toBe(false);
          expect(proof.closed, probe.id).toBe(true);
          expect(proof.job.treeStopped, probe.id).toBe(true);
          expect(proof.job.activeProcesses, probe.id).toBe(0);
          expect(proof.job.terminationRequested, probe.id).toBe(probe.forced);
          expect(existsSync(marker), probe.id).toBe(!probe.forced);
        } finally {
          await child.close();
          await Promise.all([stdout, stderr]);
        }
      }
    } finally {
      removeTemporaryDirectory(root);
    }
  },
  15000,
);

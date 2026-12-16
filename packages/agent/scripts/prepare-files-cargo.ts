import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

const checksums: Record<string, string> = {
  'aarch64-apple-darwin': '63752a1919a3a4793173ec70f8f212621a7ce38ba6a246095984482f4de20f9f',
  'x86_64-apple-darwin': 'bc107f1fb0228de7fa32413c89c1b305cea9cd256e94b01150cd054128145429',
  'aarch64-unknown-linux-gnu': '9f608c142e0e38a78957d0661ba1dfaf0b6fb37184cfaa4b9a0aa57af6184282',
  'x86_64-unknown-linux-gnu': 'b1c8cb14e30889e7e2999e6b69e62d9e9b9ffc0f4df8180564d306d9680e6c55',
  'x86_64-pc-windows-msvc': '38027d51d69a5d05493627a0634dbea52d6cd793c8f072d2373d3f4163eec7db',
};

export async function installRustup(
  target: string,
  env: NodeJS.ProcessEnv,
  download: (url: string, options: RequestInit) => Promise<Response> = fetch,
) {
  const name = target.includes('windows') ? 'rustup-init.exe' : 'rustup-init';
  const url = `https://static.rust-lang.org/rustup/archive/1.29.3/${target}/${name}`;
  console.error(`[files-native] Downloading ${url}...`);
  const response = await download(url, { signal: AbortSignal.timeout(600000) });
  if (!response.ok) throw Error(`rustup download failed: HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== checksums[target])
    throw Error('rustup-init SHA-256 mismatch');
  const dir = mkdtempSync(join(tmpdir(), 'kite-rustup-'));
  try {
    const file = join(dir, name);
    writeFileSync(file, bytes, { mode: 0o700 });
    const child = Bun.spawn(
      [file, '-y', '--no-modify-path', '--profile', 'minimal', '--default-toolchain', 'none'],
      {
        env,
        stdout: 'ignore',
        stderr: 'inherit',
      },
    );
    if ((await child.exited) !== 0) throw Error('rustup installation failed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function prepareFilesCargo(target: string, crate: string, env: NodeJS.ProcessEnv) {
  const bin = join(env.CARGO_HOME || join(homedir(), '.cargo'), 'bin');
  const path = [env.PATH, bin].filter(Boolean).join(delimiter);
  const cargo = Bun.which('cargo', { PATH: path });
  let rustup = Bun.which('rustup', { PATH: path });
  if (!rustup && cargo) return [cargo];
  if (!rustup) {
    await installRustup(target, env);
    rustup = Bun.which('rustup', { PATH: bin });
    if (!rustup) throw Error(`rustup missing in ${bin}`);
  }
  const { toolchain } = Bun.TOML.parse(
    await Bun.file(join(crate, 'rust-toolchain.toml')).text(),
  ) as {
    toolchain: { channel: string };
  };
  const command = [rustup, 'run', toolchain.channel, 'cargo'];
  // Keep first-time toolchain downloads outside the native compilation timeout.
  const probe = Bun.spawn([...command, '--version'], {
    cwd: crate,
    env,
    stdout: 'ignore',
    stderr: 'ignore',
  });
  if ((await probe.exited) !== 0) {
    console.error(`[files-native] Installing Rust ${toolchain.channel}...`);
    const child = Bun.spawn(
      [
        rustup,
        'toolchain',
        'install',
        toolchain.channel,
        '--profile',
        'minimal',
        '--component',
        'rustfmt',
        '--no-self-update',
      ],
      {
        cwd: crate,
        env,
        stdout: 'inherit',
        stderr: 'inherit',
      },
    );
    if ((await child.exited) !== 0) throw Error(`Rust ${toolchain.channel} installation failed`);
  }
  return command;
}

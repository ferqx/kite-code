const version = '3.13.18';
const build = '20261124';
const origin = 'https://github.com';

// The archive and the resulting regular-file tree are pinned separately.
const releases = {
  'win32-x64': {
    triple: 'x86_64-pc-windows-msvc',
    archive: 'a455077dd29dd8637b3ab6d745fc0a210d3504a0dd6bd31195ce1e11a81ec9ae',
    tree: '453e7e111f95bc862233ef8f3d9eabb5a7d5c37ac20cb5a88fc03f1723ab9909',
    executable: 'python.exe',
  },
  'win32-arm64': {
    triple: 'aarch64-pc-windows-msvc',
    archive: 'cacad3e38a40d320a9c0ef604efba46b3126239eeaa7cd4ad8765af9382d7e21',
    tree: '1357c8b6343bd546a6cb6a53e0c4f152b5a7e659b406702cd78f7374866b92a8',
    executable: 'python.exe',
  },
  'darwin-x64': {
    triple: 'x86_64-apple-darwin',
    archive: 'bb16e167ec9e38368118ce3e43ba2c7852fea2cdba16e1852555a8997747f78a',
    tree: 'a0d64e55a7d21088b9b71a2ca0a24b197afc2496e69efb8e3d628cf68296a957',
    executable: 'bin/python3.13',
  },
  'darwin-arm64': {
    triple: 'aarch64-apple-darwin',
    archive: '296f0903cccda15a5c9d3d8393cd2204718aeffd9b095a00f812d75c7b1c0967',
    tree: 'b854fdcb8f642fa9c12b9b60b8928d1e167a9075972ad3a14ccd5e486d7fa0f6',
    executable: 'bin/python3.13',
  },
};

export function registryPythonRelease(platform = process.platform, arch = process.arch) {
  const name = `${platform}-${arch}`;
  if (!Object.hasOwn(releases, name)) return;
  const selected = releases[name as keyof typeof releases];
  return {
    ...selected,
    version,
    origin,
    url: `${origin}/astral-sh/python-build-standalone/releases/download/${build}/cpython-${version}%2B${build}-${selected.triple}-install_only_stripped.tar.gz`,
  };
}
export type RegistryPythonRelease = NonNullable<ReturnType<typeof registryPythonRelease>>;

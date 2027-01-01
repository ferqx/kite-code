import { basename, extname } from 'node:path';
import { AgentError } from '../../storage/types';

const extensions = new Set(
  `adb ads adoc asm astro awk bzl c cc cjs clj cljs cmake cmd coffee cpp cs csproj css csv cts cxx dart diff
  edn elm erl ex exs f90 fish fs fsi fsx go gradle gql graphql groovy h hcl hh hpp hrl html htm hxx ini
  java jl js json jsonc json5 jsx kt kts less lisp lock lua md markdown mdx mjs mm mts nix php pl pm
  proto ps1 psd1 psm1 py pyi r rb reg rs rst sass scala scss sh sln sql svg swift svelte tex tf tfvars
  toml ts tsx tsv txt v vb vhdl vue xml yaml yml zig zsh`.split(/\s+/),
);
const names = new Set(
  `.babelrc .bazelrc .clang-format .clang-tidy .dockerignore .editorconfig .eslintignore .eslintrc
  .gitattributes .gitconfig .gitignore .gitmodules .npmignore .npmrc .prettierignore .prettierrc
  .yarnrc agents brewfile build changelog cmakelists.txt codeowners contributing gemfile go.mod go.sum
  justfile license licence makefile notice procfile rakefile readme requirements.txt vagrantfile
  workspace`.split(/\s+/),
);

export const pdfHeaderSearchBytes = 1024;

export function isEngineeringTextPath(path: string): boolean {
  const leaf = basename(path).toLowerCase();
  const name = leaf.replace(/\.(?:example|sample|template)$/, '');
  return (
    names.has(name) ||
    /^(?:dockerfile|containerfile|makefile)(?:\.[a-z0-9_-]+)?$/.test(name) ||
    /^\.env(?:\.[a-z0-9_-]+)?$/.test(name) ||
    extensions.has(extname(name).slice(1))
  );
}

/** Match a PDF header line, allowing leading bytes while ignoring inline source literals. */
export function hasPdfHeader(bytes: Uint8Array): boolean {
  const header = Buffer.from(
    bytes.buffer,
    bytes.byteOffset,
    Math.min(bytes.byteLength, pdfHeaderSearchBytes),
  ).toString('latin1');
  return /(?:^|[\r\n])(?:\xef\xbb\xbf)?[ \t]*%PDF-[12]\.[0-9](?=$|[\r\n \t])/.test(header);
}

export function unsupportedFileRead(): AgentError {
  return new AgentError('unsupported_file_type', '不支持该文件格式读取');
}

export function checkTextSample(bytes: Uint8Array): void {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return;
  const size = Math.min(bytes.byteLength, 8192);
  let nonText = 0;
  for (let index = 0; index < size; index++) {
    const byte = bytes[index]!;
    if (
      !(
        byte === 9 ||
        byte === 10 ||
        byte === 13 ||
        (byte >= 32 && byte <= 126) ||
        (byte >= 128 && byte <= 253)
      )
    )
      nonText++;
  }
  if (nonText > size * 0.3) throw new AgentError('file_binary');
}

// Known binary containers stay outside the workspace text fallback even with ASCII contents.
export function canProbeWorkspaceText(path: string): boolean {
  return !/\.(?:bin|pdf|docx?|xlsx?|pptx?|zip|gz|tar|7z|rar|png|jpe?g|gif|webp|bmp|ico|exe|dll|so|dylib|wasm|sqlite|db)$/i.test(
    path,
  );
}

// Permission classification and both native/external adapters must agree before
// the first byte. A known binary alias on either side never enables probing.
export function textReadMode(path: string, actual = path) {
  if (isEngineeringTextPath(path) && isEngineeringTextPath(actual)) return 'text';
  return [path, actual].every((name) => isEngineeringTextPath(name) || canProbeWorkspaceText(name))
    ? 'probe'
    : 'unsupported';
}

export function checkWorkspaceTextProbeBytes(bytes: Uint8Array): void {
  if (bytes.some((byte) => byte === 127 || (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13)))
    throw unsupportedFileRead();
}

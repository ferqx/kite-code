pub mod proxy_channel;
pub mod read_lease;
pub mod process;
pub mod baseline;
pub mod private_dir;
pub mod private_volume;
pub mod acl;
pub mod appcontainer_profile;
pub mod direct_workspace;
pub mod job;
pub mod protected_paths;
pub mod protocol;
pub mod restricted_token;
pub mod resource_handle;

use std::io::Read;

/// Build the Windows command line for `bash --noprofile --norc -c <command>`
/// using the CommandLineToArgvW quoting rules so the entire user command is
/// delivered to bash as a single argument when it fits. A longer command
/// must be sent through stdin, followed by a NUL, before Bash executes it.
pub fn build_bash_command_line(bash_path: &str, command: &str) -> (String, bool) {
    // Git for Windows Bash can truncate its -c argument near 8 KiB even when
    // CreateProcessW accepts it. Bound the entire quoted line in UTF-8 bytes.
    const MAX_ARGV_BYTES: usize = 8 * 1024;
    const BOOTSTRAP: &str = r#"
IFS= read -r -d '' __kite_command || exit 126
eval "unset -v __kite_command
$__kite_command"
"#;
    let prefix = format!("{} --noprofile --norc -c", quote_argument(bash_path));
    let command_line = format!("{} {}", prefix, quote_argument(command));
    if command_line.len() < MAX_ARGV_BYTES {
        (command_line, false)
    } else {
        (format!("{} {}", prefix, quote_argument(BOOTSTRAP)), true)
    }
}

/// The exact user script arrives over the owned pipe as UTF-8. This keeps its
/// contents out of argv and supports scripts larger than the Win32 argv limit.
pub fn build_powershell_command_line(path: &str) -> String {
    const BOOTSTRAP: &str = r#"
$encoding = [System.Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = $encoding
[Console]::OutputEncoding = $encoding
$OutputEncoding = $encoding
$env:PSModulePath = $PSHOME + '\Modules'
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$length = [int]::Parse([Console]::In.ReadLine(), [Globalization.CultureInfo]::InvariantCulture)
$source = [Console]::In.ReadToEnd()
if ($source.Length -ne $length) { throw 'Incomplete PowerShell script' }
$script = [scriptblock]::Create($source)
$ast = $script.Ast
$application = $false
# A compound script can deliberately handle a nonzero native exit.
if (!$ast.ScriptRequirements -and !$ast.ParamBlock -and !$ast.BeginBlock -and !$ast.ProcessBlock -and
    !$ast.DynamicParamBlock -and !$ast.UsingStatements.Count -and $ast.EndBlock.Unnamed -and
    !$ast.EndBlock.Traps.Count -and $ast.EndBlock.Statements.Count -eq 1) {
  $pipeline = $ast.EndBlock.Statements[0]
  if ($pipeline -is [System.Management.Automation.Language.PipelineAst] -and $pipeline.PipelineElements.Count -eq 1) {
    $invocation = $pipeline.PipelineElements[0]
    if ($invocation -is [System.Management.Automation.Language.CommandAst] -and
        $invocation.InvocationOperator -ne [System.Management.Automation.Language.TokenKind]::Dot) {
      $name = $invocation.GetCommandName()
      if ($name) {
        $selected = $ExecutionContext.InvokeCommand.GetCommand($name, [System.Management.Automation.CommandTypes]::All)
        if ($selected -is [System.Management.Automation.AliasInfo]) { $selected = $selected.ResolvedCommand }
        $application = $selected -is [System.Management.Automation.ApplicationInfo]
      }
    }
  }
}
try {
  if (!$application) {
    # Match PowerShell's top-level -Command scope for inline scripts.
    # A child scope makes a function's $script: variables resolve elsewhere.
    # A script-block invocation itself resets $?. Capture it inside each root
    # block before returning, including return paths, without replacing an
    # explicit exit or treating a handled native failure as an unhandled one.
    $__kite_status_name = '__kite_execution_status_' + [Guid]::NewGuid().ToString('N')
    $ExecutionContext.SessionState.PSVariable.Set($__kite_status_name, $true)
    $__kite_source_with_status = $source
    $__kite_blocks = @($ast.DynamicParamBlock, $ast.BeginBlock, $ast.ProcessBlock, $ast.EndBlock)
    if ($ast.PSObject.Properties['CleanBlock']) { $__kite_blocks += $ast.CleanBlock }
    $__kite_blocks = $__kite_blocks | Where-Object { $_ } | Sort-Object { $_.Extent.StartOffset } -Descending
    foreach ($__kite_block in $__kite_blocks) {
      $__kite_nodes = @($__kite_block.Statements) + @($__kite_block.Traps) | Where-Object { $_ }
      if (!$__kite_nodes.Count) { continue }
      $__kite_start = ($__kite_nodes | Sort-Object { $_.Extent.StartOffset } | Select-Object -First 1).Extent.StartOffset
      $__kite_end = if ($__kite_block.Unnamed) { $source.Length } else { $__kite_block.Extent.EndOffset - 1 }
      $__kite_source_with_status = $__kite_source_with_status.Insert($__kite_end, "`n} finally { `${$__kite_status_name} = `$? }`n")
      $__kite_source_with_status = $__kite_source_with_status.Insert($__kite_start, "try {`n")
    }
    . ([scriptblock]::Create($__kite_source_with_status))
    if (!$ExecutionContext.SessionState.PSVariable.GetValue($__kite_status_name)) { exit 1 }
    exit 0
  }
  & $script
  $succeeded = $?
} catch [System.Management.Automation.CommandNotFoundException], [System.Management.Automation.ApplicationFailedException] {
  [Console]::Error.WriteLine("{0}: {1}", $_.Exception.GetType().Name, $_.Exception.Message)
  if ($_.Exception -is [System.Management.Automation.CommandNotFoundException]) { exit 127 }
  exit 126
} finally {
  # SilentlyContinue still records an actual lookup error. Report that
  # observation even on an explicit exit, without changing the script status.
  try {
    for ($__kite_index = 0; $__kite_index -lt [Math]::Min(16, $global:Error.Count); $__kite_index++) {
      $__kite_error = $global:Error[$__kite_index]
      if ($__kite_error.Exception -is [System.Management.Automation.CommandNotFoundException] -and
          $__kite_error.Exception.CommandName -match '^[^\p{Cc}\p{Cf}]{1,128}$') {
        [Console]::Error.WriteLine("Kite could not resolve command: {0}", $__kite_error.Exception.CommandName)
        break
      }
    }
  } catch {
    # Optional diagnostics must not replace the exit selected by the script.
  }
}
if ($LASTEXITCODE) { exit $LASTEXITCODE }
if (!$succeeded) { exit 1 }
"#;
    format!(
        "{} -NoLogo -NoProfile -NonInteractive -OutputFormat Text -Command {}",
        quote_argument(path),
        quote_argument(BOOTSTRAP)
    )
}
/// Quote one argument per the standard C runtime / CommandLineToArgvW rules:
/// wrap in quotes when it contains whitespace or quotes; escape embedded
/// quotes as `\"` and double backslashes that precede a quote.
pub fn quote_argument(argument: &str) -> String {
    if argument.is_empty() {
        return "\"\"".to_string();
    }
    // MSYS also splits unquoted line breaks. A script made entirely of
    // one-word commands must still reach bash -c as a single argument.
    let needs_quotes = argument
        .chars()
        .any(|character| character.is_whitespace() || character == '"');
    if !needs_quotes {
        return argument.to_string();
    }
    let mut output = String::with_capacity(argument.len() + 2);
    output.push('"');
    let mut backslashes = 0usize;
    for character in argument.chars() {
        if character == '\\' {
            backslashes += 1;
        } else if character == '"' {
            for _ in 0..backslashes * 2 {
                output.push('\\');
            }
            backslashes = 0;
            output.push('\\');
            output.push('"');
        } else {
            for _ in 0..backslashes {
                output.push('\\');
            }
            backslashes = 0;
            output.push(character);
        }
    }
    for _ in 0..backslashes * 2 {
        output.push('\\');
    }
    output.push('"');
    output
}

/// Hash the full pinned executable with the system provider. Windows 10
/// supplies a predefined algorithm handle. Each read owns a fresh hash.
pub fn sha256_reader(mut reader: impl Read) -> std::io::Result<String> {
    use windows::Win32::Security::Cryptography::{
        BCryptCreateHash, BCryptDestroyHash, BCryptFinishHash, BCryptHashData,
        BCRYPT_HASH_HANDLE, BCRYPT_SHA256_ALG_HANDLE,
    };
    let check = |status: windows::Win32::Foundation::NTSTATUS| {
        status.ok().map_err(std::io::Error::other)
    };
    let mut hash = BCRYPT_HASH_HANDLE::default();
    check(unsafe { BCryptCreateHash(BCRYPT_SHA256_ALG_HANDLE, &mut hash, None, None, 0) })?;
    let result = (|| -> std::io::Result<[u8; 32]> {
        let mut buffer = [0u8; 64 * 1024];
        loop {
            let read = reader.read(&mut buffer)?;
            if read == 0 {
                break;
            }
            check(unsafe { BCryptHashData(hash, &buffer[..read], 0) })?;
        }
        let mut digest = [0u8; 32];
        check(unsafe { BCryptFinishHash(hash, &mut digest, 0) })?;
        Ok(digest)
    })();
    check(unsafe { BCryptDestroyHash(hash) })?;
    Ok(result?.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Compute the SHA-256 (hex) of raw bytes.
pub fn sha256_hex(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    hasher.hex()
}

/// Minimal SHA-256 implementation (no external crypto dependency).
struct Sha256 {
    state: [u32; 8],
    buffer: [u8; 64],
    buffer_len: usize,
    total_len: u64,
}

impl Sha256 {
    fn new() -> Self {
        Sha256 {
            state: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
                0x5be0cd19,
            ],
            buffer: [0u8; 64],
            buffer_len: 0,
            total_len: 0,
        }
    }

    fn update(&mut self, mut data: &[u8]) {
        self.total_len += data.len() as u64;
        if self.buffer_len > 0 {
            let needed = 64 - self.buffer_len;
            let take = needed.min(data.len());
            self.buffer[self.buffer_len..self.buffer_len + take].copy_from_slice(&data[..take]);
            self.buffer_len += take;
            data = &data[take..];
            if self.buffer_len == 64 {
                let block = self.buffer;
                self.compress(&block);
                self.buffer_len = 0;
            }
        }
        while data.len() >= 64 {
            let mut block = [0u8; 64];
            block.copy_from_slice(&data[..64]);
            self.compress(&block);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buffer[..data.len()].copy_from_slice(data);
            self.buffer_len = data.len();
        }
    }

    fn finalize(mut self) -> [u8; 32] {
        let bit_length = self.total_len * 8;
        self.update(&[0x80]);
        while self.buffer_len != 56 {
            self.update(&[0x00]);
        }
        let mut length_bytes = [0u8; 8];
        length_bytes.copy_from_slice(&bit_length.to_be_bytes());
        self.update(&length_bytes);
        let mut digest = [0u8; 32];
        for (index, word) in self.state.iter().enumerate() {
            digest[index * 4..index * 4 + 4].copy_from_slice(&word.to_be_bytes());
        }
        digest
    }

    fn hex(self) -> String {
        let digest = self.finalize();
        let mut output = String::with_capacity(64);
        for byte in digest {
            output.push_str(&format!("{byte:02x}"));
        }
        output
    }

    fn compress(&mut self, block: &[u8; 64]) {
        const K: [u32; 64] = [
            0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
            0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
            0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
            0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
            0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
            0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
            0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
            0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
            0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
            0xc67178f2,
        ];
        let mut words = [0u32; 64];
        for (index, chunk) in block.chunks_exact(4).enumerate() {
            words[index] = u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
        }
        for index in 16..64 {
            let s0 = words[index - 15].rotate_right(7)
                ^ words[index - 15].rotate_right(18)
                ^ (words[index - 15] >> 3);
            let s1 = words[index - 2].rotate_right(17)
                ^ words[index - 2].rotate_right(19)
                ^ (words[index - 2] >> 10);
            words[index] = words[index - 16]
                .wrapping_add(s0)
                .wrapping_add(words[index - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = self.state;
        for (index, &k) in K.iter().enumerate() {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(k)
                .wrapping_add(words[index]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);
            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        self.state[0] = self.state[0].wrapping_add(a);
        self.state[1] = self.state[1].wrapping_add(b);
        self.state[2] = self.state[2].wrapping_add(c);
        self.state[3] = self.state[3].wrapping_add(d);
        self.state[4] = self.state[4].wrapping_add(e);
        self.state[5] = self.state[5].wrapping_add(f);
        self.state[6] = self.state[6].wrapping_add(g);
        self.state[7] = self.state[7].wrapping_add(h);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quote_argument_simple() {
        assert_eq!(quote_argument("bash.exe"), "bash.exe");
        assert_eq!(quote_argument(""), "\"\"");
    }

    #[test]
    fn quote_argument_with_spaces() {
        assert_eq!(quote_argument("hello world"), "\"hello world\"");
    }

    #[test]
    fn quote_argument_escapes_embedded_quotes() {
        assert_eq!(quote_argument("a\"b"), "\"a\\\"b\"");
    }

    #[test]
    fn quote_argument_doubles_backslashes_before_quote() {
        assert_eq!(quote_argument("a\\\\\"b"), "\"a\\\\\\\\\\\"b\"");
    }

    #[test]
    fn powershell_command_line_starts_without_a_profile_or_user_arguments() {
        let command = build_powershell_command_line("C:\\system directory\\powershell.exe");
        assert!(command.starts_with("\"C:\\system directory\\powershell.exe\" -NoLogo -NoProfile -NonInteractive -OutputFormat Text -Command "));
    }
    #[test]
    fn build_command_line_contains_single_dash_c() {
        let (line, from_stdin) = build_bash_command_line("C:\\vendor\\bash.exe", "echo hi");
        assert!(line.contains("--noprofile"));
        assert!(line.contains("--norc"));
        assert!(line.contains(" -c \"echo hi\""));
        assert!(!from_stdin);
    }

    #[test]
    fn bash_keeps_line_breaks_in_a_single_script_argument() {
        for script in ["true\nfalse", "true\r\nfalse"] {
            let (line, from_stdin) = build_bash_command_line("bash.exe", script);
            assert!(!from_stdin);
            assert_eq!(line, format!("bash.exe --noprofile --norc -c \"{script}\""));
        }
    }

    #[test]
    fn bash_uses_stdin_at_the_quoted_command_line_byte_limit() {
        let path = "C:\\vendor path\\bash.exe";
        let prefix = format!("{} --noprofile --norc -c ", quote_argument(path));
        let available = 8191 - prefix.len();
        let (line, from_stdin) = build_bash_command_line(path, &"a".repeat(available));
        assert_eq!(line.len(), 8191);
        assert!(!from_stdin);
        let (line, from_stdin) = build_bash_command_line(path, &"a".repeat(available + 1));
        assert!(from_stdin);
        assert!(line.contains("read -r -d ''"));
        assert!(line.len() < 8192);
        assert!(build_bash_command_line(path, &"中".repeat(3000)).1);
        assert!(build_bash_command_line(path, &"\"".repeat(5000)).1);
    }

    #[test]
    fn sha256_known_vector() {
        assert_eq!(
            sha256_bytes(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            sha256_bytes(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn pinned_image_digest_matches_at_block_edges_and_rejects_failed_reads() {
        for size in [0, 3, 65535, 65536, 65537, 196609] {
            let contents = vec![0x3c; size];
            assert_eq!(sha256_reader(&contents[..]).unwrap(), sha256_hex(&contents));
        }
        struct Broken;
        impl Read for Broken {
            fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
                Err(std::io::Error::other("test read failed"))
            }
        }
        assert!(sha256_reader((&b"partial"[..]).chain(Broken)).is_err());
    }

    fn sha256_bytes(data: &[u8]) -> String {
        let mut hasher = Sha256::new();
        hasher.update(data);
        hasher.hex()
    }
}
pub mod network_guard;

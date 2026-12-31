export const sensitive =
  /(?:^|[\\/=:])(?:\.env(?:\.[^/\\]*)?|\.ssh|\.aws|\.gnupg|\.npmrc|\.netrc|\.git-credentials|\.pypirc|credentials?(?:\.[^/\\]*)?|secrets?(?:\.(?:jsonc?|ya?ml|toml|txt|env|ini|xml))?|id_(?:rsa|dsa|ed25519|ecdsa)|[^/\\]+\.(?:pem|key|p12|pfx)|\.git[\\/]credentials)(?:[\\/]|$)/i;
// These reads need a permission decision instead of the automatic local read shortcut.
export const readReviewPath = new RegExp(
  sensitive.source + '|' + /(?:^|[\\/])\.git[\\/]config(?:[\\/]|$)/.source,
  'i',
);

export const security =
  /(?:^|[\\/])(?:\.git[\\/](?:hooks|config)|\.github[\\/]workflows|\.ssh[\\/]authorized_keys|\.bashrc|\.zshrc|\.profile|sudoers|LaunchAgents|CurrentVersion[\\/]Run)(?:[\\/]|$)/i;
export const resolverFile = /(?:^|[\\/])(?:etc[\\/](?:hosts|resolv\.conf)|hosts\.ics)$/iu;
/** Share the same path facts with native file operations. */
export function filePathHazards(path: string) {
  return {
    sensitive: sensitive.test(path),
    security: security.test(path) || resolverFile.test(path),
  };
}

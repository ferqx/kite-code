// Only publish installer sources that belong to the bundled CLI. The host
// launcher remains the execution entry point, even when these copies exist.
export const installerFiles = [
  'commands.ts',
  'dns.ts',
  'launcher.rs',
  'limits.ts',
  'main.ts',
  'metadata.ts',
  'network-errors.ts',
  'network.ts',
  'owned-directory.ts',
  'package.json',
  'proxy.ts',
  'publication.ts',
  'remote-skill-document.ts',
  'source.ts',
  'state.ts',
] as const;

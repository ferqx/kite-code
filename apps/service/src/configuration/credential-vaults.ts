import {
  ConfigurationError,
  type CredentialBackend,
  createCredentialVault,
  createOsCredentialBackend,
} from '@kite-ai/agent/config';

export interface CredentialStores {
  readonly models: ReturnType<typeof createCredentialVault>;
  readonly mcp: ReturnType<typeof createCredentialVault>;
  readonly profile: ReturnType<typeof createCredentialVault>;
}

/** Shared HOME configuration owns model references; Session/MCP credentials remain profile-owned. */
export function createCredentialStores(
  options: {
    profileAccessKey: string;
    userConfigurationPath?: string;
    credentialBackend?: CredentialBackend;
  },
  osBackend = (accountNamespace: string): CredentialBackend =>
    createOsCredentialBackend({ service: 'kite-agent', accountNamespace }),
): CredentialStores {
  const profileBackend =
    options.credentialBackend ?? osBackend(`profile-${options.profileAccessKey}`);
  // Legacy generic credential endpoints provide references to profile MCP
  // settings; both names intentionally designate the same existing owner.
  const profile = createCredentialVault({ backend: profileBackend });
  if (options.credentialBackend !== undefined || options.userConfigurationPath !== undefined)
    return { models: profile, mcp: profile, profile };

  // Preserve the original shared user-models owner across profile changes.
  // The profile-only regression must be repaired by explicitly re-saving the
  // affected credentials, not by looking in another owner after revocation.
  const shared = osBackend('user-models');
  const backend: CredentialBackend = {
    kind: 'os',
    put: (id, secret) => shared.put(id, secret),
    resolve: (id) => shared.resolve(id),
    async status(id) {
      try {
        const value = await shared.resolve(id);
        return value ? 'available' : 'unavailable';
      } catch {
        try {
          return (await shared.status?.(id)) === 'locked' ? 'locked' : 'unavailable';
        } catch {
          return 'unavailable';
        }
      }
    },
    async remove(id) {
      if ((await shared.resolve(id)) !== null) {
        await shared.remove(id);
        if ((await shared.resolve(id)) !== null)
          throw new ConfigurationError('credential_unavailable');
      }
    },
  };
  return { models: createCredentialVault({ backend }), mcp: profile, profile };
}

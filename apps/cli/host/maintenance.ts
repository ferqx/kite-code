import type { MaintenanceCLIArguments } from '../src/arguments';

export const maintenanceHelp = [
  'Offline maintenance (DB/media + separate raw config/MCP sources/Desktop UI/TUI drafts; vault excluded):',
  'maintenance backup --data-root <absolute> --profile <name> --destination <absolute>',
  'maintenance inspect <absolute-backup-directory>',
  'maintenance gc --data-root <absolute> --profile <name> --expected-store <observed-id> [--grace-period-ms <at-least-86400000>]',
  'maintenance compact-model-bodies --data-root <absolute> --profile <name> [--limit <1..256>] [--apply --expected-store <observed-id>]',
  'maintenance approval-archive --data-root <absolute> --profile <name> --expected-store <observed-id> [--archive-mode estimate|archive|expand]',
  'maintenance status --data-root <absolute> --profile <name>',
  'maintenance restore <absolute-backup-directory> --data-root <absolute> --profile <name> --expected-store <observed-id> --confirm-data-loss',
  'maintenance reconcile --data-root <absolute> --profile <name> --restore-id <observed-id> --journal-digest <observed-sha256> --decision complete|rollback --confirm-data-loss',
  'Restore preserves the current directory separately; uncollected private files are omitted; raw configuration may contain sensitive content. This is not complete W19 qualification.',
].join('\n');

/** Offline host leaf: no Service, Client connection, Provider or automatic reconciliation. */
export async function runSelectedMaintenance(input: {
  arguments: MaintenanceCLIArguments;
  write: (line: string) => void;
  signal?: AbortSignal;
}): Promise<number> {
  const args = input.arguments;
  input.signal?.throwIfAborted();
  const {
    createProfileBackup,
    compactProfileModelBodies,
    maintainApprovalInputArchive,
    collectProfileGarbage,
    inspectProfileBackup,
    inspectProfileRestore,
    restoreProfileBackup,
    reconcileProfileRestore,
  } = await import('@kite-ai/agent/maintenance');
  const coverage = {
    included: [
      'sqlite_database',
      'referenced_immutable_media',
      'raw_profile_configuration',
      'raw_profile_mcp_configuration',
      'raw_profile_mcp_source_approvals',
      'raw_profile_mcp_auth_bindings',
      'desktop_private_sqlite',
      'tui_recovery_intents',
      'caller_intents',
      'file_recovery_intents',
      'mcp_selection_intents',
      'mcp_connection_intents',
      'mcp_source_approval_intents',
      'mcp_reconnection_intents',
      'mcp_source_mutation_intents',
      'tui_private_drafts',
      'tui_display_preferences',
      'skill_workflow_configuration',
    ],
    excluded: [
      'credential_vault',
      'credentials',
      'uncollected_host_private_files',
      'coordination',
      'locks',
    ],
    profileComplete: false,
    desktopUi: {
      path: 'desktop-private/data.sqlite',
      supportedUserVersions: [1, 2, 3, 4, 5, 6, 7, 8, 9],
    },
    mcpConfiguration: { path: 'mcp.json', rawBytes: true },
    mcpApprovals: { path: 'mcp-approvals.json', rawBytes: true },
    mcpAuthBindings: { path: 'mcp-auth-bindings.json', rawBytes: true },
    tuiRecovery: { path: 'ui/recovery.json', format: { version: 1 } },
    callerIntents: { path: 'ui/caller-intents.json', format: { version: 1 } },
    fileRecoveryIntents: { path: 'ui/file-recovery-intents.json', format: { version: 1 } },
    mcpSelectionIntents: { path: 'ui/mcp-selection-intents.json', format: { version: 1 } },
    mcpConnectionIntents: { path: 'ui/mcp-connection-intents.json', format: { version: 1 } },
    mcpSourceApprovalIntents: {
      path: 'ui/mcp-source-approval-intents.json',
      format: { version: 1 },
    },
    mcpSourceMutationIntents: {
      path: 'ui/mcp-source-mutation-intents.json',
      format: { version: 1 },
    },
    mcpReconnectionIntents: { path: 'ui/mcp-reconnection-intents.json', format: { version: 1 } },
    tuiUi: { path: 'ui/tui.json', format: { version: 1 } },
    tuiPreferences: { path: 'ui/preferences.jsonc', rawBytes: true },
    skillWorkflowConfiguration: { path: 'skill-workflow.jsonc', rawBytes: true },
    configurationMayContainSensitiveContent: true,
  };
  const emit = (result: Record<string, unknown>) =>
    input.write(
      JSON.stringify({ kind: 'offline_maintenance', action: args.action, coverage, ...result }),
    );
  if (args.action === 'inspect') {
    const backup = await inspectProfileBackup({
      directory: args.directory,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    emit({ status: 'verified', backup });
    return 0;
  }
  const profile = { dataRoot: args.dataRoot, profile: args.profile };
  if (args.action === 'gc') {
    const gc = await collectProfileGarbage({
      profile,
      expectedStoreId: args.expectedStoreId,
      gracePeriodMs: args.gracePeriodMs,
      signal: input.signal,
    });
    emit({ status: 'collected', gc });
    return 0;
  }
  if (args.action === 'approval-archive') {
    const result = await maintainApprovalInputArchive({
      profile,
      expectedStoreId: args.expectedStoreId,
      mode: args.mode,
      signal: input.signal,
    });
    emit({ status: result.mode, archive: result });
    return 0;
  }
  if (args.action === 'compact-model-bodies') {
    const result = await compactProfileModelBodies({
      profile,
      expectedStoreId: args.expectedStoreId,
      apply: args.apply,
      limit: args.limit,
      signal: input.signal,
    });
    emit({ status: result.outcome, compaction: result });
    return 0;
  }
  if (args.action === 'status') {
    emit({ status: 'observed', restore: inspectProfileRestore({ profile }) });
    return 0;
  }
  if (args.action === 'backup') {
    const backup = await createProfileBackup({
      profile,
      destinationRoot: args.destinationRoot,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    emit({ status: 'verified', backup });
    return 0;
  }
  if (args.action === 'restore') {
    // This immutable inspected proof binds the user's selected path before any publication.
    const backup = await inspectProfileBackup({
      directory: args.directory,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    const restored = await restoreProfileBackup({
      profile,
      expectedStoreId: args.expectedStoreId,
      backup,
      intent: 'replace_with_selected_backup',
      ...(input.signal ? { signal: input.signal } : {}),
    });
    emit({
      status: restored.outcome,
      ...restored,
      newProfileOmits: ['credentials', 'credential_vault', 'uncollected_host_private_files'],
      previousDirectoryPreserved: true,
    });
    return 0;
  }
  const restored = await reconcileProfileRestore({
    profile,
    restoreId: args.restoreId,
    expectedJournalDigest: args.journalDigest,
    decision: args.decision,
  });
  emit({
    status: restored.outcome,
    ...restored,
    preservedDirectoryRole:
      restored.outcome === 'restored' ? 'previous_profile' : 'restore_candidate',
  });
  return 0;
}

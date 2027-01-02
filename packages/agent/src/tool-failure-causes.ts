// Fixed public explanations only. These descriptions neither establish effects nor grant retries.
export const additionalFailureExplanations: Readonly<Record<string, string>> = {
  invalid_ask_user_arguments:
    'The question arguments are invalid. Supply one to three questions. Omit options or pass an empty array for a free-text question, or provide three to four labeled and described options for a choice question. If present, multiple must be a boolean. Set recommended: true on at most one option per question.',
  invalid_ask_user_answer:
    'The received answer does not match the original question. Check the original answer format and preserve the user’s input.',
  cancel_requested:
    'The request was cancelled. Check its original response before deciding how to continue; do not automatically repeat it.',
  execution_cancel_requested:
    'The request was cancelled. Check its original response before deciding how to continue; do not automatically repeat it.',
  superseded_by_user_input:
    'New user input made the earlier decision out of date. Review the current task before choosing the next operation; do not automatically repeat the earlier request.',
  skill_text_limit:
    'The skill text is not an accepted regular text file or exceeded its supported reading limit. Check the original file and configured limit.',
  skill_text_invalid:
    'The skill text is not valid supported UTF-8 text. Preserve the original bytes; do not use a partial or guessed decoding.',
  skill_metadata_limit:
    'The skill metadata exceeds the supported name or required-capability limits. Check its declared metadata.',
  skill_resource_limit:
    'The skill declares more resources than the configured limit permits. Check the declared resource list and host limit.',
  web_input_invalid:
    'The web request arguments are invalid. Check the URL and declared positive integer timeout and content limits.',
  web_timeout:
    'The web request exceeded its time limit. Inspect the original result before deciding how to continue.',
  web_response_too_large:
    'The web response exceeds the supported reading limit. Do not present a partial response as complete content.',
  web_encoding_unsupported:
    'The web response uses an unsupported content encoding. Do not invent decoded page contents.',
  web_redirect_loop:
    'The web response redirected to an address already visited by this request. Inspect the redirect result without changing targets to bypass restrictions.',
  web_robots_denied:
    'The website robots policy does not permit this fetch. Respect that restriction rather than bypassing it.',
  web_parser_unavailable:
    'The web content parser is unavailable. The original page has not been accepted as parsed content.',
  web_content_unavailable:
    'Readable page content could not be extracted from the web response. Do not invent a page summary.',
  web_artifact_unavailable:
    'The response storage required for the complete web result is unavailable. Do not substitute a truncated result for the full response.',
  web_cancelled:
    'The web request was cancelled. Check its original response before deciding how to continue; do not repeat it automatically.',
  planning_invalid_record:
    'The saved plan data has an invalid structure. Inspect the current plan and preserve the original data.',
  planning_invalid_input:
    'The plan request has invalid arguments. Check the declared fields and required nonempty text.',
  planning_record_version_unavailable:
    'The saved plan data uses an unsupported format version. Preserve it and report the incompatibility.',
  planning_identity_conflict:
    'The same plan record identity already refers to different data. Inspect the original record rather than rebinding its identity.',
  planning_information_proof_unavailable:
    'The required question or plan-review confirmation cannot be verified with the available interface. Report the unavailable confirmation.',
  planning_information_proof_invalid:
    'The recorded answer or plan-review confirmation does not match the current request. Check the original confirmation; do not treat a stale answer as approval.',
  planning_run_mismatch:
    'The plan request does not match the current task context. Check the current plan and its accepted requirements.',
  planning_review_body_invalid:
    'The supplied plan-review body does not match the exact current plan or its saved content. Check the original review body and current plan.',
  planning_review_body_unavailable:
    'The complete plan-review content cannot be read or stored with the available interface. Report the unavailable review content.',
  plan_version_conflict:
    'The supplied plan version no longer matches the expected version. Read the current plan before deciding on another authorized update.',
  plan_file_changed:
    'The plan file changed from its expected contents or identity. Inspect the current file and original update before further plan changes.',
  plan_file_missing:
    'The expected plan file is missing. Inspect the original plan reference and saved plan state.',
  plan_file_invalid:
    'The plan file path, contents or baseline do not satisfy the plan-file contract. Check the exact current plan file.',
  plan_file_recovery_required:
    'The plan file and saved plan state require reconciliation. Check the original update before further plan changes.',
  file_baseline_conflict:
    'The supplied complete-file baseline or create-only condition does not match the target. Check the original result and authorized current file before another separately authorized change.',
  plan_steps_invalid:
    'The proposed plan steps do not satisfy the declared plan structure. Check the step identifiers and required fields.',
  plan_step_id_duplicate:
    'Two or more plan steps use the same id. Give each step a unique id before proposing the plan again.',
  source_not_found:
    'No selected service matches that name and origin. Use search_tools with type source to look up the service and use its exact server_id. No connection was attempted.',
  ambiguous_source:
    'More than one selected service matches that name. Use search_tools with type source and choose the exact server_id. No connection was attempted.',
  tool_search_cursor_invalid:
    'This tool page is invalid or the query or catalogue changed. Repeat the search without cursor and only use next_cursor for the same filters.',
  mcp_source_cursor_invalid:
    'This source page is invalid or outdated. Start with type source without cursor.',
  mcp_connection_failed:
    'The selected MCP service failed to connect. Check the service connection before another attempt. This does not mean the service has no matching tools.',
  mcp_connection_unavailable:
    'The selected MCP connection is unavailable. Check the current connection in the client before using this service.',
  mcp_source_stale:
    'The MCP source changed after this connection was established. Ask the user to reconnect the source from the client before using its current tools.',
  mcp_connection_in_progress:
    'The original connection request is still running. This call started no additional transport. Use the original result when it arrives.',
  mcp_historical_connection_unavailable:
    'No current MCP connection matches the saved reference. Ask the user to open MCP settings in the client and connect or reconnect the server. Use the current tools once the client confirms the connection is ready.',
  plan_identity_mismatch:
    'The supplied plan identity, version or digest does not match the current plan. Read the current plan before deciding how to continue.',
  plan_missing:
    'The requested saved plan is unavailable. Check the original plan reference and current plan state.',
  plan_step_missing:
    'The requested step does not exist in the current plan. Check the current step identifiers.',
  plan_progress_conflict:
    'The saved plan progress changed since the supplied revision. Read the current progress before deciding on another authorized update.',
  plan_progress_reference_unavailable:
    'Kite could not verify the progress revision for this update. No step status was changed. Preserve the results of operations that already ran.',
  plan_reference_unavailable:
    'Kite could not verify the current plan against the version visible when this operation was requested. Check the latest plan before continuing.',
  plan_step_start_required:
    'The approved plan has not started. Call update_plan_progress with status running for the first implementation step and wait for the update to succeed before executing it.',
  plan_progress_read_required:
    'The approved plan has recorded progress that could not be verified for this decision. Use the verified plan progress in the current runtime context before choosing another operation. If progress is still unavailable, report the uncertainty and do not repeat earlier work to recover evidence.',
  plan_terminal_rollback:
    'A completed plan step cannot be moved back to an unfinished status. Preserve its confirmed completion evidence.',
  plan_compensation_evidence_required:
    'Marking a completed step as compensated requires distinct evidence of the compensating action. Preserve the original completion evidence.',
  plan_execution_evidence_required:
    'The proposed completed step lacks a suitable verified successful tool result. Check the original result and its connection to the plan.',
  plan_execution_scope_mismatch:
    'The supplied tool result does not belong to the required plan scope. Check its original source rather than substituting an unrelated success.',
  plan_steps_incomplete:
    'Required plan steps are not all completed. Check the current progress before claiming the plan is complete.',
  plan_requirement_missing:
    'A required plan obligation cannot be found in the current saved state. Inspect the current plan requirements.',
  plan_completion_evidence_required:
    'Required plan-completion evidence is not satisfied. Check the remaining requirements and verified progress before claiming completion.',
  record_revision_conflict:
    'The saved record changed since the supplied revision. Read its current revision before deciding on another authorized update.',
  extension_record_format_unavailable:
    'The saved data format is not supported by the current tool. Preserve the original data and report the incompatibility.',
};

// Only verified pre-dispatch reasons qualify. A tool can return identical text as ordinary data.
export const denialExplanations: Readonly<Record<string, string>> = {
  private_html_preview:
    'The private HTML preview was not read. Do not request wider access. Use the original document checks and report any unverified layout. A valid attachment can still be published unless visual verification was required before delivery.',
  readonly_scope_unavailable:
    'The command could not be verified as a read-only workspace operation. Check the shell quoting and file paths. For PowerShell rg patterns, use \\x22 for a literal double quote. You can read authorized project files individually.',
  shell_workdir_unavailable:
    'The requested workdir is unavailable. Check that it exists, is a directory, and is accessible. Omit workdir only if the session default directory is the intended location.',
  shell_network_permission_required:
    'The PowerShell command needs network access outside the requested network scope.',
  shell_filesystem_permission_required:
    'The PowerShell command would write outside the requested filesystem scope.',
  shell_powershell_delegation_unsupported:
    'This form of process delegation is unsupported in the managed PowerShell session.',
  unsupported_shell_configuration: 'The configured shell is unsupported for this operation.',
  windows_native_detached_authorization_unavailable:
    'Authorization for a detached Windows command is unavailable in the current mode.',
  computer_target_unavailable: 'The requested desktop control target could not be verified.',
  macos_gui_shell_unavailable: 'Desktop access through the macOS shell is unavailable.',
  worktree_read_only_task: 'This read-only task permits listing worktrees but not changing them.',
  worktree_execution_root_unavailable: 'The worktree execution directory could not be verified.',
  invalid_worktree_arguments:
    'Check the worktree action and its arguments against the tool schema.',
  worktree_permission_denied: 'The requested worktree operation is outside the permitted scope.',
  worktree_asset_changed: 'The resources needed for this worktree operation could not be verified.',
  worktree_worker_unavailable: 'The worktree worker is unavailable on this host.',
  git_not_found: 'No usable Git executable was found for this operation.',
  ELOOP: 'The path could not be resolved because of a symbolic link. Check the authorized path.',
  file_changed: 'The file changed during inspection. Verify the current file before continuing.',
  file_preparation_changed: 'The prepared file operation no longer matches the current target.',
  file_target_unavailable: 'The requested file target is unavailable.',
  file_dispatch_scope_unavailable:
    'The authorized scope for this file operation could not be verified.',
  file_read_failed: 'The file could not be read. Check its path and accessibility.',
  file_io_failed: 'The filesystem could not complete the requested file operation.',
  image_read_failed: 'The image could not be read. Check its path and accessibility.',
  permission_policy_invalid: 'The permission policy could not be validated.',
  capability_metadata_invalid: 'The requested capability could not be validated.',
  capability_unavailable: 'The requested capability is unavailable in this environment.',
  permission_control_changed: 'The permission settings changed during authorization.',
  invalid_permission_control_reads: 'The current permission settings could not be verified.',
  parent_child_permission_denied:
    'The operation exceeds the permissions shared by the parent and child agents.',
  approval_required: 'The operation requires approval under the current policy.',
  auto_check_required: 'The operation requires an automatic approval check.',
  auto_check_unavailable: 'The automatic approval check is unavailable.',
  browser_disabled_by_host: 'Browser control is disabled by the host.',
  browser_executor_unavailable: 'The browser code executor is unavailable.',
  browser_runtime_unavailable: 'The browser runtime is unavailable.',
  browser_executable_unavailable: 'The browser executable is unavailable.',
  browser_process_boundary_unavailable: 'The required browser process isolation is unavailable.',
  browser_native_platform_unavailable: 'The native browser is unsupported on this platform.',
  browser_private_directory_unavailable: 'The browser private directory is unavailable.',
  browser_native_sandbox_unavailable: 'The required native browser sandbox is unavailable.',
  browser_native_sandbox_unknown: 'The native browser sandbox could not be verified.',
  mcp_source_scope_invalid: 'The MCP source could not be verified for this task.',
  mcp_server_not_selected: 'The MCP server is not selected for this task.',
  mcp_connection_client_managed: 'The client manages this MCP connection.',
  mcp_registry_package_config_required: 'The MCP package requires configuration before use.',
  mcp_source_host_unbound: 'The MCP source is not bound to the current host.',
  mcp_definition_version_unavailable: 'The requested MCP definition version is unavailable.',
  mcp_definition_not_selected: 'The requested MCP definition is not selected for this task.',
  mcp_source_selection_unavailable: 'The requested MCP source selection is unavailable.',
  mcp_reference_unavailable: 'The original MCP reference is unavailable.',
  tool_reference_invalid:
    'The tool reference is invalid. Use the exact reference from the original result.',
  tool_reference_scope_denied: 'The tool reference is outside the current scope.',
  tool_reference_unavailable: 'The original tool reference is unavailable.',
  execution_scope_unavailable: 'The execution scope could not be verified.',
};

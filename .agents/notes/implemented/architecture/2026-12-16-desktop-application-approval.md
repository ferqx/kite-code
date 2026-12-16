# Agent Note: Scope verified macOS desktop actions to one application

Status: implemented

## Problem

The ordinary Shell profile blocks the macOS accessibility service even with full file access. The native GUI path worked, but each observation and key press required another decision. Reusing a numeric element reference across changing window snapshots also produced wrong presses.

## Decision

Retain the existing Shell tool and its supervised GUI Job. Recognize a closed grammar for window selection, permission checks, launch, clicks, empty non-secure field entry and workspace text document operations against an installed app. Match the GUI name, bind the canonical bundle identity and verified adapter, and invoke fixed code with data arguments. Check the window owner, resolve one unique current control by name, and observe the window or return fresh candidates after transitions. Use an empty workspace file to establish the destination before editing. Match the focused document URL before invoking standard Save via accessibility. Background autosave timing is unreliable. For a new text file keep open, input and native close in a single job. Bind the new window and check the URL, empty file identity, editor contents and background state. Use the observed window state to detect changed controls before dispatch. Passive focus alone is insufficient evidence of user edits. Guard native closing separately because removing a foreground document interrupts its viewer. Stop on conflicts. Leave existing windows alone and never confirm dialogs automatically. Reject ordinary close controls and require document URLs on standalone edits as well. A non-empty destination may contain a concurrent edit. Compare bytes through a checked descriptor before reporting persistence. Leave focus with the user. This avoids global keystrokes and application-specific dialog scripts. Changes to the embedded adapter invalidate previous narrower grants.

Full authorizes these fixed operations directly. Request Approval can grant a session scope. Auto can reuse an actual approved application scope in the same session after successful dispatch. Recheck the original evidence, current policy and revocation state at dispatch. See the [authorization contract](../../../../docs/active/authorization.md#内置桌面应用操作).

## Alternatives considered

- Expanding ordinary Seatbelt would expose system services to unrelated commands.
- A separate desktop tool duplicated the existing dispatch path. The user chose to retain the current tool catalogue.
- Matching only the GUI label or a shell prefix could authorize arbitrary code. A closed command grammar and direct execution prevent that transfer.

## Consequences

The [GUI decision](2026-12-10-macos-gui-shell-approval.md) and [Auto policy](2026-12-10-macos-gui-shell-auto-review.md) continue to govern general graphical commands. The exception intentionally excludes arbitrary options, physical input and raw references. Multi-window ambiguity and duplicate control names stop execution. A failed post-click observation leaves the effect uncertain.

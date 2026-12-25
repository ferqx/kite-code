# Agent Note: macOS Shell GUI execution requires a one-time approval

Status: implemented

2026-12-25 update. Shell no longer accepts an application label. A label identified the proposed application but could not constrain the command to that application. Reusing the same command or approving it once still left that mismatch. Only verified computer actions retain the supervised Aqua launch described below. [Current authorization](../../../../docs/active/authorization.md#内置桌面应用操作) supersedes the historical approval rules.

Auto mode approval was later delegated to the model under the [graphical Shell Auto policy](2026-12-10-macos-gui-shell-auto-review.md). The one-time user decision still applies in Request Approval and Full. The native authority and supervision design below still applies in all modes.

The [application-scoped decision](2026-12-16-desktop-application-approval.md) supersedes the per-command requirement only for verified built-in desktop operations. All other GUI commands retain the existing boundary.

## Problem

The desktop Shell applies Seatbelt in every ordinary file and network scope. In the reported desktop session, that profile blocked the macOS services used to register Electron and Chrome. A controlled allowlist cleared initial application registration, then macOS rejected the Chromium renderer and helper processes' own sandbox initialization with `forbidden-sandbox-reinit`. The first recorded failure was separate. A Shell with no network could not start the test's TCP listener, and Bun reported EADDRINUSE.

## Decision

Offer GUI execution through the paired macOS desktop host. The model explicitly requests desktop access along with full file and network access. In the first implementation, the exact attached Job needed its own one-time human decision in every mode. The initial card described current-user access and process supervision limits. The shared [desktop approval card](../../../../apps/desktop/docs/session-controls.md#原审批面板与授权观察) now shows the requested application and purpose. Reuse existing Job authorization, durable output, cancellation and cold-read behavior. Start the approved native command in the current user's Aqua domain with its original job-owned resource coalition, so GUI apps can apply their own sandbox. Ordinary Shell retains the [per-call scope](2026-10-11-shell-per-call-permission-scopes.md) and [owned-coalition design](2026-10-07-macos-host-shell-owned-coalition.md). This is a separate explicit authority from the [ordinary Auto-only Shell review](2026-12-07-shell-auto-model-only.md).

## Alternatives considered

- Keep the ordinary profile and allow individual desktop registration services. The controlled probe reached Electron's app-ready phase and then failed when its sandboxed renderer and helpers initialized Chromium's policies.
- Run GUI commands by passing Chromium an option that disables its own sandbox. That would change what application tests verify and reduce isolation in the browser itself.
- Treat complete file and network access or the Full permission mode as consent for GUI execution. That would extend an existing approval beyond its original scope, and a routine command could acquire desktop access without an explicit decision.

## Consequences

The graphical command has the current user's native authority. Processes launched independently by system services lie outside the original job-owned process tree. Hosts with explicit private protection settings retain their confined backend. The [Jobs owner](../../../../packages/agent/src/jobs/README.md#默认-macos-宿主-shell), [authorization contract](../../../../docs/active/authorization.md) and [product guide](../../../../docs/handbook/features/tools-and-approvals.md) describe the current boundary.

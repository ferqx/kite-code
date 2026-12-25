# Agent Note: macOS graphical Shell uses the session's approval mode

Status: implemented

2026-12-25 update. The [Shell entry removal](2026-12-10-macos-gui-shell-approval.md) supersedes the graphical command decisions below. Sandbox failures use [runtime recovery](2026-12-25-shell-runtime-recovery.md) without an application label or an Aqua launch.

The [application-scoped decision](2026-12-16-desktop-application-approval.md) supersedes the per-command requirement only for verified built-in desktop operations. All other GUI commands retain the existing boundary.

## Problem

The first [graphical Shell design](2026-12-10-macos-gui-shell-approval.md) asked for a human decision in all modes. The user requested that Auto handle graphical commands itself. An approved command in the development desktop also failed during startup. The development Service staged the current Shell adapter with an earlier supervisor from dist. The older supervisor produced a Background registration while the adapter required the current user's Aqua domain.

## Decision

The attached Shell Job owns the decision. Auto submits the exact graphical command and its desktop, file and network scope to the existing Shell risk reviewer. The Job accepts its own material-bound, one-time approval. Request Approval and Full use the original one-time human decision. The final Store transaction and the corresponding policy leaves remain the basis for native dispatch. The development builder compiles the supervisor from the same source generation as the adapter.

## Alternatives considered

- Keep manual confirmation in Auto. That keeps the earlier route and interrupts work the user chose to delegate to Auto.
- Approve on the parent Tool or reuse a prior result. The Job owns the actual launch and its native scope. Each request needs an independent decision on those facts.
- Accept a Background registration from the older supervisor. The registered session is part of the execution contract and determines which macOS application services are available. The builder can pair the matching components directly.

## Consequences

The existing [Auto Shell failure policy](2026-12-07-shell-auto-model-only.md) applies to graphical review. A rejection, unavailable decision, timeout or cancellation leaves the graphical command unstarted. The [original Aqua and process ownership design](2026-12-10-macos-gui-shell-approval.md) defines the current-user authority and the scope of cleanup. The [authorization contract](../../../../docs/active/authorization.md) and [development builder](../../../../scripts/development/desktop-reload.ts) describe the current implementation.

# Agent Note: Windows computer control uses a dedicated tool

Status: implemented

## Problem

Windows desktop tasks previously depended on the model constructing commands for the selected interpreter. The same request could produce different syntax in PowerShell and Git Bash. The macOS executor depends on a Darwin process guardian, so simply enabling its tool on Windows would leave no usable executor.

## Decision

Use the same application and script contract on Windows x64. Run each script in a fresh QuickJS WASM runtime using the existing packaged engine. Ask for human consent before the first action on each application in a session. Bind the grant to the application requested by the tool and the verified adapter. The built-in browser has a separate grant. This lets later actions use the same approved scope without asking a reviewer to infer screenshot coordinates from text. Keep the application, executable identity and latest control references in the host. Only the host calls the native program.

## Alternatives considered

- Keeping a Shell fallback would preserve the interpreter dependency and allow a second route after a denial.
- Enabling the Darwin executor on Windows would require its unavailable process isolation and cleanup primitives.
- Treating an accepted click as successful would hide uncertain effects. The Windows accessibility provider can report unverified delivery even when a button label changes.

- Enabling foreground mode to expand an inline panel would also permit focus changes. The dedicated Windows helper checks the live Chromium button, excludes popup semantics, disables automatic focus and verifies the expanded state. It is selected before dispatch and never retries a denied action.

## Consequences

The Windows adapter stops on unconfirmed delivery and never automatically repeats a click. A new observation can resolve the effect. Windows does not inherit macOS document saving. Both desktop hosts recheck the target and hard restrictions on every dispatch. See the [authorization boundary](../../../../docs/active/authorization.md#内置桌面应用操作) and [service tests](../../../../apps/service/test/isolated/windows-computer-execute.test.ts).

# Agent Note: Skill installation in the Desktop conversation

Status: implemented

## Problem

When a Desktop user asked `@skill-installer` for help choosing and installing skills, Kite could discover candidates and then asked the user to install them in the marketplace. An explicit request to choose and install authorizes Kite to complete the installation without another confirmation. A request for recommendations authorizes discovery and advice.

## Decision

Expose `skills.install` for eligible Desktop root runs that can load the built-in installer. Reuse the managed snapshot publisher and require the existing task authorization check to approve the exact call from the original user task before dispatch. The legacy identity still resolves the confirmation for runs sealed with `skills.register.github`. The upstream discovery decision still applies. This supersedes the installation part of the [official sources decision](../simplification/2026-12-07-skill-installer-official-sources.md).

For the original phrasing that expresses a wish to install skills and delegates the choice through a recommendation request, register an owner-scoped completion obligation. A recommendation-only reply can resume the same run once when there is no installation attempt. The same original-command provenance tells the exact installation review that the user delegated the choice. A later user instruction returns both completion and review to the current task evidence. Actual dispatch uses the ordinary authorization and verified snapshot path.

Block a mistaken installation call before model review when the verified current user request is plainly asking for recommendations. A recommendation-only request supplies no authorization even if an automatic reviewer would approve the call. Use the current user instruction so an explicit installation request in a later turn can be evaluated on its own scope.

For a verified original request to choose and install, the reviewer receives the user’s instructions, accepted answers, applicable refusals, and exact pending operation. An assistant’s earlier summary that no skill has been installed is progress evidence. Exclude ordinary assistant messages from that review's authorization material. The saved request records which projection it uses.

## Alternatives considered

- Changing the legacy tool in place would make recovery depend on the new implementation to honor a prior confirmation contract.
- Relying on the skill instructions alone would allow an erroneous or externally induced tool call to publish a skill without independently checking the user's task.
- Examples in the skill body and the tool declaration did not consistently lead Codex to attempt installation for the delegated-selection wording. The bounded completion directive uses the persisted original request and observed tool attempts.

## Consequences

The new tool completes an authorized install without a confirmation card. A denied or unsuccessful task check ends the call before publication. Both tool identities stay outside the child Agent catalogue. The [Service owner](../../../../apps/service/README.md#桌面技能安装与历史注册) links to the assembly and lifecycle evidence.

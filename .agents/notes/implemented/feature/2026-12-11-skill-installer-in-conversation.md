# Agent Note: Skill installation in the Desktop conversation

Status: implemented

## Problem

When a Desktop user asked `@skill-installer` for help choosing and installing skills, Kite could discover candidates and then asked the user to install them in the marketplace. An explicit request to choose and install authorizes Kite to complete the installation without another confirmation. A request for recommendations authorizes discovery and advice.

## Decision

New runs use the existing file or shell tools under normal permissions. A Windows desktop run could read the installer but had no browser channel and therefore no dedicated installation tool. The user requested removal of the extra tool. The skill handles discovery and selection. The existing Shell invokes a fixed, packaged program built from the [independent installer](../../../../packages/agent/assets/skills/skill-installer/scripts/main.ts). The installer owns download, validation, publication and recovery so it can run without workspace modules. The marketplace has a separate publisher and does not load project configuration editing dependencies. Service packages and verifies the executable. In live testing, ad hoc commands occasionally misreported a registration collision and moved an identical replacement owned by another writer. Publishing and rollback now stay within one process with the original directory identity, exact file set and configuration baseline. Only the matching operation may withdraw a publication. Updating retains the prior version and requires a matching receipt or independent baseline. A hard process termination can still leave recoverable private files. Loading the skill adds neither a model tool nor an automatic follow-up. See the [publication tests](../../../../apps/service/test/isolated/skill-publication.test.ts) and [CLI tests](../../../../apps/service/test/isolated/skill-cli.test.ts). The [dynamic discovery decision](../architecture/2026-12-16-control-settings.md) retires the dedicated installation tools for recovery as well. The historical decision below documents past behavior only. Verify both the model catalogue and the loaded skill body in [assembly tests](../../../../apps/service/test/isolated/assembly-http.test.ts).

### Historical decision

Expose `skills.install` for eligible Desktop root runs that can load the built-in installer. Reuse the managed snapshot publisher and require the existing task authorization check to approve the exact call from the original user task before dispatch. The legacy identity still resolves the confirmation for runs sealed with `skills.register.github`. The upstream discovery decision still applies. This supersedes the installation part of the [official sources decision](../simplification/2026-12-07-skill-installer-official-sources.md).

For the original phrasing that expresses a wish to install skills and delegates the choice through a recommendation request, register an owner-scoped completion obligation. A recommendation-only reply can resume the same run once when there is no installation attempt. The same original-command provenance tells the exact installation review that the user delegated the choice. A later user instruction returns both completion and review to the current task evidence. Actual dispatch uses the ordinary authorization and verified snapshot path.

Block a mistaken installation call before model review when the verified current user request is plainly asking for recommendations. A recommendation-only request supplies no authorization even if an automatic reviewer would approve the call. Use the current user instruction so an explicit installation request in a later turn can be evaluated on its own scope.

For a verified original request to choose and install, the reviewer receives the user’s instructions, accepted answers, applicable refusals, and exact pending operation. An assistant’s earlier summary that no skill has been installed is progress evidence. Exclude ordinary assistant messages from that review's authorization material. The saved request records which projection it uses.

## Alternatives considered

- Changing the legacy tool in place would make recovery depend on the new implementation to honor a prior confirmation contract.
- Relying on the skill instructions alone would allow an erroneous or externally induced tool call to publish a skill without independently checking the user's task.
- Examples in the skill body and the tool declaration did not consistently lead the model to attempt installation for the delegated-selection wording. The bounded completion directive uses the persisted original request and observed tool attempts.

## Consequences

The new tool completes an authorized install without a confirmation card. A denied or unsuccessful task check ends the call before publication. Both tool identities stay outside the child Agent catalogue. The [Service owner](../../../../apps/service/README.md#桌面技能安装与历史注册) links to the assembly and lifecycle evidence.

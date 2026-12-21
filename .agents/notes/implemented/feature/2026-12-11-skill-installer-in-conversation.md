# Agent Note: Skill installation in the Desktop conversation

Status: implemented

## Problem

When a Desktop user asked `@skill-installer` for help choosing and installing skills, Kite could discover candidates and then asked the user to install them in the marketplace. An explicit request to choose and install authorizes Kite to complete the installation without another confirmation. A request for recommendations authorizes discovery and advice.

## Decision

The [installer](../../../../packages/agent/assets/skills/skill-installer/SKILL.md) delegates byte transfer to a [fixed Python resource](../../../../packages/agent/assets/skills/skill-installer/scripts/install.py). In Windows desktop testing, reconstructing Superpowers files from model output lost paragraphs even when the names and front matter looked correct. The model resolves source and scope. The script takes an explicit selection on stdin, stages original bytes, publishes without replacement and verifies the file tree. It runs with normal Shell permissions, requires Python 3.9+ and cannot overwrite an existing skill. Use a unique system temporary directory and clean it up after verification. On Windows, inherit its parent ACL so the restricted process can read the files back. The destination can be on another volume. Reserve its name exclusively and verify copied resources before writing SKILL.md, so an interrupted resource copy stays undiscoverable. Preserve uncertain partial destinations for inspection. The packaged launcher duplicated distribution, runtime binding and publication logic. Do not build a skill CLI or add an installation tool. Use existing file and shell tools under their normal permissions. The marketplace retains its own publisher. Earlier ad hoc commands confused registration collisions and directory ownership. Without a single publisher there is no atomic rollback guarantee. Recheck content, preserve edits and stop when ownership or safe replacement is uncertain. Personal installation remains the default. Explicit project installations use .kite-code/skills/<name>/ so a directory can be shared without a second configuration write. [Discovery](../../../../apps/service/src/project-skills.ts) respects explicit IDs and paths to avoid bypassing aliases, disabled entries and version pins. Desktop switches persist overrides only on request. Keep a backup before updates. The [dynamic discovery decision](../architecture/2026-12-16-control-settings.md) still retires dedicated tools for recovery. [Assembly tests](../../../../apps/service/test/isolated/assembly-http.test.ts) cover loading and project discovery.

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

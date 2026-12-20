---
name: skill-creator
description: Author a new skill or edit and evaluate its instructions from examples, workflows or feedback. Use skill-installer for installing or updating from an existing source.
---

# Create skills in Kite

## Understand the workflow

Use the user's request, examples, and any existing skill to identify the recurring task, when the skill should apply, and what a good result looks like. Capture decisions another agent would otherwise have to rediscover. Ask only about gaps that materially affect the result or where it belongs.

## Write or update the files

- For an update, read the current `SKILL.md` and the resources affected by the request. Keep the existing name, location, and unrelated metadata unless the requested change calls for updating them.
- For a new skill, honor the requested destination and target platform. In a Kite project, follow the project's existing layout or use `.agents/skills/<name>/` under the workspace root. Create the files using the current run's file tools. For a separate deliverable, use an authorized writable location and report its path.
- Put a `SKILL.md` in the skill folder. Give it YAML frontmatter with `name` and `description`. For a new portable skill, use a name of up to 64 lowercase letters, digits, and single hyphens between parts. Match the folder name to the skill name. Make the description say what it helps with and when it should be selected.
- Put the main workflow, domain-specific decisions, and expected result in the body. Add an example when it clarifies a decision or output. Use `references/` for details needed only in some cases, `scripts/` for repeatable operations that benefit from deterministic execution, and `assets/` for files used in the result. Add only files the workflow needs. Link to supporting files by relative path and say when they are useful.

If the user asks to make the skill available in the current project, update the matching `skillSources` entry in `.kite-code/kite-code.jsonc` as authorized. Each entry has an `id` and a `path` to the skill directory relative to the workspace. Preserve other entries and settings. For personal use in Kite Desktop, the user can import the completed directory through Settings → Plugins → Skills → Add Custom Skill (设置 → 插件 → 技能 → 添加自定义技能). Report availability only after verifying it through the relevant Kite entry point.

## Verify and improve

Read the saved files back, check the frontmatter, and resolve all referenced files from the skill directory. Run new or changed helper scripts on representative inputs if those scripts can run in the current environment.

For a new or substantially changed workflow, choose a realistic request and a similar request that should use a different workflow. Check the description against both. When an appropriate test environment is available, run representative cases and inspect the resulting files, actions, or answers against the expected result. For an improvement task, compare the same cases using the previous skill or a run without it when that helps isolate the change. Revise what the evidence shows is weak and rerun the affected cases.

Give the user the saved `SKILL.md` path, the checks you performed, and any part of discovery or behavior that still needs to be verified.

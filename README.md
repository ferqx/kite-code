# Kite Code

**English** · [简体中文](README.zh-CN.md)

**From task to deliverable, in one desktop workspace.**

Kite is a desktop AI agent for browsing the web, working in a codebase, and creating files you can actually use. Pick a project folder, choose a model, and describe the result you want. Watch the work in the conversation, review file changes, and open the finished document without leaving Kite.

[Run the desktop app from source](#run-the-desktop-app-from-source) · [Desktop guide](docs/handbook/clients/desktop/README.md) · [Development and release status](docs/active/release-control.md)

## What you can do with Kite

| Task | What you get back |
| --- | --- |
| **Research a decision.** Compare two libraries using their official documentation. | A sourced comparison you can review alongside the pages you opened in the browser panel. |
| **Fix something in a repository.** Ask Kite to trace a failing test, make a focused change, and rerun the test. | A file diff and the test result to review before you commit. |
| **Deliver a document.** Turn notes into a one-page brief, or a table into a spreadsheet. | A file you can preview, save, or find again later in the [output library](docs/handbook/clients/desktop/README.md#资料空间). |

Choose a [model provider](docs/handbook/features/models-and-configuration.md) for the task. You can set [what the agent is allowed to do](docs/handbook/features/tools-and-approvals.md), and add [skills and MCP connections](docs/handbook/features/extensions.md) when you need them. The work stays organized by project and conversation, so a useful result doesn't get lost in a chat transcript.

## Run the desktop app from source

Kite Desktop is in development for **macOS and Windows**. Start from source to try the current desktop app; the older terminal preview on GitHub Releases isn't the current desktop installer.

In the repository root, use **Bun 1.4.4** and the platform's build tools (Xcode Command Line Tools on macOS; MSVC Build Tools and the Windows SDK on Windows). The install script prepares Rust automatically when missing. See the [local development guide](docs/development/local-development.md) for the pinned toolchain and troubleshooting.

```bash
bun install --frozen-lockfile
bun run build
bun run desktop:dev
```

1. In **Settings → Providers & Models**, connect a model provider and select an enabled model.
2. Open a project folder you can safely experiment with. Start a new conversation and try the prompt below.
3. Check the cited files and suggested command before asking Kite to run tests or make changes.

> Read this project's README and its test configuration. Explain what the project does, point me to the entry point, and suggest the smallest test command I can run. Don't edit files or run commands yet.

## Learn more

- [Product handbook](docs/handbook/README.md) · [Desktop browser](docs/handbook/clients/desktop/README.md#agent-浏览器) · [Client capability matrix](docs/handbook/capabilities.md)
- [Developer guide](docs/development/README.md) · [CLI](docs/handbook/cli/README.md) · [TUI](docs/handbook/clients/tui/README.md) · [Read-only Web](docs/handbook/clients/web/README.md)

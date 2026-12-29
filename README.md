<img src="./assets/munim/quazar.svg" alt="" width="90" height="90" />

# Quazar Agents

[Download for Windows and Linux](https://github.com/Bony-Lord/Quazar-Agents/releases/latest) · [Инструкция на русском](./docs/user/quazar-agents.ru.md) · [Documentation](#documentation) · [Apache 2.0](./LICENSE)

Quazar Agents brings coding agents, local models and web chats into one desktop workspace. Open a project, choose an account and a model, and keep track of the work in the conversation. The desktop app and server run on your computer. Each provider sets its own prices, availability and quota.

## Download

Choose one package from [Bony-Lord/Quazar-Agents releases](https://github.com/Bony-Lord/Quazar-Agents/releases/latest). These builds use the update feed from this repository.

| Platform                      | File                                      | Installation                                                             |
| ----------------------------- | ----------------------------------------- | ------------------------------------------------------------------------ |
| Windows x64                   | `Quazar-Agents-<version>-x64.exe`         | Run the installer. Existing users can also check for updates in the app. |
| Debian or Ubuntu x64          | `Quazar-Agents-<version>-amd64.deb`       | Install the downloaded package with your package manager.                |
| Other Linux x64 distributions | `Quazar-Agents-<version>-x86_64.AppImage` | Make the file executable and run it.                                     |

The Windows installer is unsigned. To check a download, compare the hash from `Get-FileHash -Algorithm SHA256` on Windows or `sha256sum` on Linux with the entry in `SHA256SUMS.txt`. The update manifests and blockmap are for the updater. This release covers the desktop platforms in the table.

### Use it from a browser or phone

Start the desktop app and follow [remote access](./docs/user/remote-access.md) to connect to your own server. Keep the desktop running while the other device is connected.

## First project

1. Open a project folder. Go to **Settings → Providers**. Connect an account, choose the free model setup, or enter an OpenAI-compatible endpoint. Check the discovered models and price before using a new service.
2. Start a thread. Pick a model or use Auto. **Usage** separates account quotas from model-specific limits. Estimates can change between provider updates.
3. Enable **Persistent** in work modes to track unfinished requests. Open **Goal registry** to review, edit or pause the list. A missing permission, a blocked goal or repeated attempts without progress can stop automatic continuation.
4. For help configuring the app, select **Quazar Assistant**. Review proposed changes and confirm the ones you want.

### Get a local hint about a window

Enable Computer Use in the desktop app. Open **Goal registry → Assistant → Preview one window** and select a window. The preview highlights changes locally. Attach a frame and send the message to share that still with the chat provider.

For automatic text hints, start local Ollama and install `qwen3-vl:2b-instruct` under **Settings → Providers → Local models**. The download is about 1.9 GB. Choose **Enable Ollama hints** for this preview. A small image goes to the local model after the window settles. The model can misread text. Check the suggestion before acting. Stop the preview or pause PC control to end capture.

### Other tools

- **Accounts and profiles** — keep multiple logins, restore hidden accounts, and transfer selected preferences, history and files in an encrypted archive. Review the selection before importing.
- **Teams and skills** — assign work across threads, share progress and choose which skills to use. Child task sounds have a separate setting.
- **Workspace** — review diffs, previews and checkpoints. Zoom over a supported document or terminal to change that view independently of the rest of the app. Choose a palette and motion settings in Appearance.
- **Connected computers** — send tasks to a paired machine and inspect the remote desktop. Keep permissions scoped to the task.

### Provider CLIs

For agents that use a command-line client, install and sign in to the one you need.

- Claude: install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`
- Codex: install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`
- Cursor: install [Cursor CLI](https://cursor.com/cli) and run `agent login`
- Grok Build: install [Grok Build CLI](https://x.ai/cli) and run `grok login`
- OpenCode: install [OpenCode](https://opencode.ai) and run `opencode auth login`
- Kiro: install [Kiro CLI](https://kiro.dev/docs/cli/) and run `kiro-cli login` ([setup](./docs/user/providers-kiro.md))
- Pi: install [Pi](https://pi.dev), run `pi` and `/login`, then enable it in Settings → Providers ([setup](./docs/user/providers-pi.md))
- Muse Code: install [Muse Code](https://dev.meta.ai/docs/muse-code) and run `muse login`, then enable it in Settings → Providers ([setup](./docs/user/providers-muse.md))
- fx: install [fx](https://fx.sh) and run `fx login`, then enable it in Settings → Providers ([setup](./docs/user/providers-fx.md))
- Antigravity: enable it in Settings, then use **Install Antigravity** and **Sign in with Google**. No CLI is required.
- Other agents: install any agent from the [ACP Registry](https://agentclientprotocol.com/get-started/registry) or an ACP command of your own ([setup](./docs/user/providers-acp.md))

## Documentation

- [Руководство по Quazar Agents](./docs/user/quazar-agents.ru.md)
- [Install and first run](#download)
- [Usage and limits](./docs/user/usage.md)
- [Terminal](./docs/user/terminal.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Keyboard shortcuts](./docs/user/keybindings.md)
- [Desktop notifications](./docs/user/desktop-notifications.md)
- [Plugins](./docs/user/plugins.md)
- [Voice input](./docs/user/voice-input.md)
- [Attachments](./docs/user/attachments.md)
- [Project settings](./docs/user/project-settings.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Thread messaging](./docs/user/thread-messaging.md)
- [Continue a thread with another provider](./docs/user/provider-handoff.md)
- [Sending work to another computer](./docs/user/computer-routing.md)
- [Viewing a thread's computer](./docs/user/computer-view.md)
- [Appearance: themes and sidebar artwork](./docs/user/appearance.md)
- [Connect Claude Code, Codex, ChatGPT and other agents over MCP](./docs/user/outside-agents.md)
- [Keeping app and server in sync](./docs/user/updating.md)
- [Source control integrations](./docs/user/source-control.md)
- Multiple accounts: [Codex](./docs/user/providers-codex.md) · [Claude](./docs/user/providers-claude.md)

The [documentation index](./docs/README.md) includes inherited guides. For this build, follow the download instructions above. To build from source, see the [development runbook](./docs/operations/development.md#first-checkout) and the [architecture overview](./docs/internals/overview.md).

## Acknowledgements

This repository builds on [Quazar Agents by Munim Technologies](https://github.com/munimtechnologies/mtcode) and [T3 Code](https://github.com/pingdotgg/t3code). Thanks to both teams and their contributors. Some package names, commands and protocol identifiers retain upstream names for compatibility.

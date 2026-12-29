# Nimbus

Nimbus is a desktop workspace for Codex, Claude Code and Antigravity. Open a project folder, start a conversation with an agent and follow its tool calls as it works. You can run several conversations at once and search them in the same window.

Nimbus is in early development. It runs from source. There are no installers yet.

![Nimbus new session with the Blue Hour clouds, prompt composer and agent picker](docs/workspace.png)

## Run locally

Install [Node.js 24](https://nodejs.org/) and [pnpm](https://pnpm.io/installation) (the project pins `12.30.1`). You can explore the interface and run the tests without a provider account.

```sh
git clone https://github.com/kilwizac/nimbus.git
cd nimbus
pnpm install --frozen-lockfile
pnpm dev
```

The first launch downloads the Electron runtime. The development window starts in the Nimbus source folder.

## Agents

| Agent | How Nimbus starts it | Sign in through the local CLI |
| --- | --- | --- |
| Codex | [Codex ACP adapter](https://github.com/agentclientprotocol/codex-acp) installed by pnpm | `codex login` |
| Claude Code | [Claude Agent ACP adapter](https://github.com/agentclientprotocol/claude-agent-acp) installed by pnpm | `claude auth login` |
| Antigravity | `agy acp` from the Antigravity CLI on PATH | `agy login` |

Sign in with the CLI for the agent you want to use. The **Agents** panel checks for local launchers only. Each agent manages its own authentication and provider access. If you install a CLI or change `PATH`, restart Nimbus from a fresh terminal.

**Only open projects you trust.** An agent runs under your user account and can access files outside the project. It may send prompts or code to its provider and act without asking if its settings allow it. Nimbus defaults to **Deny** when an agent requests permission and offers one-time approval when supported. See [Security](SECURITY.md) for details.

## Start a session

1. Choose **Projects → Open project** or press **Ctrl+O**. Check the folder above the clouds before sending a prompt.
2. Pick an agent below the composer. The paperclip inserts project-relative file names as text.
3. Send your first prompt with **Enter**. Press **Esc** to interrupt the active agent.
4. Press **Ctrl+N** to start another session. Use **Ctrl+K** to search messages or **Recent sessions** to reopen a conversation. **Ctrl+B** toggles the sidebar.

On macOS, use **Command** in place of **Ctrl**. Closing or reloading the window stops the adapters and clears the conversations in Nimbus. Agents may keep their own histories. Nimbus saves the default agent and send-key preferences locally.

## Development

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Start Electron with Vite renderer hot reload |
| `pnpm check` | Check the main process, preload, tests and Svelte components |
| `pnpm build` | Type-check and build into `out/` |
| `pnpm start` | Launch the most recent build |
| `pnpm test` | Build and run Playwright desktop tests with a local ACP fixture |

Nimbus uses Electron and Svelte 5. The main process starts one local agent per conversation and communicates over [ACP v1](https://agentclientprotocol.com/protocol/v1/overview) using standard input and output. A typed preload bridge connects the renderer to the main process.

See the [contributor guide](CONTRIBUTING.md) for the source layout, testing instructions and how to [report a bug](https://github.com/kilwizac/nimbus/issues/new/choose). Please [report security issues privately](https://github.com/kilwizac/nimbus/security/advisories/new).

## License and credits

The project license is undecided. No open-source license has been granted for Nimbus yet.

The interface uses [Geist](https://github.com/vercel/geist-font) and [Newsreader](https://github.com/productiontype/Newsreader) via Fontsource, [Lucide](https://lucide.dev/) controls and agent marks from [Lobe Icons](https://github.com/lobehub/lobe-icons). Third-party components retain their own licenses.

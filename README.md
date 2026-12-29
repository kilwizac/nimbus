# Nimbus

Nimbus is a desktop workspace for Codex, Claude Agent and Google Antigravity (Gemini). Open a project folder, run several conversations at once and search your chats. You can also use your Claude subscription by running Claude Code in the built-in terminal.

Nimbus is in early development. It runs from source on Windows and macOS. There are no installers yet.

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

Open **Settings → Agents** and choose **Check CLIs** to refresh local installations and check chat compatibility. Expand an agent for **Check account**, sign-in options and setup help. Each agent manages its own credentials. See [Account setup, billing and provider rules](docs/agents.md) for installation instructions and minimum versions.

| Agent | Local runtime | Account setup |
| --- | --- | --- |
| Codex | [Codex ACP adapter](https://github.com/agentclientprotocol/codex-acp) and Codex App Server | **Sign in with ChatGPT** or run `codex login` |
| Claude Agent · Terminal | [Claude Code CLI](https://code.claude.com/docs/en/quickstart) installed on your machine | Choose **Open terminal** and sign in to your Claude subscription through the CLI. |
| Claude Agent · Chat | [Claude Agent ACP adapter](https://github.com/agentclientprotocol/claude-agent-acp) and Claude Agent SDK | Use a Console API key via `claude auth login --console`, `ANTHROPIC_API_KEY` or a supported cloud provider. Separate billing applies. |
| Antigravity (Gemini) | [Antigravity CLI](https://antigravity.google/docs/ide/extensions/acp/) via `agy acp` | **Sign in with Google** or run `agy login` |

ACP chats can use bundled versions of Codex and Claude when a local CLI is missing. The [Claude terminal](docs/agents.md#use-a-subscription-in-the-terminal) requires an installed `claude` executable. Restart Nimbus after changing `PATH` or other environment variables. Both checks run outside your project without sending a model prompt.

This integration is for local use. [OpenAI excludes commercial and hosted services from App Server authentication](https://learn.chatgpt.com/docs/app-server#auth-endpoints). Before distributing a product that runs Claude Code, review [Anthropic's commercial terms and conditions for hosting the CLI](https://code.claude.com/docs/en/legal-and-compliance#can-customers-offer-claude-code-in-their-products).

**Only open projects you trust.** Opening a folder trusts it, and Nimbus doesn't ask again before starting an agent there. An agent runs under your user account and can access files outside the project. It may send prompts or code to its provider. Check **Permissions** in the composer before sending a prompt. Nimbus keeps the agent's starting mode, which may let it act without asking. In the terminal, Claude Code handles approvals directly. See [Security](SECURITY.md) for details.

## Start a session

1. Choose **Projects → Open project** or press **Ctrl+O**. Check the folder in the title bar before sending a prompt.
2. Pick an agent in the composer. For a Claude subscription, select **Claude Agent → Open terminal** or open **Settings → Agents → Claude Agent** and choose **Open terminal**.
3. In chat, send with **Enter** and interrupt with **Esc**. The paperclip inserts project-relative file names as text. In the terminal, interact directly with Claude Code.
4. Press **Ctrl+N** to start another session. **Recent sessions** lists chats and terminals. **Ctrl+K** searches chat messages only. **Ctrl+B** toggles the sidebar.

## Review agent activity

Opening **Permissions** starts the agent. The shield then shows the current mode when the agent reports one. Read the available modes before choosing one. Codex can start in **Auto review** and Claude can start in **Auto**.

When an agent asks for approval, review the folder, file changes and inputs in the card above the composer. Scroll to inspect long requests. The agent supplies the options and their scope. Choose the rejection option if unsure, or press **Esc** to stop the turn. You can switch threads while a request is pending.

Expand tool calls to inspect output and diffs. Agents can also send questions, plans, notices and reasoning. Type `/` for available commands. The session header shows the latest context usage and cumulative cost reported by the agent, when available.

If an agent disconnects or fails to stop within five seconds, Nimbus tries to resume the original session on the next message when the agent supports it. Nimbus never resends the interrupted prompt. If the permission mode changes on resume, review the mode before sending again.

## Switch threads

The sidebar shows open threads in creation order. Click an icon to open a thread. A blue dot means the agent is working. An amber dot means it needs your response.

| Shortcut | Action |
| --- | --- |
| Hold **Ctrl+Space** | Peek at the thread list. Use **↑** and **↓** to preview replies. Release Space to return to your draft or press **Enter** to open the preview. |
| **Ctrl+Tab** | Move down the list. Keep Ctrl held and tap Tab to continue. Release Ctrl to open the highlighted thread. |
| **Ctrl+Shift+Tab** | Move up the list. |
| **Ctrl+1** through **Ctrl+9** | Go straight to a numbered thread. Peek shows the numbers. |
| **Esc** | Dismiss Peek or cancel a switch without interrupting the agent. |

On macOS, use **Control** for Peek and cycling, and **Command** for the other shortcuts. While the terminal has focus, it receives keyboard shortcuts directly. Use the sidebar to switch sessions. Terminal output stays out of Peek.

Closing or reloading the window stops adapters and terminals and clears the conversations in Nimbus. Agents may keep their own histories. Nimbus saves the default agent and send-key preferences locally.

## Development

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Start Electron with Vite renderer hot reload |
| `pnpm check` | Check the main process, preload, tests and Svelte components |
| `pnpm build` | Type-check and build into `out/` |
| `pnpm start` | Launch the most recent build |
| `pnpm test` | Build and run Playwright desktop tests with a local ACP fixture |

Nimbus uses Electron and Svelte 5. The main process runs chat sessions over [ACP v1](https://agentclientprotocol.com/protocol/v1/overview) using standard input and output. The interactive terminal runs the CLI directly. A typed preload bridge connects the renderer to the main process.

See the [contributor guide](CONTRIBUTING.md) for the source layout, testing instructions and how to [report a bug](https://github.com/kilwizac/nimbus/issues/new/choose). Please [report security issues privately](https://github.com/kilwizac/nimbus/security/advisories/new).

## License and credits

The project license is undecided. No open-source license has been granted for Nimbus yet.

The interface uses [Geist](https://github.com/vercel/geist-font) and [Newsreader](https://github.com/productiontype/Newsreader) via Fontsource, [Lucide](https://lucide.dev/) controls and agent marks from [Lobe Icons](https://github.com/lobehub/lobe-icons). Third-party components retain their own licenses.

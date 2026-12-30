# Connect your agents

Run [Nimbus locally](../README.md#get-started) under your own OS account. Each CLI manages its own credentials. Never paste a password, API key, OAuth token or callback URL into a prompt or project file. Provider rules and plan eligibility can change. No setup guarantees protection from suspension.

## First session

![Nimbus Settings showing CLI check results and the expanded Claude Agent account and terminal options](agent-settings.png)

1. Open **Settings → Agents** to see which launchers Nimbus found. Nimbus checks local chat compatibility automatically on startup; choose **Check CLIs** to run it again. Expand an agent to see setup help and run **Check account** for ACP chat credentials. Both checks run outside your project. Model access, quota, billing and project settings can still vary.
2. Follow the setup below for the agent you want. After installing or updating a CLI, choose **Check CLIs** again. If you changed `PATH` or another environment variable, restart Nimbus from a fresh terminal with those settings. On a Mac, Nimbus opened from Finder or the Dock reads them from your shell's startup files, such as `~/.zshrc`, so put them there and restart it.
3. Open a project and select the agent in the composer. Opening a folder trusts it, so review it first. Once a project folder is open, Nimbus preloads available agents' model, effort, permission and slash-command pickers in the background before your first prompt.
4. Check the agent's mode under **Permissions**. Choose a model if the agent offers one, or keep its default. Review tool requests and deny anything unexpected. Project hooks and existing CLI permissions can allow commands without a prompt. Agents can read files outside the project and send code to their provider. See [Security](../SECURITY.md).

If sign-in is required, finish it in **Settings → Agents** or through the CLI, then retry. Nimbus never resends a prompt automatically. If the conversation has ended, start a new session. Close existing sessions before changing accounts. Signing in through Nimbus can also change the account used in your terminal.

## Codex

Use the sign-in action in **Settings → Agents → Codex** and finish in the browser, or run `codex login` with the [Codex CLI](https://learn.chatgpt.com/docs/codex/cli). Check the active login with `codex login status`. ChatGPT usage follows your [plan and workspace limits](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan). A [Codex API-key login](https://learn.chatgpt.com/docs/auth) incurs separate API charges.

The [Codex ACP adapter](https://github.com/agentclientprotocol/codex-acp) starts OpenAI's local app server. Nimbus asks for [account status](https://github.com/agentclientprotocol/codex-acp/blob/main/docs/auth-status.md) and only requests [browser authentication](https://github.com/agentclientprotocol/codex-acp/blob/main/docs/authentication.md) when you choose **Sign in with ChatGPT**. The adapter must advertise the `chat-gpt` method. If browser login is unavailable, sign in with the CLI.

OpenAI [excludes commercial and hosted services from app-server authentication](https://learn.chatgpt.com/docs/app-server#auth-endpoints) and recommends its separate [Sign in with ChatGPT integration](https://developers.openai.com/siwc) for developers. Do not deploy this login path as a paid or hosted service, share an account or circumvent [OpenAI's usage restrictions](https://openai.com/policies/terms-of-use/).

## Claude Agent

### Use your Claude subscription in chat

The [Claude ACP adapter](https://github.com/agentclientprotocol/claude-agent-acp) runs Claude Code's own CLI and SDK session protocol directly, so your local Claude Pro, Max, Ultra, Team, or Enterprise subscription works in Nimbus chat without a separate API key.

1. Sign in via **Settings → Agents → Claude Agent → Sign in with Claude**, or run `claude auth login` (or `claude auth login --claudeai`) in a terminal.
2. Nimbus uses your installed `claude` executable on `PATH` (or `CLAUDE_CODE_EXECUTABLE`).
3. Click **Check account** in **Settings → Agents → Claude Agent** to confirm **Claude subscription** is active. If you also have an `ANTHROPIC_API_KEY`, `apiKeyHelper`, or cloud provider configured, Claude Code uses its normal precedence rules (cloud provider, then API key, then subscription).

### Use API or cloud billing in chat

If you prefer separate API or cloud billing, configure one of these before starting Nimbus:

- [Install Claude Code](https://code.claude.com/docs/en/quickstart) and run [`claude auth login --console`](https://code.claude.com/docs/en/cli-reference). If asked, choose **Create an API key**.
- Supply your own [Console API key](https://platform.claude.com/docs/en/manage-claude/api-keys) through `ANTHROPIC_API_KEY` in the launch environment or configure a trusted `apiKeyHelper` in your user settings.
- Follow the [Agent SDK cloud setup](https://code.claude.com/docs/en/agent-sdk/quickstart) for your organization's provider, such as Amazon Bedrock, Google Cloud's Agent Platform or Microsoft Foundry.

Review [credential precedence and managed settings](https://code.claude.com/docs/en/authentication#authentication-precedence) if the wrong account is active.

### Use the interactive terminal

You can also open the unmodified `claude` TUI directly inside Nimbus for `/status`, `/usage`, or interactive workflows.

1. [Install Claude Code](https://code.claude.com/docs/en/quickstart). Put the native `claude` executable on `PATH` or set `CLAUDE_CODE_EXECUTABLE` to its absolute path. On Windows, use `claude.exe`. Nimbus also finds the executable behind npm and pnpm launchers on `PATH`. Restart Nimbus.
2. Open your project. Select **Claude Agent → Open terminal** in the composer, or choose **Open terminal** in **Settings → Agents → Claude Agent**. Nimbus doesn't ask for confirmation first, so only open folders you trust.
3. Run `/status` or `/usage` in the terminal to confirm your active account, billing method, and plan limits.

Return to a running terminal through **Threads**. Use **Close session** and open another terminal for a fresh start. Nimbus does not save or index terminal output. Claude Code can keep its own history.

Note: Run Nimbus locally under your own OS account. Provider rules for third-party distributions and commercial hosting still apply—see [Anthropic's credential rules](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use) and [hosting rules](https://code.claude.com/docs/en/legal-and-compliance#can-customers-offer-claude-code-in-their-products).

## Antigravity (Gemini)

[Install Antigravity CLI](https://antigravity.google/docs/getting-started/?tab=cli) and verify `agy acp --help`. Use **Sign in with Google** in **Settings → Agents → Antigravity** or run `agy login`. Nimbus checks `agy login --status`. The [built-in ACP server](https://antigravity.google/docs/ide/extensions/acp/) runs as `agy acp` and reuses your [CLI sign-in](https://antigravity.google/docs/install/?tab=cli). The CLI's `oauth-personal` browser flow handles both personal and eligible enterprise accounts.

Google [ended consumer Gemini CLI access](https://developers.google.com/gemini-code-assist/docs/deprecations/code-assist-individuals) on June 18, 2026. Nimbus uses Antigravity exclusively. Follow Google's [migration guide](https://antigravity.google/docs/cli/gcli-migration/) for existing setups.

Section 6 of [Google's terms](https://antigravity.google/terms/) permits ACP interfaces around the unmodified runtime. Keep credentials inside it. Do not proxy raw model requests, modify or bypass the runtime, or pool or resell access. Check your [plan and organization rules](https://antigravity.google/docs/plans/).

## Plan limits

Nimbus shows the limits that each provider's own tools report. It uses your existing CLI sign-in, runs outside your project, and sends no prompt. Only percentages, reset times, credit balances and model names reach the interface.

| Agent | Source |
| --- | --- |
| Codex | `quota/status` from the Codex ACP adapter, which asks OpenAI's local app server for your [rate limits](https://learn.chatgpt.com/docs/app-server) |
| Antigravity | [`agy usage --json`](https://antigravity.google/docs/cli/commands/usage/), in version 1.5.22 or newer. Nimbus checks `agy login --status` first, so a check never starts a sign-in |
| Claude, if you turn it on | `quota/status` from the Claude ACP adapter, which asks your local Claude Code |

Claude limits are off until you turn on **Settings → General → Show Claude plan limits**. Nimbus then checks `claude auth status`, and only with a subscription does it start a short Claude Code session to read them. That session gets no prompt, tools, hooks, MCP servers or user settings, and leaves no history. Nimbus never reads or stores your Claude login token.

Anthropic doesn't allow third-party developers to offer Claude.ai [rate limits](https://code.claude.com/docs/en/agent-sdk/overview#get-started) without prior approval, and its docs don't say whether displaying your own counts. Nimbus has no such approval, so keep this setting opt-in and off by default. The read also relies on a Claude Code feature marked experimental, so an update can break it. You can always type `/usage` in the Claude Code terminal instead.

Some accounts have no limits to show, such as API-key logins and accounts whose organization hides them.

## Launcher troubleshooting

**Installed CLI** means Nimbus found the agent on your computer. The message box only offers installed agents, so one marked **Not installed** doesn't appear there. Nimbus runs CLI checks automatically on startup, and **Check CLIs** refreshes them. The check verifies whether Node.js can load each adapter, compares Codex and Claude Code versions with the adapters’ minimums, and checks `agy acp --help` for Antigravity. A check mark indicates that the local checks passed. Use **Check account** separately to check sign-in.

If an adapter fails to load, a version is too old or the ACP command is unavailable, expand the row for instructions. Run **Check CLIs** again after the fix to enable new chats. Running sessions keep their existing processes. CLI results last until you reload or close Nimbus.

Nimbus chat uses [ACP v1](https://agentclientprotocol.com/protocol/v1/overview) over standard input and output. The two community adapters use Node.js. Their instructions and the [ACP authentication](https://agentclientprotocol.com/protocol/v1/authentication) and [security](https://agentclientprotocol.com/protocol/v1/security) guides describe technical compatibility. Each provider sets its own account rules.

| CLI | Installed version for ACP chat | Optional absolute executable path |
| --- | --- | --- |
| `codex` | 0.166.0 or newer | `CODEX_PATH` |
| `claude` | 2.1.327 or newer | `CLAUDE_CODE_EXECUTABLE` |
| `agy` | Includes `agy acp` | Must be on `PATH` |

An explicit path takes priority over `PATH`. Use a trusted executable (`.exe` on Windows). On `PATH`, Nimbus also follows the npm and pnpm `.cmd` launchers for `codex` and `claude` to their native executables without running the launchers. Fix or remove invalid overrides. Chat and the interactive terminal both need your own installation. The copies bundled with the Codex and Claude adapters don't count.

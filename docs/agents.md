# Connect your agents

Run [Nimbus locally](../README.md#get-started) under your own OS account. Each CLI manages its own credentials. Never paste a password, API key, OAuth token or callback URL into a prompt or project file. Provider rules and plan eligibility can change. No setup guarantees protection from suspension.

## First session

![Nimbus Settings showing CLI check results and the expanded Claude Agent account and terminal options](agent-settings.png)

1. Open **Settings → Agents** to see which launchers Nimbus found. Nimbus checks local chat compatibility automatically on startup; choose **Check CLIs** to run it again. Expand an agent to see setup help and run **Check account** for ACP chat credentials. Both checks run outside your project. Model access, quota, billing and project settings can still vary.
2. Follow the setup below for the agent you want. After installing or updating a CLI, choose **Check CLIs** again. If you changed `PATH` or another environment variable, restart Nimbus from a fresh terminal with those settings.
3. Open a project and select the agent in the composer. Opening a folder trusts it, so review it first. Once a project folder is open, Nimbus preloads available agents' model, effort, permission and slash-command pickers in the background before your first prompt.
4. Check the agent's mode under **Permissions**. Choose a model if the agent offers one, or keep its default. Review tool requests and deny anything unexpected. Project hooks and existing CLI permissions can allow commands without a prompt. Agents can read files outside the project and send code to their provider. See [Security](../SECURITY.md).

If sign-in is required, finish it in **Settings → Agents** or through the CLI, then retry. Nimbus never resends a prompt automatically. If the conversation has ended, start a new session. Close existing sessions before changing accounts. Signing in through Nimbus can also change the account used in your terminal.

## Codex

Use the sign-in action in **Settings → Agents → Codex** and finish in the browser, or run `codex login` with the [Codex CLI](https://learn.chatgpt.com/docs/codex/cli). Check the active login with `codex login status`. ChatGPT usage follows your [plan and workspace limits](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan). A [Codex API-key login](https://learn.chatgpt.com/docs/auth) incurs separate API charges.

The [Codex ACP adapter](https://github.com/agentclientprotocol/codex-acp) starts OpenAI's local app server. Nimbus asks for [account status](https://github.com/agentclientprotocol/codex-acp/blob/main/docs/auth-status.md) and only requests [browser authentication](https://github.com/agentclientprotocol/codex-acp/blob/main/docs/authentication.md) when you choose **Sign in with ChatGPT**. The adapter must advertise the `chat-gpt` method. If browser login is unavailable, sign in with the CLI.

OpenAI [excludes commercial and hosted services from app-server authentication](https://learn.chatgpt.com/docs/app-server#auth-endpoints) and recommends its separate [Sign in with ChatGPT integration](https://developers.openai.com/siwc) for developers. Do not deploy this login path as a paid or hosted service, share an account or circumvent [OpenAI's usage restrictions](https://openai.com/policies/terms-of-use/).

## Claude Agent

### Use a subscription in the terminal

1. [Install Claude Code](https://code.claude.com/docs/en/quickstart). Put the native `claude` executable on `PATH` or set `CLAUDE_CODE_EXECUTABLE` to its absolute path. On Windows, use `claude.exe`. Nimbus also finds the executable behind npm and pnpm launchers on `PATH`. Restart Nimbus.
2. Open your project. Select **Claude Agent → Open terminal** in the composer, or choose **Open terminal** in **Settings → Agents → Claude Agent**. Nimbus doesn't ask for confirmation first, so only open folders you trust.
3. Follow [Claude Code's sign-in flow](https://code.claude.com/docs/en/authentication#log-in-to-claude-code) with your own account. Run `/status` in the terminal to confirm the active account and billing method. An API key or cloud configuration can take precedence over a subscription.

Nimbus starts your unmodified `claude` in the project without arguments or injected commands. The CLI uses its normal credentials and handles prompts, permissions and all built-in sign-in methods directly. This terminal runs independently of ACP. **Check account** shows **Claude subscription** when the CLI uses one. Chat stays unavailable for that account.

Return to a running terminal through **Recent sessions**. Use **Close session** and open another terminal for a fresh start. Nimbus does not save or index terminal output. Claude Code can keep its own history.

[Anthropic's hosting rules](https://code.claude.com/docs/en/legal-and-compliance#can-customers-offer-claude-code-in-their-products) allow users to sign in to the unmodified CLI with their own subscriptions. Unless separately agreed, distributors running Claude Code in a product must accept Anthropic's [Commercial Terms](https://www.anthropic.com/legal/commercial-terms), preserve every built-in sign-in method and leave billing to each user. They may not resell or intermediate usage or collect Claude.ai credentials or tokens.

### Use API or cloud billing in ACP chat

The [Claude ACP adapter](https://github.com/agentclientprotocol/claude-agent-acp) uses Anthropic's Agent SDK. **API or cloud usage is billed separately from Claude.ai.** Anthropic requires prior approval to offer Claude.ai login or subscription limits in third-party SDK products. See [Anthropic's credential rules](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use) and [SDK terms and branding](https://code.claude.com/docs/en/agent-sdk/overview#get-started).

Choose one method before starting Nimbus.

- [Install Claude Code](https://code.claude.com/docs/en/quickstart) and run [`claude auth login --console`](https://code.claude.com/docs/en/cli-reference). If asked, choose **Create an API key**. A keyless Console profile alone won't satisfy Nimbus's API-key check.
- Supply your own [Console API key](https://platform.claude.com/docs/en/manage-claude/api-keys) through `ANTHROPIC_API_KEY` in the launch environment or configure a trusted `apiKeyHelper` in your user settings.
- Follow the [Agent SDK cloud setup](https://code.claude.com/docs/en/agent-sdk/quickstart) for your organization's provider, such as Amazon Bedrock, Google Cloud's Agent Platform or Microsoft Foundry.

Check `claude auth status --text` and **Check account** before sending a prompt. Among these options, an enabled cloud provider normally takes priority, followed by `ANTHROPIC_API_KEY` and then `apiKeyHelper`. Review [credential precedence and managed settings](https://code.claude.com/docs/en/authentication#authentication-precedence) if the wrong account is active.

For chat, Nimbus uses the [adapter's subscription guard](https://github.com/agentclientprotocol/claude-agent-acp/blob/main/docs/air-extensions.md#auth-source-display) and checks `claude auth status --json` before starting a session and before sending each prompt. It requires a recognized API key source or cloud provider. It excludes subscription logins, setup tokens, bearer overrides and unrecognized credentials.

If the CLI fails or its status is unreadable, Nimbus blocks the prompt. You can retry in the same chat. If the CLI reports that you are signed out or using unsupported credentials, an existing chat ends. Fix the account and start a new session.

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
| Claude | Nothing. Type `/usage` in the Claude Code terminal |

Anthropic requires prior approval to offer Claude.ai [rate limits](https://code.claude.com/docs/en/agent-sdk/overview#get-started) in third-party products, and its docs don't say whether displaying them counts. Nimbus leaves them to the CLI. Don't add a background `claude` call to read them without Anthropic's written approval.

Some accounts have no limits to show, such as API-key logins and accounts whose organization hides them.

## Launcher troubleshooting

**Installed CLI** and **Bundled CLI** show where Nimbus found the launcher. Nimbus runs CLI checks automatically on startup, and **Check CLIs** refreshes them. The check verifies whether Node.js can load each adapter, compares Codex and Claude Code versions with the adapters’ minimums, and checks `agy acp --help` for Antigravity. A check mark indicates that the local checks passed. Use **Check account** separately to check sign-in.

If an adapter fails to load, a version is too old or the ACP command is unavailable, expand the row for instructions. Run **Check CLIs** again after the fix to enable new chats. Running sessions keep their existing processes. CLI results last until you reload or close Nimbus.

Nimbus chat uses [ACP v1](https://agentclientprotocol.com/protocol/v1/overview) over standard input and output. The two community adapters use Node.js. Their instructions and the [ACP authentication](https://agentclientprotocol.com/protocol/v1/authentication) and [security](https://agentclientprotocol.com/protocol/v1/security) guides describe technical compatibility. Each provider sets its own account rules.

| CLI | Installed version for ACP chat | Optional absolute executable path |
| --- | --- | --- |
| `codex` | 0.166.0 or newer | `CODEX_PATH` |
| `claude` | 2.1.327 or newer | `CLAUDE_CODE_EXECUTABLE` |
| `agy` | Includes `agy acp` | Must be on `PATH` |

An explicit path takes priority over `PATH`. Use a trusted executable (`.exe` on Windows). On `PATH`, Nimbus also follows the npm and pnpm `.cmd` launchers for `codex` and `claude` to their native executables without running the launchers. Fix or remove invalid overrides. When Nimbus can't find an installed Codex or Claude executable, ACP chat uses the copy bundled with the adapter. The interactive terminal always requires your own Claude Code installation.

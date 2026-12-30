# Security

## Report a vulnerability

[Send a private vulnerability report on GitHub](https://github.com/kilwizac/nimbus/security/advisories/new). Keep sensitive details out of public issues and pull requests.

Include the Nimbus commit or version, operating system, affected agent and expected permission behavior. Describe the impact and the smallest steps that reproduce it using a disposable project. Replace private paths, credentials, prompts and source code with examples. If you exposed a credential, revoke it through its provider.

Nimbus is in early development. Please indicate whether the issue also affects the current `main` branch if you can check safely.

## Running agents

- **Project access.** Opening a folder in Nimbus trusts it. Nimbus checks CLI compatibility automatically on startup outside your project. Once a project folder is open, Nimbus starts available agents there without a separate confirmation to preload pickers and slash commands. Project hooks and helpers can run immediately. Only open folders you trust. Agents run with your OS permissions. Review your CLI's sandbox, tool access and provider settings before using it with sensitive files.
- **Accounts.** Use the [supported account flows](docs/agents.md). Only the local CLI or adapter should handle login and token refresh. Nimbus passes a fixed method ID for browser sign-in. Its account panel receives only a status, never the agent's account record. [Usage checks](docs/agents.md#plan-limits) run the Codex adapter, `agy` and, only if you turn on Claude limits, the Claude adapter in the background. They pass on only limits, reset times, credits and model names. Stop sessions before switching accounts.
- **Environment.** For ACP chat, Nimbus drops common credentials for other agents, Claude OAuth and bearer overrides and automatic Codex login requests. Shared cloud credentials, files, other environment variables and project settings may still be accessible. Use trusted binaries on an absolute `PATH` and never put credentials in prompts or project files.
- **Interactive terminal.** Nimbus runs your installed `claude` directly with its normal authentication environment. Review permission requests in the CLI. Terminal input and output pass through Nimbus in memory. Nimbus neither saves a transcript nor indexes its contents for search, and reads the terminal's text only when you attach it to a message. Use **Close session** to stop the terminal. Claude Code may retain history and credentials independently.
- **Approvals.** Check the shield in the composer for the agent's permission mode. An agent may run tools under existing permissions without sending a request. Nimbus shows ACP requests in the requesting thread and never selects an approval automatically. Review the agent's option labels carefully. Some choices grant access for a whole turn or future requests. Stop the session if the request or its source is unclear.
- **Agent content.** Previews, tool output, questions and mode descriptions come from the agent. Keep credentials out of forms. Nimbus displays Markdown links and images as text. Startup diagnostics use recognized causes and keep raw adapter logs out of the renderer.
- **Attachments.** Images, changes, output, issues and pages that you attach go to the agent's provider with your message. Check a diff or terminal output for secrets first. Nimbus opens a link only when you attach it, without your browser's cookies, and runs the GitHub CLI with your own sign-in for GitHub issues and pull requests. Attached text is marked as untrusted data, but an agent may still follow instructions hidden in it.
- **Data handling.** The paperclip and `@` insert file paths into a prompt. Agents can read files and send data to their providers. Closing the window clears Nimbus conversations from memory. It does not erase agent logs, provider history or file changes.
- **Updates.** Copies installed with the Windows installer ask GitHub for new versions and download them in the background. No account, project or conversation data is sent. Nimbus checks each download against the checksum published with the release. Releases aren't code-signed yet, so that check can't prove who published them.
- **Development.** Keep the development server on the loopback interface. The renderer has access to the Nimbus bridge, including methods that start local agents.

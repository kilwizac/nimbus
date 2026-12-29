# Security

## Report a vulnerability

[Send a private vulnerability report on GitHub](https://github.com/kilwizac/nimbus/security/advisories/new). Keep sensitive details out of public issues and pull requests.

Include the Nimbus commit or version, operating system, affected agent and expected permission behavior. Describe the impact and the smallest steps that reproduce it using a disposable project. Replace private paths, credentials, prompts and source code with examples. If you exposed a credential, revoke it through its provider.

Nimbus is in early development. Please indicate whether the issue also affects the current `main` branch if you can check safely.

## Running agents

- **Project access.** Nimbus starts an agent in the selected directory. The agent inherits your account permissions and environment variables. Review the agent's sandbox, tool access and provider settings before using it with sensitive files.
- **Approvals.** Nimbus presents permission requests received over ACP in a native dialog. Denial is the default. An agent may run tools under existing permissions without sending a request. Stop the session if the request or its source is unclear.
- **Data handling.** The paperclip inserts file paths into a prompt. Agents can read files and send data to their providers. Closing the window clears Nimbus conversations from memory. It does not erase agent logs, provider history or file changes.
- **Development.** Keep the development server on the loopback interface. The renderer has access to the Nimbus bridge, including methods that start local agents.

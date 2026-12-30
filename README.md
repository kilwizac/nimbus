<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/lockup/nimbus-horizontal-on-dark.png">
    <img src="brand/lockup/nimbus-horizontal-on-light.png" width="400" alt="Nimbus">
  </picture>
</p>

<p align="center">
  <strong>A calm place to work with all your coding agents.</strong><br>
  Codex, Claude and Google Antigravity, side by side in one desktop app.
</p>

<p align="center">
  <a href="#get-started">Get started</a> ·
  <a href="docs/guide.md">User guide</a> ·
  <a href="docs/agents.md">Connect your agents</a> ·
  <a href="https://github.com/kilwizac/nimbus/issues/new/choose">Report a bug</a>
</p>

![The Nimbus home screen, with blue and gold clouds above the words “What shall we build?” and a message box with Codex selected](docs/workspace.png)

Open a project, pick an agent and tell it what you need. Start another while the first one works. Nimbus shows you who's busy, who's finished and who's waiting for you.

> [!NOTE]
> Nimbus is in early development. There's an installer for Windows and an app for Macs with Apple silicon.

## What you can do

### Review changes before they happen

When an agent asks for permission, Nimbus shows you the request first. Read the edit, then allow it or turn it down. If you're not sure, ask another agent for a second opinion.

![Codex asking to edit a file in Nimbus, with the changed lines highlighted and buttons to deny it, allow it or get a second opinion](docs/review.png)

### Check the work and take it back

See everything a thread changed, comment on a line, and keep or reject each part. You can undo any turn, or ask a second agent to review the whole change.

### Take an issue all the way to a merge

Start from a GitHub, Linear or Jira issue, on a branch of its own. Commit, push and open the pull request without leaving Nimbus, then send failed checks and review comments back to the agent. The title bar always shows your branch and how its checks are doing.

### Keep several agents going

Each conversation gets its own spot in the sidebar. A blue dot means the agent is working, and an amber dot means it needs you. Hold **Ctrl+Space** to peek at any thread without leaving the one you're in. Your threads are still there after a restart, and you can bring in past Codex and Claude sessions from **Threads**.

![The Nimbus thread list with three conversations and a preview of the one where Codex is waiting for a response](docs/threads.png)

### Hand work to another agent

Choose **Hand off session** from the session menu (**⋯**) to continue with a different agent. You decide what carries over, including the goal, key decisions and file changes.

### See what's left of your plan

Bars in the sidebar show how much of your Codex and Antigravity limits remain. Hover over them to see when each limit resets. Claude limits are off until you turn them on in **Settings**.

### Use the accounts you already have

Nimbus runs the agents installed on your computer and leaves sign-in to each one. The message box only shows the agents you have, so you can start with one and add others later.

| Agent | How to connect |
| --- | --- |
| **Codex** | Install the Codex CLI, then sign in with ChatGPT |
| **Claude** | Install Claude Code, then sign in with your Claude subscription. You can also use an Anthropic API key or a supported cloud provider, billed separately |
| **Antigravity (Gemini)** | Install the Antigravity CLI, then sign in with Google |

[Connect your agents](docs/agents.md) walks you through each one, including billing and provider rules.

## Get started

### Install on Windows

1. Install [Node.js 24](https://nodejs.org/). Nimbus uses it to connect to Codex and Claude.
2. Download the installer (`setup.exe`) from the [latest release](https://github.com/kilwizac/nimbus/releases/latest) and run it. It installs for your account only and doesn't need administrator rights.

The installer isn't code-signed yet, so Windows may show a SmartScreen warning. Compare the file with `SHA256SUMS.txt` on the release page, then choose **More info → Run anyway**.

Nimbus downloads new versions in the background and installs them when you close it, or right away if you choose **Restart to update**. The zip on the release page doesn't update itself.

### Install on a Mac

You'll need a Mac with Apple silicon (M1 or later) and macOS 13 or later. On an Intel Mac, [run Nimbus from source](#run-from-source).

1. Install [Node.js 24](https://nodejs.org/). Nimbus uses it to connect to Codex and Claude.
2. Download the `.dmg` from the [latest release](https://github.com/kilwizac/nimbus/releases/latest), open it and drag Nimbus to **Applications**.

The app is signed and notarized, so macOS only asks you to confirm the first time you open it. It updates itself like the Windows version, as long as it's in **Applications**. You don't need the zip on the release page. Nimbus uses it for updates.

### Run from source

To work on Nimbus itself, you'll need [Git](https://git-scm.com/downloads), [Node.js 24](https://nodejs.org/) and [pnpm](https://pnpm.io/installation). Then run:

```sh
git clone https://github.com/kilwizac/nimbus.git
cd nimbus
pnpm install --frozen-lockfile
pnpm dev
```

The first launch takes a little longer while it downloads Electron.

### First steps

You can look around without connecting an account. Once Nimbus opens:

1. **Connect an agent.** Install Codex, Claude Code or Antigravity if you haven't yet. Then open **Settings → Agents**, choose **Check CLIs**, expand your agent and sign in.
2. **Open a project.** Press **Ctrl+O** and choose a folder.
3. **Say what you'd like to build.** Pick your agent, describe the task and press **Enter**.

On a Mac, use **Command** instead of Ctrl here. The [user guide](docs/guide.md) covers permissions, switching threads and every keyboard shortcut.

## Before you open a project

**Only open folders you trust.** Opening a folder lets agents start there without asking again. They run under your user account, can reach files outside the project and may send code to their provider.

Some agents start in a mode that lets them act without asking. Check the shield in the message box before your first message. [Security](SECURITY.md) has the details.

Nimbus saves your conversations on this computer until you close them. They aren't encrypted, and they can include code and command output. Agents may keep their own history too. The guide covers [what Nimbus keeps](docs/guide.md#what-nimbus-keeps).

## Help and contributing

Found a problem or have an idea? [Open an issue](https://github.com/kilwizac/nimbus/issues/new/choose). Please [report security problems privately](https://github.com/kilwizac/nimbus/security/advisories/new).

Want to work on Nimbus? The [contributor guide](CONTRIBUTING.md) covers the code, commands and tests. Logos and usage rules are in the [brand guide](brand/README.md).

## License and credits

Nimbus is licensed under the [Apache License 2.0](LICENSE).

Nimbus uses the [Geist](https://github.com/vercel/geist-font) and [Newsreader](https://github.com/productiontype/Newsreader) typefaces, a wordmark drawn from [Young Serif](https://github.com/noirblancrouge/YoungSerif), [Lucide](https://lucide.dev/) icons and agent marks from [Lobe Icons](https://github.com/lobehub/lobe-icons). Each keeps its own license.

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

![The Nimbus home screen, with blue and gold clouds above a message box that asks “What shall we build?”](docs/workspace.png)

Open a project, pick an agent and tell it what you need. Start another while the first one works. Nimbus shows you who's busy, who's finished and who's waiting for you.

> [!NOTE]
> Nimbus is in early development. It runs on Windows and macOS, and for now you start it from source. There are no installers yet.

## What you can do

### Review changes before they happen

When an agent asks for permission, Nimbus shows you the request first. Read the edit, then allow it or turn it down.

![Codex asking to edit a file in Nimbus, with the changed lines highlighted and buttons to deny or allow](docs/review.png)

### Keep several agents going

Each conversation gets its own spot in the sidebar. A blue dot means the agent is working, and an amber dot means it needs you. Hold **Ctrl+Space** to peek at any thread without leaving the one you're in.

![The Nimbus thread list with three conversations and a preview of the one where Codex is waiting for a response](docs/threads.png)

### Use the accounts you already have

Nimbus runs each agent on your computer and leaves sign-in to the agent itself.

| Agent | How to connect |
| --- | --- |
| **Codex** | Sign in with ChatGPT |
| **Claude, with a subscription** | Install Claude Code, then run it in the built-in terminal |
| **Claude, in chat** | Use an Anthropic API key or a supported cloud provider, billed separately from a subscription |
| **Antigravity (Gemini)** | Install the Antigravity CLI, then sign in with Google |

[Connect your agents](docs/agents.md) walks you through each one, including billing and provider rules.

## Get started

You'll need [Git](https://git-scm.com/downloads), [Node.js 24](https://nodejs.org/) and [pnpm](https://pnpm.io/installation). Then run:

```sh
git clone https://github.com/kilwizac/nimbus.git
cd nimbus
pnpm install --frozen-lockfile
pnpm dev
```

The first launch takes a little longer while it downloads Electron. You can look around without connecting an account.

Once Nimbus opens:

1. **Connect an agent.** Open **Settings**, expand the agent you want and follow the steps.
2. **Open a project.** Press **Ctrl+O** and choose a folder.
3. **Say what you'd like to build.** Pick your agent, describe the task and press **Enter**.

On a Mac, use **Command** instead of Ctrl here. The [user guide](docs/guide.md) covers permissions, switching threads and every keyboard shortcut.

## Before you open a project

**Only open folders you trust.** Opening a folder lets agents start there without asking again. They run under your user account, can reach files outside the project and may send code to their provider.

Some agents start in a mode that lets them act without asking. Check the shield in the message box before your first message. [Security](SECURITY.md) has the details.

Closing Nimbus clears your conversations from the app. Changes to your files stay, and agents may keep their own history.

## Help and contributing

Found a problem or have an idea? [Open an issue](https://github.com/kilwizac/nimbus/issues/new/choose). Please [report security problems privately](https://github.com/kilwizac/nimbus/security/advisories/new).

Want to work on Nimbus? The [contributor guide](CONTRIBUTING.md) covers the code, commands and tests. Logos and usage rules are in the [brand guide](brand/README.md).

## License and credits

The project license is undecided. No open-source license has been granted for Nimbus yet.

Nimbus uses the [Geist](https://github.com/vercel/geist-font) and [Newsreader](https://github.com/productiontype/Newsreader) typefaces, a wordmark drawn from [Young Serif](https://github.com/noirblancrouge/YoungSerif), [Lucide](https://lucide.dev/) icons and agent marks from [Lobe Icons](https://github.com/lobehub/lobe-icons). Each keeps its own license.

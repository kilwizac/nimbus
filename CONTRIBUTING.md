# Contributing to Nimbus

Bug reports, documentation fixes and focused pull requests are welcome. Contributions are accepted under the [Apache License 2.0](LICENSE). For changes to agent support or how sessions work, open an issue first so we can discuss the behavior.

## Report a problem

Search [existing issues](https://github.com/kilwizac/nimbus/issues) for the same symptoms. Include the operating system, Nimbus version or commit, Node.js version (and pnpm if you run from source), and the steps that reproduce the problem. For agent issues, mention the agent and whether the problem happens before or after sending a prompt.

Use an example project and a synthetic prompt. Remove personal paths, private code, credentials and conversation history from screenshots and logs. Follow the [security policy](SECURITY.md) for sensitive reports.

## Make a change

Follow the [local setup instructions](README.md#get-started). Use the pnpm version in `package.json` and keep `pnpm-lock.yaml` in sync with dependency changes.

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Start Electron with Vite renderer hot reload |
| `pnpm check` | Check the main process, preload, tests and Svelte components |
| `pnpm build` | Type-check and build into `out/` |
| `pnpm start` | Launch the most recent build |
| `pnpm test` | Build and run Playwright desktop tests with a local ACP fixture |
| `pnpm package` | Build the installer and zip for the system you're on into `dist/`. Releases need one run on Windows and one on a Mac |

Nimbus uses Electron and Svelte 5. The main process runs chat sessions over [ACP v1](https://agentclientprotocol.com/protocol/v1/overview) using standard input and output. The interactive terminal runs the CLI directly. A typed preload bridge connects the renderer to the main process.

| Path | Responsibility |
| --- | --- |
| `src/main/index.ts` | Electron window, project selection and IPC validation |
| `src/main/agents.ts`, `validation.ts`, `acp.ts` and `accounts.ts` | Launcher discovery, CLI validation, stdio transport, account checks and sign-in |
| `src/main/environment.ts` | The `PATH` and other variables from the user's shell, for a Mac app opened from Finder or the Dock |
| `src/main/updates.ts` | Background updates for installed copies |
| `src/main/scale.ts` | Saved interface size and window position, window zoom and native title bar controls |
| `src/main/history.ts` and `src/renderer/src/history.ts` | Threads, drafts, folders and worktrees saved between runs |
| `src/main/past.ts` | Past sessions listed from each agent's own history |
| `src/main/session.ts`, `settings.ts`, `reviews.ts` and `forms.ts` | ACP sessions, configuration, permission requests and questions |
| `src/main/snapshots.ts` and `checkpoints.ts` | Copies of a project's files around each turn, and undoing, rejecting or merging changes |
| `src/main/review.ts` | Reviews of a thread's changes by another agent |
| `src/main/repository.ts` and `github.ts` | Git status, commits, branches and pushes, and pull requests, checks, reviews and issues through the GitHub CLI |
| `src/main/draft.ts` | Commit messages and pull requests drafted by an agent |
| `src/main/trackers.ts` | Linear and Jira issues, and their encrypted keys |
| `src/main/attachments.ts` | Attachments in prompts, project file search, diffs, issues and web pages |
| `src/main/usage.ts` and `src/renderer/src/usage.svelte.ts` | Plan limits from each agent, and when to refresh them |
| `src/main/terminal.ts` and `src/renderer/src/ClaudeTerminal.svelte` | Interactive Claude Code process and its terminal display |
| `src/shared/bridge.ts` | Types shared by the main process and renderer |
| `src/preload/index.ts` | Methods exposed to the renderer as `window.nimbus` |
| `src/renderer/src/Settings.svelte` and `preferences.svelte.ts` | Settings dialog and the preferences saved in the renderer |
| `src/renderer/src/GitPanel.svelte`, `GitChanges.svelte`, `PullRequestView.svelte` and `repository.svelte.ts` | Git panel, and the state it shares with the title bar |
| `src/renderer/src/ChangesView.svelte`, `DiffFile.svelte` and `changes.ts` | Diffs, comments and findings |
| `src/renderer/src/` | Svelte components, styles and conversation state |
| `docs/` | User guide, agent setup and screenshots |
| `brand/` | Logo files, app icons, social images and usage rules |
| `tests/` | Playwright desktop tests and the local ACP agent |

Run `pnpm dev` while editing the renderer. Restart it after changing the main process or preload. Keep filesystem and process access in the main process. When adding a bridge method, update the shared types, expose only the operation needed and validate its arguments in the main process.

## Verify the change

- Run `pnpm check` for a quick TypeScript and Svelte check.
- Run `pnpm test` for the full check, production build and Electron tests. Close `pnpm dev` first because both commands write to `out/`.
- Cover changed behavior in `tests/desktop.spec.ts`. The tests use temporary profiles. Extend `tests/agent.mjs` to simulate agent responses without credentials or network calls.
- For interface changes, check the minimum window size of 780 × 600, keyboard navigation and long prompts.

CI runs `pnpm test` on Windows and on a Mac. Pushes and pull requests from branches in this repository run their Mac tests on a self-hosted Mac mini, labeled `nimbus-macos`. Pull requests from forks use GitHub's own machines and wait for a maintainer to approve each run. Before approving one, check that it doesn't change `.github/`, because an edited workflow could run on the Mac mini.

In the pull request, describe the problem and the user-visible change. List the tests and platforms you tried. Include a redacted screenshot when it helps explain a visual change.

## Publish a release

Installed copies update to the newest published release, so publishing one reaches everyone who installed Nimbus. Every release needs both the Windows and the Mac files. Without its own, a copy can't check for updates.

The Mac build needs a Developer ID Application certificate in your keychain, and a sign-in for Apple's notary service. Save the sign-in once with `xcrun notarytool store-credentials notary`.

1. In a pull request, raise the version in `package.json`, `src/main/acp.ts` and the version check in `tests/settings.spec.ts`. Always go up. Nimbus ignores older versions.
2. After it merges, run `pnpm package` on Windows and `APPLE_KEYCHAIN_PROFILE=notary pnpm package` on an Apple silicon Mac, each from a clean checkout of the same commit on `main`.
3. Draft a GitHub release tagged `v` plus the version. Attach these files from `dist/` without renaming them: from Windows, the installer, its `.blockmap`, the zip and `latest.yml`; from the Mac, the `.dmg`, the zip, its `.blockmap` and `latest-mac.yml`. Installed copies need the `.yml` files to find the update, and use the `.blockmap` files to download only what changed.
4. Attach `SHA256SUMS.txt` with the checksums of the installer, the `.dmg` and both zips.
5. Install the draft on both systems and check that it opens. On the Mac, download the `.dmg` in a browser so that macOS checks it. Then publish.

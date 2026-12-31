# Using Nimbus

This guide covers everyday use. To connect an agent for the first time, start with [Connect your agents](agents.md).

- [Start a session](#start-a-session)
- [Start from an issue](#start-from-an-issue)
- [Add context to a message](#add-context-to-a-message)
- [Send follow-ups while an agent works](#send-follow-ups-while-an-agent-works)
- [Save prompts you reuse](#save-prompts-you-reuse)
- [Choose what an agent can do](#choose-what-an-agent-can-do)
- [Review requests](#review-requests)
- [Follow an agent's work](#follow-an-agents-work)
- [Hand off a session](#hand-off-a-session)
- [Run subagents](#run-subagents)
- [Review and undo changes](#review-and-undo-changes)
- [Apply work from a worktree](#apply-work-from-a-worktree)
- [Commit, push and open pull requests](#commit-push-and-open-pull-requests)
- [Check your usage](#check-your-usage)
- [Switch between threads](#switch-between-threads)
- [Organize your threads](#organize-your-threads)
- [Edit an earlier message](#edit-an-earlier-message)
- [Open a past session](#open-a-past-session)
- [Export a conversation](#export-a-conversation)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Settings](#settings)
- [Updates](#updates)
- [What Nimbus keeps](#what-nimbus-keeps)

## Start a session

1. Choose **Open project** or press **Ctrl+O**. **Only open folders you trust.** Agents can start there without another confirmation. If you've already typed a message, opening the folder keeps it as a draft.
2. Check the folder name in the title bar, then pick an agent in the message box. Only the agents you've installed appear there.
3. Describe the task or choose a shortcut like **Explore codebase** under the empty message box. You can edit the prompt before you press **Enter** to send it. Press **Esc** in the message box to stop the agent.

Point to the project name or press **Tab** until the copy button appears beside it. Choose it to copy the project's path. If the thread has its own worktree, the button beside the worktree branch copies that folder's path instead.

The paperclip adds file names from your project to the message. It inserts the path as text, and the agent decides whether to read the file. Type `/` to see the commands your agent offers.

Your Claude subscription works directly in **Claude Agent** chat (sign in from **Settings → Agents** or run `claude auth login`). Select **Claude Agent → Open terminal** when you want the interactive Claude Code TUI directly. See [Claude Agent](agents.md#claude-agent).

## Start from an issue

Choose **Start from an issue** under the message box to hand an agent an issue from GitHub, Linear or Jira. Search for it, read it, then choose **Start with** your agent. If you've already written something in the message box, that goes along with the issue.

**Work in a new worktree** is on by default. The agent then works on a new branch in a separate copy of the project, starting from the newest version of your default branch. Turn it off to work in the project itself. When you open a pull request from that thread, Nimbus adds a line to the description that links the issue.

GitHub issues come through the [GitHub CLI](https://cli.github.com/), so install it and run `gh auth login` once. For Linear and Jira Cloud, add an API key under **Settings → Issues**. Nimbus only reads issues and never changes them.

## Add context to a message

- **Images.** Paste a screenshot or drop an image anywhere in the window. Nimbus accepts PNG, JPEG, GIF and WebP, and scales large images down.
- **Long text.** Text over 20 lines or 2,000 characters becomes an attachment when you paste it, so it doesn't fill the message box. To edit it as part of your message, click it and choose **Put in message**.
- **Files and folders.** Type `@` and part of a name, then press **Enter** or **Tab** to add the path. Press **Esc** to keep what you typed instead. Files that Git ignores aren't listed.
- **Changes.** Type `/diff` to attach your uncommitted changes, including new files.
- **Output.** Type `/output` to attach output from a command an agent ran or from an open Claude Code terminal.
- **Issues and web pages.** Type `/link`, then enter a GitHub issue number or a link. Nimbus reads GitHub issues and pull requests through the [GitHub CLI](https://cli.github.com/) if you've installed it. Other pages must open without signing in.
- **Another thread.** In a thread, type `/thread` to attach a summary of a different one.

These commands work at the start of a message or after a space. In the `@` and `/` lists, **Tab** takes the first suggestion. To choose a different one, use **↓** and **↑**, then press **Enter**.

Attachments appear above your message. Click one to see what's attached and choose **Copy text** for anything other than an image. Point to an attachment to remove it before you send. Long diffs, output and pages are cut at 100,000 characters.

Press **↑** in an empty message box to bring back messages you've sent since you opened Nimbus. If you've started writing, move the cursor to the start first. **↓** returns to your draft.

## Send follow-ups while an agent works

Keep typing while an agent works and press **Enter** to queue your message. Queued messages wait above the message box and go out in order as each turn finishes, even if you open another thread. You can edit or remove them until then.

Click a queued message or focus it and press **Enter** or **Space** to read it and see the attachment names. Previewing doesn't pause delivery. **Esc** closes the preview.

If you stop the agent or a turn fails, the queue pauses. Choose **Resume** to continue. Queuing another message also resumes it.

Codex and Claude can take a message in the middle of a turn. Press **Ctrl+Shift+Enter** to send it right away, or choose **Send now** beside a queued message. Antigravity doesn't support this, so its messages wait in the queue.

## Save prompts you reuse

Type `/prompts` or open **Settings → Saved prompts** to add a prompt, then type `/` and its name to use it. Put anything that changes each time in double braces, such as `Review {{file}} for bugs`. **Tab** moves between the blanks.

Choose **Duplicate** to adapt a prompt without changing the original. The copy appears in the `/` list after you choose **Save prompt**.

## Choose what an agent can do

The shield in the message box shows the agent's permission mode. Opening it starts the agent, which then lists the modes it supports. Read the descriptions before choosing one.

Nimbus keeps the mode the agent starts in, and some modes let it act without asking. Codex can start in **Auto review** and Claude can start in **Auto**. Check the shield before your first message.

Agents run under your user account. They can access files outside the project and may send prompts or code to their provider. In the terminal, Claude Code handles its own approvals. [Security](../SECURITY.md) explains this in more detail.

## Review requests

![A Codex request to edit a file, showing the changed lines and the Deny, Allow and Allow for this session buttons](review.png)

When an agent needs permission, a card appears above the message box. Check the folder, the changes and any commands, and scroll if the request is long. The agent supplies the choices, and some of them also cover future requests. If you aren't sure, reject the request or press **Esc** to stop.

For another agent's assessment, choose **Second opinion** and pick a reviewer, or **Audit with** if there's only one. The opinion doesn't grant permission. **Stop waiting** cancels the audit.

When subagents or more than one agent ask for approval at the same time, the card header names the worker and folder behind each request and shows how many are waiting. Use the pills or arrows at the top of the card to switch between pending requests and answer them in any order.

You can switch to another thread while a request is waiting. If the agent asks a series of questions, use **Back** to revise earlier answers before submitting.

## Follow an agent's work

Scroll up to read earlier messages while the agent works. **Jump to latest** brings you back to the end and follows new replies again. To copy one reply as Markdown, point to it and choose **Copy reply**.

Point to a code block for **Copy code**, or expand a command and point to its output for **Copy output**. You can also reach either button with **Tab**. If Nimbus cut the output short, only the part it kept is copied.

Press **Ctrl+F** to find text in the conversation. **Match case** narrows the results. **Enter** and **Shift+Enter** move between matches. **Clear search** starts a new search and **Esc** closes Find.

Expand a step in the conversation to see its output or file changes. Agents can also share plans, reasoning and notices, or ask you questions. When an agent reports context use and cost, they appear in the session menu (**⋯** at the top of the session). Once 75% of the context is used, the percentage also shows beside the menu.

If an agent disconnects, or doesn't stop within five seconds, Nimbus tries to resume the session when you send your next message. This only works if the agent supports it. Nimbus never resends the interrupted message. If the permission mode changed, Nimbus asks you to check it before you send again.

## Hand off a session

You can bring another agent into the same thread, branch work into one or more new threads, or send findings back to the thread you branched from.

### Switch agents in the same thread

Pick another agent in the message box, or start an empty message with `@codex`, `@claude` or `@antigravity`. Above the message box, the **will see:** tag chooses what the joining agent gets along with your next message:

- **Summary.** The goal, the plan, code changes and what went wrong.
- **Changes only.** Code changes and what went wrong, without the earlier plan, in a read-only mode for an unbiased review. After that turn finishes, choose **Let it make changes** under the reply if you want the agent to edit files next.
- **Recent messages.** The last 24 messages along with code changes and what went wrong.

### Hand off to a new thread

Press **Ctrl+Shift+H**, type `/handoff` or choose **Hand off session** in the session menu — even while the current agent is still working. To branch from an earlier point in the conversation instead of the end, point to a message and choose **Branch from here**.

- **Pick one or more agents.** Use **Tab** and the arrow keys to move through single-agent and context choices, or check **Multiple agents** to fan the task out to several agents in parallel.
- **Review and refine the brief.** Check **Next goal** and expand **Brief preview** to read or edit the exact Markdown brief before sending. Choose **Distill with** an agent to condense a long thread into a focused brief, or **Reset** to restore the automatic summary.
- **Tune what carries over.** Open **Options** to choose between **Summary**, **Recent messages**, **Full history** (a copy of the same agent's session, when supported) or **Changes only**, select individual plan items and problems, pick the target agent's model, effort or permission mode, or isolate the work in a Git worktree. When your repo has uncommitted edits, **Copy uncommitted changes into worktree** is checked by default so the new branch starts from your current files.
- **Claude Code terminal.** Choosing **Claude Code terminal** copies the brief for you to paste; Nimbus doesn't send it automatically.

An agent can also propose a hand-off on its own. When it does, a card appears above the message box where you can choose **Hand off now**, **Review & edit…** to adjust the details first, or **Dismiss**.

### Return to parent

On a handed-off thread, choose **Return to parent…** in the lineage bar under the title (or in the session menu or **Thread overview**) to bring the outcome back. Edit or **Distill** the summary, keep **Apply worktree changes to parent project first** checked if the child worked in its own worktree, optionally check **Archive this thread after returning**, and choose **Open in parent composer** or **Return & send**. If the parent thread is still running, **Return & send** queues the summary for the next turn, and worktree changes can be applied once the parent finishes.

### Lineage and Thread overview

Whenever a thread has a parent, branched children or subagents, a slim bar appears under the title. Choose **From …** to jump to the parent, click a child chip (or open the **branched** list when there are more than two) to switch to a branched thread, or click the subagent count to open **Thread overview**.

Choose **Thread overview** in the session menu (shown whenever a thread uses multiple agents, subagents, a worktree or parent/child links) to see every participating agent, active and finished **Subagents** (with **Stop** and **Open as thread**), **Related threads** (parent, children and **Return to parent…**), plans, problems and touched files. To copy a file path, click it or focus it and press **Enter** or **Space**.

## Run subagents

Subagents run helper tasks inline inside your current thread so you can research, review or edit in parallel without leaving the conversation.

- **Start one yourself.** Type `/subagent`, choose **Spawn subagent…** in the session menu, or switch to **Subagent** in the hand-off dialog (check **Multiple agents** to run several helpers at once). Choose **Read-only** to inspect without editing files, or **Can edit** to allow changes. In a Git repository with a commit, **Can edit** isolates the worker in its own Git worktree automatically so it stays out of your main folder's way.
- **Agent-started and native subagents.** Agents can also start subagents on their own, including across providers — for example, Codex asking Claude for a review or a parallel fix. Editing workers started by an agent automatically get an isolated worktree seeded with your uncommitted edits. When an agent spawns its own built-in subagent, Nimbus shows it inline as a **Native** card in the same stream.
- **Follow, steer and apply.** Each subagent appears as an expandable card in the conversation showing live progress, elapsed time, branch and changed files, with a **Stop** button while it runs. Expand a card to inspect its steps and output, copy its summary or touched file paths, or send a follow-up message directly inside the card. When a worker finishes in a worktree, choose **Apply to project** or **Discard worktree** right on the card. Choose **Open as thread** (or **Jump to thread** afterward) to promote a subagent into its own full thread, keeping its history and worktree.

## Review and undo changes

When a turn changes files, a line under the reply says how many. Choose **Review** there to see that turn, or **Changes** at the top of the session (**Ctrl+Shift+D**) to see everything the thread has changed. The menu above the files switches between the two. The project folder has to be in a Git repository.

- **Undo a turn.** **Undo** takes back what a turn did to your files, and **Redo** puts it back. Your own edits elsewhere in the same files stay. If later changes overlap, Nimbus names the files and changes nothing. The agent is told what you undid with your next message.
- **Accept or reject.** Use the buttons on a file, or point to one part of it. **Reject** takes the change out of your files, and you can undo that right after. **Accept** only marks it as reviewed. If the agent changes that part again, it needs another look.
- **Comment.** Click a line number to write a comment. Comments wait above the message box and go to the agent with your next message, along with the lines they're on.
- **Ask for a review.** **Review with** gives the changes to another agent, or to the same one in a new session. It works in a read-only or plan mode, and what it finds appears on the lines. Add a finding to your message to have it fixed, or dismiss it. Reviews count toward that agent's limits.

When several files changed, choose the file count to jump to a file. The arrows beside it skip fully accepted files and leave unfinished comments open. The button beside **Refresh** shows the old and new versions side by side.

Nimbus compares your files before and after each turn, so it also counts edits that you or another thread made in the same folder during it. It says so when another thread was working there. Files that Git ignores and new files over 10 MB aren't tracked, and Undo can't reverse anything else a command did, such as changes to a database.

## Apply work from a worktree

When you hand off a session or start an editing subagent, **Isolate in Git worktree** gives the agent a separate copy of the project. With **Copy uncommitted changes into worktree** checked, the copy starts with your current uncommitted edits too. **Apply to project** (in the title bar, on a subagent card, or via **Return to parent…**) brings back only the changes made in that worktree, committed or not. Your own uncommitted work stays, and nothing is committed for you.

If you both changed the same lines, Nimbus asks which version to use before it applies anything. Pick a side, keep both or edit the text. **First unresolved** takes you to the first missing decision without changing any choices. Once you've resolved every conflict, choose **Apply to project**.

**Discard worktree** deletes the copy and everything in it that you haven't applied. The thread carries on in the project, where the agent starts a new session with the recent messages. Closing the session deletes the worktree too, unless another thread still uses it. Nimbus asks first if that would lose files you haven't committed, or commits that aren't pushed or on another branch.

## Commit, push and open pull requests

The title bar shows the branch you're on, how many files changed, what's left to push or pull, and how the checks on GitHub are doing. Point to the branch for the full counts in a narrow window. Click it or press **Ctrl+Shift+G** to open the Git panel. Point to the panel heading for **Copy branch name**. In a thread with its own worktree, both show that worktree.

- **Commit.** Check the files you want, or leave them all unchecked to commit everything. Click a file to see its changes. **Draft** asks an agent to suggest the message, which you can edit first. You can't commit while an agent is working in the folder.
- **Find a file.** In a long list, filter by path or choose **Show more**. Filtering only changes what you see. The next commit still includes checked files outside the filter, or all changes if nothing is checked.
- **Push and pull.** **Pull** only moves your branch forward. If you and the remote both have new commits, merge or rebase them in a terminal or ask the agent to.
- **Open a pull request.** **Draft** fills in the title and description from your commits and follows the repository's template if it has one. **Push and open** pushes the branch and opens it.
- **Fix failed checks.** **Send to agent** gives the agent the end of the failed check's log. Logs are only available for GitHub Actions. For other checks, the agent gets a link.
- **Work through a review.** Choose **Show all** for additional checks or open threads. Collapsing the list keeps your unsent replies. Send comments to the agent, reply to them or resolve them. Replies are posted under your GitHub account.
- **Merge.** Choose how to merge, then confirm. With **Then delete the branch** checked, Nimbus also removes the branch here and on GitHub, along with its worktree, and brings your default branch up to date. It leaves everything in place if you have uncommitted files or commits that aren't in the merged pull request.

Pull requests, checks and reviews need the [GitHub CLI](https://cli.github.com/) and a repository on GitHub. Committing and pushing work with any remote. While you're using the window, Nimbus runs `git fetch` about every five minutes to see what others have pushed.

## Check your usage

The two bars above the gear in the sidebar show what's left of your plan limits, with Codex in blue on top and Antigravity in green below. Claude joins them in orange, in the middle, if you turn its limits on. A bar's background turns red at 20% or less. Hover over them to see every limit and when it resets, or click to keep the panel open.

Point to a reset countdown or press **Tab** to focus it for the local date, time and time zone. A dash means there's no current reset time.

Antigravity has separate limits for Gemini models and for Claude and GPT models. **In use** marks the set your current model draws from, and the bar follows it. If the limit behind your next message drops to 20% or runs out, a note appears next to the message box. You can still send, in case credits cover it.

Nimbus checks when you open the panel and after a turn ends. Once an agent has reported its limits, Nimbus also checks when it starts and about every five minutes while you're using the window. These checks don't send a prompt. If one fails, you see the last reading and its time.

Claude subscription limits are off by default. Turn on **Show Claude plan limits** in **Settings → General** to see them here, or open the terminal from the panel and type `/usage`. Some Claude models have a weekly limit of their own on top of the plan's. [Connect your agents](agents.md#plan-limits) explains how Nimbus reads them and why you have to opt in.

## Switch between threads

![The thread list open over a conversation, with a preview of another thread where Codex is waiting for a response](threads.png)

Each open thread has an icon in the sidebar, in the order you created them. A blue dot means the agent is working, an amber dot means it needs you (or a background terminal signaled for attention), a coral dot means it ran into a problem, and a green dot means a background turn finished cleanly. Opening a thread settles its finished or error dot; peeking leaves it alone. When the sidebar is hidden, the sidebar toggle shows the highest-priority dot.

- **Peek.** Hold **Ctrl+Space** to see every thread. Use **↑** and **↓** to preview replies. Press **Enter** to open one, or release Space to go back to what you were doing.
- **Cycle.** Hold **Ctrl** and tap **Tab** to move down the list. Release Ctrl to open the highlighted thread.
- **Jump.** Press **Ctrl+1** through **Ctrl+9** to open a thread by its number. Peek shows the numbers.
- **Archive.** Press **Ctrl+Shift+A** or choose **Archive session** in the session menu to move a settled chat off the sidebar without deleting it. Archived chats stay searchable with **Ctrl+K** and appear at the end of the **Threads** list, where you can also **Archive settled** threads at once. Sending a follow-up in an archived chat brings it back automatically, resuming the agent process when supported.

**Threads** (the magnifying glass in the sidebar, or **Ctrl+K**) lists every active and archived chat and open terminal, nesting handed-off child threads under their parent when you aren't filtering. Type to search titles, projects, tags, worktree branches, parent titles, subagent output and chat messages, including archived threads. Use **↑** and **↓** to move between matches and **Enter** to open one. Terminal output isn't searched. To search only the conversation you're in, press **Ctrl+F**.

## Organize your threads

These are in the session menu (**⋯**):

- **Rename.** Point to the title and choose the pencil, press **F2** or double-click the title. **Enter** saves and **Esc** cancels. Until you rename it, Nimbus names the thread after your first message, then uses the agent's own title if it sends one.
- **Pin.** Pinned threads stay at the top of the sidebar and the **Threads** list.
- **Tag.** Click the tags or their count beside the title to edit them. Choose one in **Threads** to filter by it, or type `#` and the tag. The match count updates as you type.

With more than one project open, **Threads** groups them by project. Choose **Show as one list** to turn that off.

## Edit an earlier message

Point to one of your messages and choose the pencil. Sending the edited message replaces it and everything after it. **Changes the agent already made to your files stay.** To take those back, [undo the turn](#review-and-undo-changes), either before you edit the message or from **Changes** afterward.

The agent forgets the replaced messages too. If it can't go back to that point, Nimbus starts a new session and gives it the recent messages before your edit.

## Open a past session

Open **Threads** and choose **Open a past session** to continue a conversation you started in Codex, Claude Code or another app that shares their history. You see sessions from the current folder first. If a session belongs to a folder you haven't opened in Nimbus, Nimbus asks before opening it.

Type to filter, use **↑** and **↓** to select a result, then press **Enter** to open it. To include other projects, select **Show sessions from every folder**.

## Export a conversation

Choose **Export transcript** in the session menu to save a Markdown file, or **Copy transcript** to paste it somewhere. Read it before you share it, since it can include code, file paths and command output.

## Keyboard shortcuts

On macOS, use **Command** in place of Ctrl, except for the three marked with \*, which use **Control**.

| Shortcut | Action |
| --- | --- |
| **Ctrl+N** | New session |
| **Ctrl+Shift+H** | Hand off session |
| **Ctrl+Shift+A** | Archive settled session |
| **Ctrl+O** | Open a project |
| **Ctrl+K** | List and search threads |
| **Ctrl+F** | Find in the conversation |
| **Ctrl+Shift+D** | Show the thread's changes |
| **Ctrl+Shift+G** | Show or hide the Git panel |
| **F2** | Rename session |
| **Ctrl+B** | Show or hide the sidebar |
| **Ctrl+,** | Settings |
| **Ctrl+1** to **Ctrl+9** | Open a thread by number |
| Hold **Ctrl+Space** \* | Peek at your threads |
| **Ctrl+Tab** \* | Next thread |
| **Ctrl+Shift+Tab** \* | Previous thread |
| **Enter** | Send the message, or queue it while an agent works |
| **Ctrl+Shift+Enter** | Send into the running turn |
| **↑** / **↓** | Previous or next sent message |
| **Shift+Enter** | New line |
| **Esc** | Stop the agent, or cancel Peek or a switch |

You can change the send key to **Ctrl+Enter** in **Settings → General**. While the terminal has focus, it receives your keystrokes, so use the sidebar to switch threads.

## Settings

Press **Ctrl+,** or choose the gear in the sidebar. Changes apply right away.

- **General.** Choose the agent for new sessions and the key that sends a message. **Desktop notifications** are off by default; set them to **Needs attention** (only when an agent needs input, hits a problem, or a background terminal signals) or **All updates** (also when a chat finishes cleanly). Notifications only appear while Nimbus is in the background, clear when you open the thread, and never fire when you stop a turn yourself. You can also change the size of the whole interface or just the terminal text, turn off the confirmation for closing idle sessions, and remove folders you no longer want agents to start in. Archiving is instant, and Nimbus always asks before closing one that is still working or a terminal that is still open.
- **Agents.** Check your CLIs and sign in. To sign in from your own terminal, expand an agent and choose **Copy sign-in command**. Copying doesn't run the command. See [Connect your agents](agents.md).
- **Issues.** See whether the GitHub CLI is signed in, and connect Linear or Jira to [start from their issues](#start-from-an-issue).
- **Saved prompts.** Add, edit or delete [prompts you reuse](#save-prompts-you-reuse).
- **Keyboard shortcuts.** Search by action or key combination. **Esc** clears a search before it closes Settings.
- **About.** Find your version, check for updates or report a bug.

## Updates

If you used the Windows installer, or Nimbus is in **Applications** on your Mac, it checks GitHub for a new version when it starts and every six hours, and downloads it in the background. **Restart to update** then appears in the title bar. Restarting stops running agents and closes terminals, so Nimbus asks first if you have any threads or unsent messages. Your conversations are still there afterward. It never restarts by itself. Choose **Keep working** to install the update when you close Nimbus instead. On a Mac, that means quitting it, not just closing the window.

**Settings → About** shows the update status and lets you check again. On a Mac, it also tells you if Nimbus has to be moved to **Applications** first. If you use the Windows zip or run Nimbus from source, get new versions from the [releases page](https://github.com/kilwizac/nimbus/releases).

## What Nimbus keeps

Nimbus remembers your settings, your saved prompts, the folders you've opened, where the window was and which agents have reported plan limits. It also saves your threads, including archived ones, attachments and messages you haven't sent, on this computer, along with copies of your project's files from before and after each turn. The files aren't encrypted, except for your Linear and Jira keys. [Security](../SECURITY.md) says where they are.

Closing the window stops every agent and terminal. When you send your next message in a saved thread, the agent picks up its session where it left off, in the permission mode you chose. If the agent doesn't support that, Nimbus starts a new session and gives it the recent messages. A queue comes back paused, so nothing is sent until you choose **Resume**. Terminals aren't saved.

Closing a session deletes Nimbus's copy of it, so its changes can't be undone afterward. Agents may keep their own history, and any changes they made to your files stay.

import { _electron, expect, test, type ElectronApplication, type TestInfo } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type {
  HandoffCapsule, HandoffDistillRequest, HandoffDistillResult, HandoffPrepareRequest,
  Prompt, PromptOutcome, SessionUpdate, WorktreeOptions
} from '../src/shared/bridge'

test.describe.configure({ timeout: 90_000 })

const peerPath = resolve('tests/subagent-agent.mjs')
const fakeAgyUrl = pathToFileURL(resolve('tests/fake-agy.mjs')).href
const gitFolder = process.platform === 'win32'
  ? resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '../../../cmd')
  : dirname(execFileSync('which', ['git'], { encoding: 'utf8' }).trim())

function createGitRepo(dir: string) {
  mkdirSync(dir, { recursive: true })
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' })
  git('init', '-b', 'main')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test User')
  git('config', 'core.autocrlf', 'false')
  writeFileSync(join(dir, 'app.ts'), 'export const app = 1\n')
  git('add', '.')
  git('commit', '-m', 'Initial commit')
  return git
}

function readLog(logFile: string): Record<string, unknown>[] {
  if (!existsSync(logFile)) return []
  return readFileSync(logFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as Record<string, unknown>)
}

function setupRealAgyFixture(info: TestInfo, extraEnv: Record<string, string> = {}) {
  const repoDir = info.outputPath('repo')
  const binDir = info.outputPath('bin')
  const profileDir = info.outputPath('profile')
  const logFile = info.outputPath('agent.log')
  createGitRepo(repoDir)
  mkdirSync(binDir, { recursive: true })
  mkdirSync(profileDir, { recursive: true })

  // Native Node binary named agy / agy.exe (Windows requires a real .exe; POSIX uses a symlink).
  const executable = join(binDir, process.platform === 'win32' ? 'agy.exe' : 'agy')
  if (process.platform === 'win32') copyFileSync(process.execPath, executable)
  else symlinkSync(process.execPath, executable)
  // Fallback "acp" in profileDir so early boot CLI validation succeeds even before NODE_OPTIONS is injected.
  writeFileSync(join(profileDir, 'acp'), `if (process.argv.includes('--help')) { console.log('Usage: agy acp'); process.exit(0) }\n`)

  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^(PATH|CODEX_PATH|CLAUDE_CODE_EXECUTABLE|NODE_OPTIONS)$/i.test(key)) env[key] = value
  }
  env.PATH = binDir + delimiter + gitFolder
  // Prevent any host Codex/Claude installs from interfering with deterministic Antigravity real-stack E2E tests.
  env.CODEX_PATH = './missing-codex'
  env.CLAUDE_CODE_EXECUTABLE = './missing-claude'
  env.NIMBUS_TEST_PEER = peerPath
  env.LOG_FILE = logFile
  env.MCP_TRANSPORT = 'http'
  env.MODE_PRESET = 'claude'
  env.CAN_STEER = '1'

  let app: ElectronApplication | undefined
  return {
    repoDir, binDir, profileDir, logFile, env: { ...env, ...extraEnv },
    async launch() {
      app = await _electron.launch({
        args: ['.', '--user-data-dir=' + profileDir],
        env: { ...env, ...extraEnv }
      })
      // Playwright strips NODE_OPTIONS on Electron launch; inject our agy preload hook before opening the window.
      await app.evaluate((_electron, hookUrl) => {
        process.env.NODE_OPTIONS = '--import=' + hookUrl
      }, fakeAgyUrl)
      const page = await app.firstWindow()
      return { app, page }
    },
    async close() {
      await app?.close()
      app = undefined
      // Windows keeps the copied agy.exe locked briefly until child ACP processes finish exiting.
      await expect.poll(() => {
        try { unlinkSync(executable); return true } catch { return !existsSync(executable) }
      }).toBe(true)
    }
  }
}

async function openProjectInApp(app: ElectronApplication, page: Awaited<ReturnType<ElectronApplication['firstWindow']>>, repoDir: string) {
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
  }, repoDir)
  await expect(page.getByRole('combobox', { name: 'Project' })).toBeVisible()
  await page.keyboard.press('Control+o')
  await expect(page.getByRole('combobox', { name: 'Project' })).toHaveValue(repoDir)
  // Select Antigravity and wait for CLI check + preload to settle so composer is ready.
  const agyButton = page.getByRole('button', { name: 'Antigravity', exact: true })
  if (await agyButton.isVisible()) await agyButton.click()
  await expect(page.getByRole('button', { name: /Antigravity model/ })).toBeEnabled({ timeout: 20_000 })
}

// ============================================================================
// 1. Handoff v2 + Distill + Editable Brief + Recent messages + Seeded Worktree
//    + Multi-agent Fan-out + LineageBar navigation
// ============================================================================

test('Handoff v2 UI: Branch from here, Distill + editable brief, Recent messages, dirty worktree seeding, multi-agent fan-out, and clickable LineageBar', async ({}, info) => {
  const profileDir = info.outputPath('profile')
  const projectDir = info.outputPath('project')
  mkdirSync(profileDir, { recursive: true })
  mkdirSync(projectDir, { recursive: true })

  const app = await _electron.launch({
    args: ['.', '--user-data-dir=' + profileDir]
  })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow, ipcMain }, cwd) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1320, 860)
      const state = {
        prompts: [] as Prompt[],
        distills: [] as HandoffDistillRequest[],
        worktrees: [] as { project: string; label: string; options?: WorktreeOptions }[],
        prepareRequests: [] as HandoffPrepareRequest[]
      }
      Object.assign(globalThis, { __handoffV2: state })

      const handle = (ch: string, fn: (...args: any[]) => any) => {
        ipcMain.removeHandler(ch)
        ipcMain.handle(ch, fn)
      }
      const installed = { source: 'installed' as const, validation: { version: '1.0.0', minimum: '1.0.0' } }

      handle('workspace', () => ({
        platform: process.platform,
        projects: [{ name: 'nimbus-demo', path: cwd }],
        claudeTerminal: true,
        scale: 100,
        launchers: { codex: installed, claude: installed, antigravity: installed },
        checkingClis: false
      }))
      handle('history:load', () => ({ threads: [], resumable: [], unreadable: 0 }))
      handle('history:save', () => {})
      handle('history:draft', () => {})
      handle('session:preload', () => ({
        model: { current: 'default', options: [{ value: 'default', name: 'Default Model' }, { value: 'fast', name: 'Fast Model' }] },
        mode: { current: 'ask', options: [{ value: 'ask', name: 'Ask' }, { value: 'read-only', name: 'Read-only' }] }
      }))
      handle('session:configure', () => ({
        model: { current: 'default', options: [{ value: 'default', name: 'Default Model' }, { value: 'fast', name: 'Fast Model' }] },
        mode: { current: 'ask', options: [{ value: 'ask', name: 'Ask' }, { value: 'read-only', name: 'Read-only' }] }
      }))
      handle('session:close', () => {})
      handle('session:park', () => true)
      handle('session:notify', () => {})
      handle('session:dismiss-notification', () => {})
      handle('git:status', () => ({ state: 'none' }))
      handle('pull:status', () => ({ state: 'none' }))

      handle('session:prompt', (event, req: Prompt): PromptOutcome => {
        state.prompts.push(req)
        const emit = (u: SessionUpdate) => event.sender.send('session:update', req.id, u)
        emit({ type: 'text', text: `${req.agent.toUpperCase()} reply to: ${req.text}` })
        return 'completed'
      })

      handle('handoff:prepare', (_event, req: HandoffPrepareRequest): HandoffCapsule => {
        state.prepareRequests.push(req)
        return {
          sourceThreadId: req.threadId,
          sourceTitle: req.sourceTitle,
          sourceAgents: req.sourceAgents,
          project: req.project,
          turnCount: 1,
          objective: 'Implement secure auth middleware',
          git: {
            isRepo: true,
            hasHead: true,
            branch: 'feat/auth',
            changedFiles: ['src/auth.ts'],
            diffStat: ' src/auth.ts | 10 ++++++----',
            diffExcerpt: '-old\n+new'
          },
          decisions: [{ id: 'dec-1', summary: '[done] Use constant-time signature check' }],
          negativeSpace: [{ id: 'neg-1', kind: 'error', summary: 'Legacy JWT parser rejected valid padding' }],
          touchedFiles: ['src/auth.ts'],
          canNativeFork: true,
          canNativeForkByAgent: { codex: true, claude: false, antigravity: false },
          recentReplies: [{ id: 'r1', agent: 'codex', text: 'CODEX reply to: Build auth module' }],
          recentTurns: [
            { role: 'user', agent: 'codex', text: 'Build auth module' },
            { role: 'assistant', agent: 'codex', text: 'CODEX reply to: Build auth module' }
          ],
          ...(req.fromMessageId ? {
            fromMessageId: req.fromMessageId,
            fromMessageLabel: 'CODEX reply to: Build auth module'
          } : {})
        }
      })

      handle('handoff:distill', (_event, req: HandoffDistillRequest): HandoffDistillResult => {
        state.distills.push(req)
        return {
          agent: req.agent,
          objective: 'Distilled: harden auth middleware and write tests',
          brief: '## Distilled Brief\nConstant-time signature check is ready; add regression tests next.',
          decisions: ['[done] Use constant-time signature check', 'Add edge-case tests'],
          negativeSpace: ['Avoid legacy JWT parser']
        }
      })

      let wtSeq = 0
      handle('worktree:create', (_event, project: string, label: string, options?: WorktreeOptions) => {
        state.worktrees.push({ project, label, options })
        wtSeq++
        return {
          path: cwd + '/.wt-' + wtSeq,
          branch: `nimbus/fanout-${wtSeq}`,
          parentProject: project,
          base: 'abc1234',
          seeded: !!options?.seedDirtyChanges,
          baseTree: options?.seedDirtyChanges ? 'tree-' + wtSeq : undefined
        }
      })
    }, projectDir)

    await page.reload()
    const composer = page.getByRole('textbox', { name: 'Message' })
    await expect(composer).toBeVisible()

    // Send first prompt in parent thread (Codex)
    await composer.fill('Build auth module')
    await composer.press('Enter')
    await expect(page.getByRole('log')).toContainText('CODEX reply to: Build auth module')

    // Hover Codex's reply and click "Branch from here" -> opens HandoffDialog with Branch-from-here banner!
    await page.getByText('CODEX reply to: Build auth module').hover()
    await page.getByRole('button', { name: 'Branch from here' }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Hand off' })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('Branching from earlier message')
    await expect(dialog).toContainText('CODEX reply to: Build auth module')

    // Expand Brief preview and click Distill
    await dialog.getByRole('button', { name: 'Brief preview' }).click()
    const briefBox = dialog.getByRole('textbox', { name: 'Brief preview' })
    await expect(briefBox).toBeVisible()
    await expect(briefBox).toHaveValue(/Implement secure auth middleware/)

    await dialog.getByRole('button', { name: /Distill with/ }).click()
    await expect(dialog.getByText('Distilled', { exact: true })).toBeVisible()
    await expect(briefBox).toHaveValue(/## Distilled Brief/)
    await expect(dialog.getByRole('textbox', { name: 'Next goal' })).toHaveValue('Distilled: harden auth middleware and write tests')

    // Edit brief manually -> Edited badge + Reset button appear
    await briefBox.fill('## Custom User Brief\nFocus strictly on unit tests.')
    await expect(dialog.getByText('Edited', { exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Reset' })).toBeVisible()

    // Open Options -> check Recent messages mode exists, enable worktree + dirty seeding
    await dialog.locator('details summary').click()
    await expect(dialog.getByRole('radio', { name: /Recent messages/ })).toBeVisible()
    await dialog.getByLabel('Isolate in Git worktree').check()
    const seedCheck = dialog.getByLabel('Copy uncommitted changes into worktree')
    await expect(seedCheck).toBeVisible()
    await expect(seedCheck).toBeChecked()

    // Enable Multiple agents fan-out -> select Claude Agent + Antigravity -> Hand off to 2 agents
    await dialog.getByLabel('Multiple agents').check()
    const targetsGroup = dialog.getByRole('group', { name: 'Target agents' })
    const claudeBox = targetsGroup.getByLabel(/Claude Agent/)
    const agyBox = targetsGroup.getByLabel(/Antigravity/)
    if (!(await claudeBox.isChecked())) await claudeBox.check()
    if (!(await agyBox.isChecked())) await agyBox.check()

    await dialog.getByRole('button', { name: 'Hand off to 2 agents' }).click()
    await expect(dialog).toBeHidden()

    // Verify both child threads ran with seeded worktrees and custom brief!
    const recorded = await app.evaluate(() => (globalThis as any).__handoffV2)
    expect(recorded.distills).toHaveLength(1)
    expect(recorded.worktrees).toHaveLength(2)
    expect(recorded.worktrees[0].options?.seedDirtyChanges).toBe(true)
    expect(recorded.worktrees[1].options?.seedDirtyChanges).toBe(true)

    const fanoutPrompts = recorded.prompts.slice(1) as Prompt[]
    expect(fanoutPrompts).toHaveLength(2)
    expect(fanoutPrompts.map(p => p.agent).sort()).toEqual(['antigravity', 'claude'])
    for (const p of fanoutPrompts) {
      expect(p.context?.brief).toBe('## Custom User Brief\nFocus strictly on unit tests.')
    }

    // Verify LineageBar parent breadcrumb navigation -> jump back to parent -> verify both children chips!
    const lineage = page.getByRole('region', { name: 'Thread lineage' })
    await expect(lineage).toBeVisible()
    await lineage.getByRole('button', { name: /From.*Build auth module/ }).click()

    await expect(page.getByRole('log')).toContainText('CODEX reply to: Build auth module')
    const childrenGroup = lineage.getByRole('group', { name: 'Branched threads' })
    await expect(childrenGroup.getByRole('button')).toHaveCount(2)

    // Jump into one of the children from parent's LineageBar!
    await childrenGroup.getByRole('button').first().click()
    await expect(lineage.getByRole('button', { name: /From.*Build auth module/ })).toBeVisible()
  } finally {
    await app.close()
  }
})

// ============================================================================
// 2. Two-Way Return-to-Parent Loop (REAL Git Worktree + REAL Apply on Disk)
// ============================================================================

test('Two-way Return-to-parent loop: hands off to seeded worktree, edits file, returns & applies worktree to parent repo, and injects <handoff_return>', async ({}, info) => {
  const fixture = setupRealAgyFixture(info)
  // Seed parent repo with an uncommitted dirty edit to verify dirty-worktree seeding preserves it!
  writeFileSync(join(fixture.repoDir, 'app.ts'), 'export const app = 99 // parent dirty\n')

  try {
    const { app, page } = await fixture.launch()
    await openProjectInApp(app, page, fixture.repoDir)

    const composer = page.getByRole('textbox', { name: 'Message' })
    await composer.fill('Start parent task')
    await composer.press('Enter')
    await expect(page.getByRole('log')).toContainText('Echo(Start parent task)', { timeout: 15_000 })

    // Hand off into an isolated, dirty-seeded worktree!
    await page.keyboard.press('Control+Shift+H')
    const handoffDialog = page.getByRole('dialog', { name: 'Hand off' })
    await expect(handoffDialog).toBeVisible()
    await handoffDialog.getByRole('textbox', { name: 'Next goal' }).fill('edit-file:from-child.ts:export const childResult = 42')
    await handoffDialog.locator('details summary').click()
    await handoffDialog.getByLabel('Isolate in Git worktree').check()
    await expect(handoffDialog.getByLabel('Copy uncommitted changes into worktree')).toBeChecked()
    await handoffDialog.getByRole('button', { name: 'Hand off & start' }).click()
    await expect(handoffDialog).toBeHidden()

    // Child runs in isolated worktree and writes from-child.ts there (NOT in parent repoDir yet!)
    await expect(page.getByRole('region', { name: 'Isolated worktree' })).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole('log')).toContainText('Edited from-child.ts', { timeout: 15_000 })
    expect(existsSync(join(fixture.repoDir, 'from-child.ts'))).toBe(false)

    // Click "Return to parent…" in LineageBar -> ReturnHandoffDialog opens!
    const lineage = page.getByRole('region', { name: 'Thread lineage' })
    await lineage.getByRole('button', { name: 'Return to parent…' }).click()

    const returnDialog = page.getByRole('dialog', { name: 'Return to parent' })
    await expect(returnDialog).toBeVisible()
    const applyCheck = returnDialog.getByLabel('Apply worktree changes to parent project first')
    await expect(applyCheck).toBeVisible()
    await expect(applyCheck).toBeChecked()

    await returnDialog.getByRole('textbox', { name: 'Summary for parent' }).fill('Child created from-child.ts with childResult = 42.')
    await returnDialog.getByRole('button', { name: 'Return & send' }).click()
    await expect(returnDialog).toBeHidden()

    // 1. Worktree file applied cleanly to parent repo on disk while preserving parent's dirty edit!
    await expect.poll(() => existsSync(join(fixture.repoDir, 'from-child.ts')), { timeout: 15_000 }).toBe(true)
    expect(readFileSync(join(fixture.repoDir, 'from-child.ts'), 'utf8')).toBe('export const childResult = 42')
    expect(readFileSync(join(fixture.repoDir, 'app.ts'), 'utf8')).toBe('export const app = 99 // parent dirty\n')

    // 2. Switched back to parent thread with clickable "Returned from" divider, summary details & parent reply!
    await expect(page.getByRole('log')).toContainText('Returned from', { timeout: 15_000 })
    await expect(page.getByRole('log')).toContainText('Child created from-child.ts with childResult = 42.', { timeout: 15_000 })
    await expect(page.getByRole('log')).toContainText('Echo(Review the returned work from', { timeout: 15_000 })

    // 3. Verify parent ACP session actually received the <handoff_return> context block!
    const promptLogs = readLog(fixture.logFile).filter(e => e.event === 'prompt')
    expect(promptLogs.some(e => e.hasHandoffReturn === true)).toBe(true)

    // 4. Clicking the Returned divider navigates to child thread showing the "Returned" badge!
    await page.getByRole('log').getByRole('button', { name: /Returned from/ }).click()
    await expect(page.getByRole('region', { name: 'Thread lineage' })).toContainText('Returned')
  } finally {
    await fixture.close()
  }
})

// ============================================================================
// 3. Inline User-Initiated Subagent (/subagent) + Follow-up + BlackboardPanel
//    + Promote to Top-Level Thread (REAL Stack)
// ============================================================================

test('Inline user-initiated Subagent: /subagent spawns SubagentCard, expands transcript, accepts follow-up, shows in BlackboardPanel, and promotes via Open as thread', async ({}, info) => {
  const fixture = setupRealAgyFixture(info)
  try {
    const { app, page } = await fixture.launch()
    await openProjectInApp(app, page, fixture.repoDir)

    const composer = page.getByRole('textbox', { name: 'Message' })
    await composer.fill('Initialize main thread')
    await composer.press('Enter')
    await expect(page.getByRole('log')).toContainText('Echo(Initialize main thread)', { timeout: 15_000 })

    // Trigger /subagent slash command -> opens HandoffDialog in Subagent intent!
    await composer.fill('/subagent')
    await page.getByRole('button', { name: '/subagent' }).click()

    const dialog = page.getByRole('dialog', { name: 'Hand off' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Subagent', exact: true })).toHaveAttribute('aria-pressed', 'true')

    // Switch to Can edit (auto-isolates in Git worktree!) and spawn subagent
    await dialog.getByRole('button', { name: 'Can edit' }).click()
    await dialog.getByRole('textbox', { name: 'Next goal' }).fill('edit-file:inline-sub.ts:export const inlineOk = true')
    await dialog.getByRole('button', { name: 'Spawn subagent' }).click()
    await expect(dialog).toBeHidden()

    // Inline SubagentCard appears and completes with 1 file touched
    const card = page.getByRole('region', { name: /Subagent:/ })
    await expect(card).toBeVisible({ timeout: 15_000 })
    await expect(card).toContainText('1 file', { timeout: 15_000 })

    // Expand SubagentCard -> verify nested transcript & touched file chip
    await card.locator('details > summary').first().click()
    await expect(card).toContainText('Edited inline-sub.ts')
    await expect(card.getByRole('group', { name: 'Touched files' })).toContainText('inline-sub.ts')

    // Send inline follow-up inside SubagentCard
    const followUpInput = card.getByRole('textbox', { name: /^Message / })
    await followUpInput.fill('follow-up inside subagent')
    await card.getByRole('button', { name: 'Send message to subagent' }).click()
    await expect(card).toContainText('Echo(follow-up inside subagent)', { timeout: 15_000 })

    // Open Thread overview (BlackboardPanel) via LineageBar subagent chip -> verify Subagents section!
    await page.getByRole('region', { name: 'Thread lineage' }).getByRole('button', { name: /1 subagent/ }).click()
    const overview = page.getByRole('dialog', { name: 'Thread overview' })
    await expect(overview).toBeVisible()
    await expect(overview.getByRole('region', { name: 'Subagents' })).toContainText('inline-sub.ts')
    await overview.getByRole('button', { name: 'Close overview' }).click()
    await expect(overview).toBeHidden()

    // Promote subagent cleanly via "Open as thread" -> becomes top-level thread with worktree intact!
    await card.getByRole('button', { name: /Open as thread/ }).click()
    await expect(page.getByRole('region', { name: 'Isolated worktree' })).toBeVisible({ timeout: 10_000 })
    await expect(page.getByRole('log')).toContainText('Echo(follow-up inside subagent)')

    // Live promoted session continues working cleanly!
    await composer.fill('after promotion turn')
    await composer.press('Enter')
    await expect(page.getByRole('log')).toContainText('Echo(after promotion turn)', { timeout: 15_000 })
  } finally {
    await fixture.close()
  }
})

// ============================================================================
// 4. REAL Agent-Initiated MCP Subagents + HandoffSuggestionBar
//    + Multi-Worker ReviewCard Switcher
// ============================================================================

test('Agent-initiated MCP orchestration: renders SubagentCard, HandoffSuggestionBar, and multi-worker ReviewCard switcher with subagent attribution', async ({}, info) => {
  const fixture = setupRealAgyFixture(info)
  try {
    const { app, page } = await fixture.launch()
    await openProjectInApp(app, page, fixture.repoDir)

    const composer = page.getByRole('textbox', { name: 'Message', exact: true })

    // 1. Parent invokes nimbus_spawn_subagent (read-only) + nimbus_suggest_handoff over real Nimbus MCP!
    const mcpStep1 = [
      {
        name: 'nimbus_spawn_subagent',
        arguments: { title: 'MCP Research Worker', task: 'inspect mcp result', mode: 'read-only', wait: true }
      },
      {
        name: 'nimbus_suggest_handoff',
        arguments: {
          targetAgent: 'antigravity',
          mode: 'capsule',
          goal: 'Review MCP findings',
          reason: 'Fresh session recommended after research'
        }
      }
    ]
    await composer.fill('mcp:' + JSON.stringify(mcpStep1))
    await composer.press('Enter')

    // SubagentCard appears inline for MCP-spawned worker
    const researchCard = page.getByRole('region', { name: 'Subagent: MCP Research Worker' })
    await expect(researchCard).toBeVisible({ timeout: 15_000 })
    await expect(researchCard).toContainText('Read-only')
    await expect(researchCard).toContainText('Done', { timeout: 15_000 })
    await researchCard.locator('details > summary').first().click()
    await expect(researchCard).toContainText('Echo(inspect mcp result)')

    // HandoffSuggestionBar appears above Composer
    const suggestionBar = page.getByRole('region', { name: 'Handoff suggestion' })
    await expect(suggestionBar).toBeVisible({ timeout: 15_000 })
    await expect(suggestionBar).toContainText('Review MCP findings')
    await expect(suggestionBar).toContainText('Fresh session recommended after research')

    // "Review & edit…" opens pre-filled HandoffDialog
    await suggestionBar.getByRole('button', { name: 'Review & edit…' }).click()
    const handoffDialog = page.getByRole('dialog', { name: 'Hand off' })
    await expect(handoffDialog).toBeVisible()
    await expect(handoffDialog.getByRole('textbox', { name: 'Next goal' })).toHaveValue('Review MCP findings')
    await page.keyboard.press('Escape')
    await expect(handoffDialog).toBeHidden()

    // "Dismiss" removes the suggestion card
    await suggestionBar.getByRole('button', { name: 'Dismiss' }).click()
    await expect(suggestionBar).toBeHidden()

    // 2. Spawn 2 concurrent edit workers via MCP that both request permission -> multi-worker ReviewCard switcher!
    const mcpStep2 = [
      {
        name: 'nimbus_spawn_subagent',
        arguments: { title: 'Worker Alpha', task: 'ask-permission:alpha.ts:export const a = 1', mode: 'edit', wait: false }
      },
      {
        name: 'nimbus_spawn_subagent',
        arguments: { title: 'Worker Beta', task: 'ask-permission:beta.ts:export const b = 2', mode: 'edit', wait: false }
      }
    ]
    await composer.fill('mcp:' + JSON.stringify(mcpStep2))
    await composer.press('Enter')

    const reviewCard = page.getByRole('region', { name: 'Permission requested' })
    await expect(reviewCard).toBeVisible({ timeout: 15_000 })
    await expect(reviewCard).toContainText('2 waiting', { timeout: 15_000 })

    // Switcher displays both worker pills -> pick Worker Beta FIRST (out-of-order triage!) and Allow it!
    const switcher = reviewCard.getByRole('group', { name: 'Switch pending request' })
    await expect(switcher).toBeVisible()
    await switcher.getByRole('button', { name: 'Worker Beta' }).click()
    await expect(reviewCard).toContainText('Write beta.ts')
    await reviewCard.getByRole('button', { name: 'Allow', exact: true }).click()

    // Remaining request switches to Worker Alpha -> Deny it!
    await expect(reviewCard).toContainText('Worker Alpha', { timeout: 10_000 })
    await expect(reviewCard).toContainText('Write alpha.ts')
    await reviewCard.getByRole('button', { name: 'Deny', exact: true }).click()

    // Both reviews resolved -> ReviewCard closes and both cards settle!
    await expect(reviewCard).toBeHidden({ timeout: 10_000 })
    const betaCard = page.getByRole('region', { name: 'Subagent: Worker Beta' })
    const alphaCard = page.getByRole('region', { name: 'Subagent: Worker Alpha' })
    await expect(betaCard).toContainText(/Done|1 file/, { timeout: 15_000 })
    await expect(alphaCard).toContainText(/Done|1 file/, { timeout: 15_000 })

    await betaCard.locator('details > summary').first().click()
    await expect(betaCard).toContainText('ALLOWED:beta.ts')
    await alphaCard.locator('details > summary').first().click()
    await expect(alphaCard).toContainText('PERMISSION_REJECTED')
  } finally {
    await fixture.close()
  }
})

// ============================================================================
// 5. REAL Native ACP RFD Subagent -> Inline SubagentCard + Stop/Cancel
// ============================================================================

test('Native ACP RFD Subagent: upgrades session tool call to inline SubagentCard, streams child updates, and forwards Stop cancel', async ({}, info) => {
  const fixture = setupRealAgyFixture(info)
  try {
    const { app, page } = await fixture.launch()
    await openProjectInApp(app, page, fixture.repoDir)

    const composer = page.getByRole('textbox', { name: 'Message' })
    await composer.fill('native-ui-cancel')
    await composer.press('Enter')

    // Native subagent tool call upgrades seamlessly into a SubagentCard with "Native" badge!
    const nativeCard = page.getByRole('region', { name: 'Subagent: Native Code Scanner' })
    await expect(nativeCard).toBeVisible({ timeout: 15_000 })
    await expect(nativeCard).toContainText('Native')

    // Expand card -> verify streamed child message & touched file
    await nativeCard.locator('details > summary').first().click()
    await expect(nativeCard).toContainText('Scanning repository files for security issues...')
    await expect(nativeCard.getByRole('group', { name: 'Touched files' })).toContainText('src/scanner.ts')

    // Click inline Stop button -> forwards session/cancel for child sessionId and transitions card to Stopped!
    await nativeCard.getByRole('button', { name: 'Stop Native Code Scanner' }).click()
    await expect(nativeCard).toContainText('Stopped', { timeout: 10_000 })

    await expect.poll(() =>
      readLog(fixture.logFile).some(e => e.event === 'session/cancel' && e.sessionId === 'native-ui-scanner-1')
    ).toBe(true)
  } finally {
    await fixture.close()
  }
})

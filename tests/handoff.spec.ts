import { _electron, expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { auditReview, buildPromptBlocks, inspectWorkspaceGit, ThreadLedger } from '../src/main/handoff'
import { Session } from '../src/main/session'
import { formatCapsuleMarkdown } from '../src/renderer/src/workspace'
import type {
  AgentId, Answer, Configuration, HandoffCapsule, HandoffPrepareRequest,
  Limits, Prompt, PromptOutcome, ReviewAuditRequest, SessionUpdate
} from '../src/shared/bridge'

const SCREENSHOT_DIR = 'C:\\Users\\zacha\\.gemini\\antigravity\\brain\\17ce253b-d846-40f2-b0bd-b37e67a182bf'

function createTempGitRepo(dir: string) {
  mkdirSync(dir, { recursive: true })
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' })
  git('init', '-b', 'main')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test User')
  writeFileSync(join(dir, 'app.ts'), 'export const value = 1\n')
  git('add', 'app.ts')
  git('commit', '-m', 'Initial commit')
  writeFileSync(join(dir, 'app.ts'), 'export const value = 2\n')
  writeFileSync(join(dir, 'notes.md'), 'untracked note\n')
  return { dir, git }
}

function inlineAcpPeer(dir: string, name: string, body: string) {
  mkdirSync(dir, { recursive: true })
  const file = join(dir, name + '.mjs')
  const log = join(dir, name + '.calls')
  writeFileSync(log, '')
  writeFileSync(file, `
    import { appendFileSync } from 'node:fs'
    import { createInterface } from 'node:readline'
    const log = ${JSON.stringify(log)}
    const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }))
    const record = entry => appendFileSync(log, entry + '\\n')
    ${body}
  `)
  return {
    launch: { file: process.execPath, args: [file], env: {}, source: 'bundled' as const },
    calls: () => readFileSync(log, 'utf8').split('\n').filter(Boolean)
  }
}

test('inspectWorkspaceGit reads branch, changed files, diffStat, and diffExcerpt on a real repo', async ({}, info) => {
  const repoDir = info.outputPath('repo')
  const nonRepoDir = mkdtempSync(join(tmpdir(), 'nimbus-non-repo-'))
  try {
    createTempGitRepo(repoDir)

    const snap = await inspectWorkspaceGit(repoDir)
    expect(snap.isRepo).toBe(true)
    expect(snap.branch).toBe('main')
    expect(snap.changedFiles).toContain('app.ts')
    expect(snap.changedFiles).toContain('notes.md')
    expect(snap.diffStat).toContain('app.ts')
    expect(snap.diffExcerpt).toContain('-export const value = 1')
    expect(snap.diffExcerpt).toContain('+export const value = 2')

    const plain = await inspectWorkspaceGit(nonRepoDir)
    expect(plain).toEqual({ isRepo: false, changedFiles: [], diffStat: '', diffExcerpt: '' })
  } finally {
    rmSync(nonRepoDir, { recursive: true, force: true })
  }
})

test('ThreadLedger captures rejected reviews, failed tools, errors, stopped outcomes, and touched files', () => {
  const ledger = new ThreadLedger()
  ledger.recordPrompt('s1', 'codex', 'Fix auth token verification')
  ledger.recordUpdate('s1', 'codex', {
    type: 'tool',
    tool: {
      toolCallId: 't-fail',
      title: 'Run auth tests',
      status: 'failed',
      locations: [{ path: 'src/auth.ts' }]
    }
  })
  ledger.recordUpdate('s1', 'codex', {
    type: 'review',
    id: 'r1',
    review: {
      kind: 'permission',
      tool: { toolCallId: 't-edit', title: 'Write token helper', locations: [{ path: 'src/token.ts' }] },
      options: [
        { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
        { optionId: 'no', name: 'Deny', kind: 'reject_once' }
      ],
      missingEdit: false
    }
  })
  ledger.recordReviewAnswer('s1', 'r1', { optionId: 'no' })
  ledger.recordUpdate('s1', 'codex', {
    type: 'review',
    id: 'r2',
    review: {
      kind: 'form',
      message: 'Choose migration strategy',
      form: { fields: [] }
    }
  })
  ledger.recordReviewAnswer('s1', 'r2', null)
  ledger.recordUpdate('s1', 'codex', { type: 'error', text: 'Sandbox timed out' })
  ledger.recordOutcome('s1', 'stopped')

  const entries = ledger.getEntries('s1')
  expect(entries.some(e => e.kind === 'tool' && e.toolStatus === 'failed' && e.text.includes('Run auth tests'))).toBe(true)
  expect(entries.some(e => e.kind === 'rejected-review' && e.text.includes('Write token helper'))).toBe(true)
  expect(entries.some(e => e.kind === 'rejected-review' && e.text.includes('Choose migration strategy'))).toBe(true)
  expect(entries.some(e => e.kind === 'error' && e.text.includes('Sandbox timed out'))).toBe(true)
  expect(entries.some(e => e.kind === 'status' && e.text.includes('stopped'))).toBe(true)
  expect(ledger.getTouchedFiles('s1')).toEqual(['src/auth.ts'])

  ledger.clearSession('s1')
  expect(ledger.getEntries('s1')).toEqual([])
})

test('buildPromptBlocks omits primary prose in cold-read while relay includes decisions and negative space', () => {
  const git = {
    isRepo: true,
    branch: 'feat/auth',
    changedFiles: ['src/auth.ts'],
    diffStat: 'src/auth.ts | 2 +-',
    diffExcerpt: '-return true\n+return verify(token)'
  }
  const cold = buildPromptBlocks('Check for bugs', {
    mode: 'cold-read',
    summary: 'PRIMARY_MONOLOGUE_SHOULD_NOT_APPEAR',
    decisions: ['PRIMARY_DECISION_SHOULD_NOT_APPEAR'],
    git,
    negativeSpace: ['Rejected review: skip signature check']
  }, true)

  const coldContext = JSON.stringify(cold.slice(0, -1))
  expect(cold[0]).toMatchObject({ type: 'resource' })
  expect(coldContext).toContain('feat/auth')
  expect(coldContext).toContain('Rejected review: skip signature check')
  expect(coldContext).not.toContain('PRIMARY_MONOLOGUE_SHOULD_NOT_APPEAR')
  expect(coldContext).not.toContain('PRIMARY_DECISION_SHOULD_NOT_APPEAR')
  expect(cold.at(-1)).toEqual({ type: 'text', text: 'Check for bugs' })

  const relay = buildPromptBlocks('Continue implementation', {
    mode: 'relay',
    summary: 'Relay summary text </handoff_context>',
    decisions: ['Use constant-time comparison'],
    negativeSpace: ['Failed tool: legacy jwt decode'],
    git,
    attachedThreads: [{
      title: 'Earlier audit',
      agents: ['claude'],
      summary: 'Confirmed timing issue',
      touchedFiles: ['src/crypto.ts']
    }]
  }, false)

  const relayText = relay.map(b => b.type === 'text' ? b.text : '').join('\n')
  expect(relay.every(b => b.type === 'text')).toBe(true)
  expect(relayText).toContain('<attached_threads>')
  expect(relayText).toContain('Earlier audit')
  expect(relayText).toContain('Use constant-time comparison')
  expect(relayText).toContain('Failed tool: legacy jwt decode')
  expect(relayText).toContain('&lt;/handoff_context')
  expect(relay.at(-1)).toEqual({ type: 'text', text: 'Continue implementation' })
})

test('a handoff brief lists the selected plan items and problems by name', () => {
  const brief = formatCapsuleMarkdown({
    sourceThreadId: 't', sourceTitle: 'Harden auth', sourceAgents: ['codex'], project: 'atlas', turnCount: 1,
    objective: 'Finish auth hardening', git: { isRepo: false, changedFiles: [], diffStat: '', diffExcerpt: '' },
    decisions: [{ id: 'd1', summary: 'Compare tokens in constant time' }, { id: 'd2', summary: 'Rewrite the router' }],
    negativeSpace: [{ id: 'n1', kind: 'failed-tool', summary: 'Failed tool: legacy suite' }],
    touchedFiles: [], canNativeFork: false
  }, ['d1'], ['n1'], false)
  expect(brief).toContain('- Compare tokens in constant time')
  expect(brief).toContain('- Failed tool: legacy suite')
  expect(brief).not.toContain('Rewrite the router')
  expect(brief).not.toMatch(/- [dn]\d/)
})

test('a read-only turn uses the closest mode and gives back the previous one afterwards', async ({}, info) => {
  const modesPeer = (name: string, modes: { id: string; name: string }[]) => inlineAcpPeer(info.outputPath(name), name, `
    const modes = { currentModeId: ${JSON.stringify(modes[0].id)}, availableModes: ${JSON.stringify(modes)} }
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line)
      if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
      else if (method === 'session/new') send({ id, result: { sessionId: 's', modes } })
      else if (method === 'session/set_mode') { record('mode:' + params.modeId); send({ id, result: {} }) }
      else if (method === 'session/prompt') { record('prompt'); send({ id, result: { stopReason: 'end_turn' } }) }
    }
  `)
  const review = { mode: 'cold-read' as const, readOnly: true }

  const claude = modesPeer('claude-modes', [
    { id: 'acceptEdits', name: 'Accept edits' }, { id: 'default', name: 'Manual' }, { id: 'plan', name: 'Plan' }
  ])
  const updates: SessionUpdate[] = []
  const session = new Session('claude', process.cwd(), claude.launch, update => updates.push(update))
  try {
    session.configureOptions({ readOnly: true })
    await session.prompt('Review this', review)
    await session.prompt('Anything else?')
    expect(claude.calls()).toEqual(['mode:plan', 'prompt', 'prompt'])
    // Leaving read-only shows the usual mode before the next message is sent.
    session.configureOptions({ readOnly: false })
    expect((await session.configure()).mode?.current).toBe('acceptEdits')
    await session.prompt('Fix it')
    expect(claude.calls().slice(3)).toEqual(['mode:acceptEdits', 'prompt'])

    // A mode the person picks during a review is theirs to keep.
    session.configureOptions({ readOnly: true })
    await session.prompt('Review again', review)
    await session.configure({ setting: 'mode', value: 'default' })
    session.configureOptions({ readOnly: false })
    await session.prompt('Fix it')
    expect(claude.calls().slice(5)).toEqual(['mode:plan', 'prompt', 'mode:default', 'prompt'])
    expect(updates.filter(update => update.type === 'status')).toEqual([])
  } finally {
    session.close()
  }

  const other = modesPeer('no-read-only', [{ id: 'auto', name: 'Auto' }])
  const notices: SessionUpdate[] = []
  const unrestricted = new Session('antigravity', process.cwd(), other.launch, update => notices.push(update))
  try {
    unrestricted.configureOptions({ readOnly: true })
    await unrestricted.prompt('Review this', review)
    expect(other.calls()).toEqual(['prompt'])
    expect(notices).toContainEqual({ type: 'status', text: 'Antigravity has no read-only mode. It’s using its current permissions.' })
  } finally {
    unrestricted.close()
  }
})

test('session/fork forks an inline ACP session advertising sessionCapabilities.fork', async ({}, info) => {
  const peer = inlineAcpPeer(info.outputPath('fork-peer'), 'fork-agent', `
    const modes = {
      currentModeId: 'ask',
      availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'read-only', name: 'Read-only' }]
    }
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line)
      record(method + (params?.sessionId ? ':' + params.sessionId : ''))
      if (method === 'initialize') {
        send({ id, result: {
          protocolVersion: 1,
          agentCapabilities: { sessionCapabilities: { fork: {} } }
        } })
      } else if (method === 'session/new') {
        send({ id, result: { sessionId: 'orig-1', modes } })
      } else if (method === 'session/fork') {
        send({ id, result: { sessionId: 'fork-2', modes } })
      } else if (method === 'session/prompt') {
        send({ id, result: { stopReason: 'end_turn' } })
      }
    }
  `)
  const cwd = info.outputPath('fork-cwd')
  mkdirSync(cwd, { recursive: true })
  const sourceUpdates: SessionUpdate[] = []
  const forkUpdates: SessionUpdate[] = []
  const source = new Session('codex', cwd, peer.launch, u => sourceUpdates.push(u))
  const forked = new Session('codex', cwd, peer.launch, u => forkUpdates.push(u))
  try {
    expect(await source.prompt('hello')).toBe('completed')
    expect(source.canFork).toBe(true)
    expect(source.acpSessionId).toBe('orig-1')

    const result = await forked.forkFrom(source)
    expect(result.forked).toBe(true)
    expect(result.settings?.mode?.current).toBe('ask')
    expect(forked.acpSessionId).toBe('fork-2')
    expect(await forked.prompt('branch turn')).toBe('completed')
    expect(peer.calls()).toContain('session/fork:orig-1')
    expect(peer.calls()).toContain('session/prompt:fork-2')

    const wrongAgent = new Session('claude', cwd, peer.launch, () => {})
    try {
      const denied = await wrongAgent.forkFrom(source)
      expect(denied.forked).toBe(false)
    } finally {
      wrongAgent.close()
    }
  } finally {
    source.close()
    forked.close()
  }
})

test('auditReview runs read-only and auto-cancels unexpected permission and elicitation requests', async ({}, info) => {
  const peer = inlineAcpPeer(info.outputPath('audit-peer'), 'audit-agent', `
    let pendingId
    const modes = {
      currentModeId: 'auto',
      availableModes: [{ id: 'auto', name: 'Auto' }, { id: 'read-only', name: 'Read-only' }]
    }
    for await (const line of createInterface({ input: process.stdin })) {
      const msg = JSON.parse(line)
      if (msg.method) record(msg.method + (msg.params?.modeId ? ':' + msg.params.modeId : ''))
      if (msg.result && msg.id === 'perm-1') {
        record('perm-outcome:' + msg.result.outcome.outcome)
        send({ id: 'elicit-1', method: 'elicitation/create', params: {
          mode: 'form', sessionId: 'audit-s1', message: 'Confirm?',
          requestedSchema: { type: 'object', properties: { ok: { type: 'boolean' } } }
        } })
      } else if (msg.result && msg.id === 'elicit-1') {
        record('elicit-action:' + msg.result.action)
        send({ method: 'session/update', params: {
          sessionId: 'audit-s1',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'VERDICT: RISKY — deletes production data.' } }
        } })
        send({ id: pendingId, result: { stopReason: 'end_turn' } })
      } else if (msg.method === 'initialize') {
        send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } })
      } else if (msg.method === 'session/new') {
        send({ id: msg.id, result: { sessionId: 'audit-s1', modes } })
      } else if (msg.method === 'session/set_mode') {
        modes.currentModeId = msg.params.modeId
        send({ id: msg.id, result: {} })
      } else if (msg.method === 'session/prompt') {
        pendingId = msg.id
        send({ id: 'perm-1', method: 'session/request_permission', params: {
          sessionId: 'audit-s1',
          toolCall: { toolCallId: 'rogue', title: 'Write unexpected file' },
          options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }]
        } })
      }
    }
  `)
  const cwd = info.outputPath('audit-cwd')
  mkdirSync(cwd, { recursive: true })
  const verdict = await auditReview(peer.launch, 'codex', cwd, {
    toolCallId: 't1',
    title: 'rm -rf /data',
    kind: 'execute',
    rawInput: { cmd: 'rm -rf /data' }
  })
  expect(verdict.agent).toBe('codex')
  expect(verdict.verdict).toBe('risky')
  expect(verdict.summary).toContain('deletes production data')
  expect(peer.calls()).toContain('session/set_mode:read-only')
  expect(peer.calls()).toContain('perm-outcome:cancelled')
  expect(peer.calls()).toContain('elicit-action:cancel')
})

test('handoff arrows skip unavailable agents, respect fork boundaries and never submit', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow, ipcMain }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(780, 600)
      const handle = (name: string, action: Parameters<typeof ipcMain.handle>[1]) => {
        ipcMain.removeHandler(name)
        ipcMain.handle(name, action)
      }
      const installed = { source: 'installed' }
      handle('workspace', () => ({
        projects: [{ name: 'atlas', path: 'atlas' }], platform: process.platform, claudeTerminal: true, version: '0.1.0', scale: 100,
        launchers: { codex: installed, claude: { source: null, reason: 'missing-cli' }, antigravity: installed }
      }))
      const settings = () => ({ model: { current: 'm', options: [{ value: 'm', name: 'Model' }] } })
      handle('session:preload', settings)
      handle('session:configure', settings)
      handle('session:prompt', ({ sender }, req: Prompt) => {
        sender.send('session:update', req.id, { type: 'text', text: 'Ready to hand off' })
        return 'completed'
      })
      handle('handoff:prepare', (_e, req: HandoffPrepareRequest): HandoffCapsule => ({
        sourceThreadId: req.threadId, sourceTitle: req.sourceTitle, sourceAgents: req.sourceAgents,
        project: req.project, turnCount: 1, objective: 'Review changes', canNativeFork: true,
        git: { isRepo: true, branch: 'feature/' + 'long-name-'.repeat(16), changedFiles: [], diffStat: '', diffExcerpt: '' },
        decisions: [{ id: 'd1', summary: 'Keep existing schema' }], negativeSpace: [], touchedFiles: []
      }))
    })
    await page.reload()
    const message = page.getByRole('textbox', { name: 'Message' })
    await message.fill('Start with Codex')
    await message.press('Enter')
    await expect(page.getByRole('log')).toContainText('Ready to hand off')
    await page.keyboard.press('Control+Shift+H')
    const dialog = page.getByRole('dialog', { name: 'Hand off' })
    const target = dialog.getByRole('radiogroup', { name: 'Target agent' })
    const codex = target.getByRole('radio', { name: 'Codex' })
    const other = target.getByRole('radio', { name: 'Antigravity' })
    const terminal = target.getByRole('radio', { name: 'Claude Code terminal' })
    await expect(target.getByRole('radio', { name: /Claude Agent/ })).toBeDisabled()
    await expect(other).toBeChecked()
    await page.keyboard.press('Tab')
    await expect(other).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    await expect(codex).toBeChecked()
    await expect(codex).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(dialog.getByLabel('Next goal')).toBeFocused()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Tab')
    const modes = dialog.getByRole('radiogroup', { name: 'What it will see' })
    const summary = modes.getByRole('radio', { name: /Summary/ })
    const fork = modes.getByRole('radio', { name: /Full history/ })
    const changes = modes.getByRole('radio', { name: /Changes only/ })
    const isolation = dialog.getByLabel('Isolate in Git worktree')
    await expect(summary).toBeFocused()
    await expect(isolation).not.toBeChecked()
    await expect(dialog.getByLabel('Archive source thread')).not.toBeChecked()
    await page.keyboard.press('ArrowUp')
    await expect(changes).toBeChecked()
    await expect(dialog.getByLabel('Keep existing schema')).toHaveCount(0)
    await page.keyboard.press('ArrowLeft')
    await expect(fork).toBeChecked()
    await expect(fork).toBeFocused()
    await codex.press('ArrowRight')
    await expect(other).toBeFocused()
    await expect(fork).toHaveCount(0)
    await expect(summary).toBeChecked()
    await expect(dialog.getByLabel('Keep existing schema')).toBeChecked()
    await isolation.check()
    await other.press('ArrowDown')
    await expect(terminal).toBeChecked()
    await expect(isolation).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Copy brief & open terminal' })).toBeVisible()
    await page.keyboard.press('ArrowRight')
    await expect(codex).toBeChecked()
    await expect(isolation).not.toBeChecked()
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(page.getByRole('navigation', { name: 'Workspace' }).locator('button.thread')).toHaveCount(1)
  } finally {
    await app.close()
  }
})

test('multi-provider thread cold-read, review routing, audit, blackboard, peek lineage, handoff capsule, and /thread attach', async ({}, info) => {
  mkdirSync(SCREENSHOT_DIR, { recursive: true })
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))

    await app.evaluate(({ BrowserWindow, ipcMain }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(1320, 860)
      type PendingTurn = { sender: Electron.WebContents; id: string; agent: AgentId; resolve: (o: PromptOutcome) => void }
      const state = {
        prompts: [] as { id: string; agent: AgentId; text: string; mode?: string; readOnly?: boolean; attached?: string[] }[],
        answers: [] as { sessionId: string; requestId: string; answer: Answer }[],
        audits: [] as ReviewAuditRequest[],
        prepares: [] as HandoffPrepareRequest[],
        copied: [] as string[],
        pending: new Map<string, PendingTurn>(),
        parked: [] as string[]
      }
      Object.assign(globalThis, { handoffHarness: state })

      const handle = (name: string, action: Parameters<typeof ipcMain.handle>[1]) => {
        ipcMain.removeHandler(name)
        ipcMain.handle(name, action)
      }
      const installed = { source: 'installed' }
      handle('workspace', () => ({
        projects: [{ name: 'atlas', path: 'atlas' }], platform: process.platform, claudeTerminal: true, version: '0.1.0', scale: 100,
        launchers: { codex: installed, claude: installed, antigravity: installed }
      }))
      handle('session:preload', () => ({
        model: { current: 'default', options: [{ value: 'default', name: 'Default' }] },
        mode: { current: 'ask', options: [{ value: 'ask', name: 'Ask' }, { value: 'read-only', name: 'Read-only' }] }
      }))
      handle('session:configure', (_e, { agent }: Configuration) => ({
        model: { current: 'default', options: [{ value: 'default', name: agent === 'codex' ? 'GPT-5' : agent === 'claude' ? 'Sonnet' : 'Gemini Pro' }] },
        mode: { current: 'ask', options: [{ value: 'ask', name: 'Ask' }, { value: 'read-only', name: 'Read-only' }] }
      }))
      handle('session:park', (_e, id: string) => { state.parked.push(id); return true })
      handle('session:close', () => {})
      handle('session:notify', () => {})
      handle('session:dismiss-notification', () => {})
      handle('app:copy', (_e, text: string) => { state.copied.push(text) })

      handle('handoff:prepare', (_e, req: HandoffPrepareRequest): HandoffCapsule => {
        state.prepares.push(req)
        return {
          sourceThreadId: req.threadId,
          sourceTitle: req.sourceTitle,
          sourceAgents: req.sourceAgents,
          project: req.project,
          turnCount: 2,
          objective: 'Finish auth hardening and add regression coverage',
          git: {
            isRepo: true,
            branch: 'feat/auth-hardening',
            changedFiles: ['src/auth.ts', 'src/session.ts'],
            diffStat: ' src/auth.ts    | 14 +++++++---\n src/session.ts |  5 ++--',
            diffExcerpt: '-return true\n+return verifyToken(tok)'
          },
          decisions: [
            { id: 'd1', summary: 'Use constant-time token comparison' },
            { id: 'd2', summary: 'Fail closed when signature header is missing' }
          ],
          negativeSpace: [
            { id: 'n1', kind: 'rejected-review', summary: 'Rejected bypass flag for local testing' },
            { id: 'n2', kind: 'failed-tool', summary: 'Failed tool: vitest auth suite' }
          ],
          touchedFiles: ['src/auth.ts', 'src/session.ts'],
          canNativeFork: false
        }
      })

      handle('handoff:audit', (_e, req: ReviewAuditRequest) => {
        state.audits.push(req)
        return {
          agent: req.reviewerAgent,
          verdict: 'safe',
          summary: 'SAFE — scoped strictly to token validation with no destructive commands.'
        }
      })

      handle('session:answer', (_e, sessionId: string, requestId: string, answer: Answer) => {
        state.answers.push({ sessionId, requestId, answer })
        const p = state.pending.get(sessionId)
        if (p) {
          p.sender.send('session:update', sessionId, { type: 'dismiss', id: requestId })
          p.sender.send('session:update', sessionId, { type: 'text', text: 'Permission handled by Claude.' })
          state.pending.delete(sessionId)
          p.resolve('completed')
        }
      })

      handle('session:prompt', ({ sender }, req: Prompt) => {
        state.prompts.push({
          id: req.id,
          agent: req.agent,
          text: req.text,
          mode: req.context?.mode,
          readOnly: req.readOnly,
          attached: req.context?.attachedThreads?.map(a => a.title)
        })
        if (req.agent === 'codex' && req.text.includes('Implement auth')) {
          sender.send('session:update', req.id, {
            type: 'plan',
            plan: { type: 'items', planId: 'p1', entries: [{ content: 'Tighten verifyToken()', status: 'completed', priority: 'high' }] }
          })
          sender.send('session:update', req.id, {
            type: 'tool',
            tool: { toolCallId: 't-codex-1', title: 'Edit src/auth.ts', status: 'completed', locations: [{ path: 'src/auth.ts' }] }
          })
          sender.send('session:update', req.id, {
            type: 'tool',
            tool: { toolCallId: 't-codex-err', title: 'Run legacy suite', status: 'failed', locations: [{ path: 'src/legacy.ts' }] }
          })
          sender.send('session:update', req.id, { type: 'text', text: 'Codex updated verifyToken in src/auth.ts.' })
          sender.send('session:update', req.id, { type: 'usage', usage: { used: 1200, size: 10000, cost: { amount: 0.04, currency: 'USD' } } })
          return 'completed'
        }
        if (req.agent === 'claude' && req.text.includes('Review independently')) {
          sender.send('session:update', req.id, { type: 'text', text: 'Claude cold-read: signature check looks clean.' })
          sender.send('session:update', req.id, {
            type: 'review',
            id: 'claude-rev-1',
            review: {
              kind: 'permission',
              tool: {
                toolCallId: 'c-tool-1',
                title: 'Run token unit test',
                kind: 'execute',
                locations: [{ path: 'src/auth.ts' }],
                rawInput: { command: 'pnpm test auth' }
              },
              options: [
                { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
                { optionId: 'deny', name: 'Deny', kind: 'reject_once' }
              ],
              missingEdit: false
            }
          })
          return new Promise<PromptOutcome>(resolve => {
            state.pending.set(req.id, { sender, id: req.id, agent: req.agent, resolve })
          })
        }
        sender.send('session:update', req.id, { type: 'text', text: `${req.agent} handled: ${req.text}` })
        return 'completed'
      })
    })

    const getHarness = () => app.evaluate(() => (globalThis as unknown as {
      handoffHarness: {
        prompts: { id: string; agent: AgentId; text: string; mode?: string; readOnly?: boolean; attached?: string[] }[]
        answers: { sessionId: string; requestId: string; answer: Answer }[]
        audits: ReviewAuditRequest[]
        prepares: HandoffPrepareRequest[]
        copied: string[]
        parked: string[]
      }
    }).handoffHarness)

    await page.reload()
    const message = page.getByRole('textbox', { name: 'Message' })
    const log = page.getByRole('log', { name: 'Conversation' })

    // 1. Start with Codex.
    await message.fill('Implement auth token verification')
    await message.press('Enter')
    await expect(log).toContainText('Codex updated verifyToken in src/auth.ts.')

    // 2. Switch mid-thread to Claude Agent via Composer pill.
    await page.getByRole('group', { name: 'Choose an agent' }).getByRole('button', { name: 'Claude Agent', exact: true }).click()
    const tag = page.getByRole('button', { name: /will see:/ })
    await expect(tag).toHaveText('Claude Agent will see: Summary')
    await tag.click()
    const modes = page.getByRole('group', { name: 'What Claude Agent will see' })
    await expect(modes.getByRole('button', { name: 'Summary' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(modes).toBeHidden()
    await expect(tag).toBeFocused()

    // 3. Pick Changes only with the keyboard and send the turn.
    await tag.press('Enter')
    await page.keyboard.press('ArrowDown')
    await expect(modes.getByRole('button', { name: 'Changes only' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(modes).toBeHidden()
    await expect(tag).toHaveText('Claude Agent will see: Changes only')
    await expect(message).toBeFocused()
    await message.fill('Review independently')
    await message.press('Enter')

    // Verify divider, Claude attribution, Changes only pill, and Let it make changes.
    await expect(log).toContainText('Claude Agent joined · Changes only')
    await expect(log).toContainText('Claude cold-read: signature check looks clean.')
    await expect(log.locator('.pill', { hasText: 'Changes only' })).toBeVisible()
    // The choice was used, so it goes away while the agent is still working.
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible()
    await expect(tag).toHaveCount(0)

    // 4. Verify ReviewCard shows requesting agent, Audit button AFTER permission options, and verdict strip.
    const reviewCard = page.getByRole('region', { name: 'Permission requested' })
    await expect(reviewCard).toContainText('Claude Agent')
    await reviewCard.getByRole('button', { name: 'Second opinion' }).click()
    const footerButtons = reviewCard.locator('footer button')
    const buttonLabels = await footerButtons.allInnerTexts()
    expect(buttonLabels[0]).toBe('Deny')
    expect(buttonLabels.some(label => label.includes('Audit with Codex'))).toBe(true)
    expect(buttonLabels.findIndex(label => label.includes('Audit with Codex'))).toBeGreaterThan(
      buttonLabels.findIndex(label => label === 'Allow')
    )

    // Click Pre-Flight Audit with Codex.
    await reviewCard.getByRole('button', { name: 'Audit with Codex' }).click()
    await expect(reviewCard.locator('.audit-strip.safe')).toContainText('Safe')
    await expect(reviewCard.locator('.audit-strip.safe')).toContainText('token validation')

    // Capture multi-provider Changes only / ReviewCard screenshots.
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'handoff-multi-coldread-1320x860.png') })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(780, 600))
    await page.waitForTimeout(150)
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'handoff-multi-coldread-780x600.png') })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1320, 860))
    await page.waitForTimeout(150)

    // Answer the permission request and verify it routes to Claude's sessionId (NOT Codex's).
    await reviewCard.getByRole('button', { name: 'Allow', exact: true }).click()
    await expect(reviewCard).toHaveCount(0)
    await expect(log).toContainText('Permission handled by Claude.')

    const h1 = await getHarness()
    const codexPrompt = h1.prompts.find(p => p.agent === 'codex')!
    const claudePrompt = h1.prompts.find(p => p.agent === 'claude')!
    expect(claudePrompt.id).not.toBe(codexPrompt.id)
    expect(claudePrompt.mode).toBe('cold-read')
    expect(claudePrompt.readOnly).toBe(true)
    expect(h1.answers).toEqual([{ sessionId: claudePrompt.id, requestId: 'claude-rev-1', answer: { optionId: 'allow' } }])
    expect(h1.audits[0].reviewerAgent).toBe('codex')
    expect(h1.audits[0].sessionId).toBe(claudePrompt.id)

    // Let it make changes is visible when idle.
    await expect(log.getByRole('button', { name: 'Let it make changes' })).toBeVisible()
    await expect(tag).toHaveCount(0)

    // 5. Verify multi-agent sidebar badge (.co-agent) and Blackboard popover.
    const rail = page.getByRole('navigation', { name: 'Workspace' })
    await expect(rail.locator('button.thread .co-agent')).toHaveCount(1)
    await page.getByRole('button', { name: 'Session menu' }).click()
    await page.getByRole('button', { name: 'Thread overview' }).click()
    const blackboard = page.getByRole('dialog', { name: 'Thread overview' })
    await expect(blackboard).toBeVisible()
    await expect(blackboard).toContainText('Codex')
    await expect(blackboard).toContainText('Claude Agent')
    await expect(blackboard).toContainText('src/auth.ts')
    await expect(blackboard).toContainText('Tighten verifyToken()')
    await expect(blackboard).toContainText('Run legacy suite')

    // Capture Blackboard screenshot at 1320x860 and 780x600.
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'handoff-blackboard-1320x860.png') })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(780, 600))
    await page.waitForTimeout(150)
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'handoff-blackboard-780x600.png') })
    await expect(blackboard.getByRole('button', { name: 'Close overview' })).toBeFocused()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    const path = blackboard.getByRole('button', { name: 'Copy path: src/auth.ts' })
    await expect(path).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(blackboard.getByText('Copied', { exact: true })).toBeVisible()
    expect((await getHarness()).copied).toEqual(['src/auth.ts'])
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('app:copy')
      ipcMain.handle('app:copy', () => { throw new Error('Clipboard unavailable') })
    })
    await page.keyboard.press('Space')
    await expect(blackboard.getByText('Copy failed')).toBeVisible()
    await expect(path).toBeFocused()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1320, 860))
    await page.waitForTimeout(150)
    await page.keyboard.press('Escape')
    await expect(blackboard).toBeHidden()

    // 6. Cross-thread Handoff via Ctrl+Shift+H.
    await page.keyboard.press('Control+Shift+H')
    const dialog = page.getByRole('dialog', { name: 'Hand off' })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('feat/auth-hardening')
    await expect(dialog).toContainText('2 changed files')
    await expect(dialog).toContainText('Use constant-time token comparison')
    await expect(dialog).toContainText('Rejected bypass flag for local testing')

    // Capture Handoff Capsule dialog screenshots at 1320x860 and 780x600.
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'handoff-dialog-1320x860.png') })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(780, 600))
    await page.waitForTimeout(150)
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'handoff-dialog-780x600.png') })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1320, 860))
    await page.waitForTimeout(150)

    // Pick Antigravity, check Archive source thread, and hand off & start.
    await dialog.getByRole('radiogroup', { name: 'Target agent' }).getByRole('radio', { name: /Antigravity/ }).click()
    await expect(dialog.locator('summary')).toContainText('Summary · 2 changed files · 2 problems')
    await expect(dialog.getByLabel('Archive source thread')).toBeHidden()
    await dialog.getByText('Options', { exact: true }).click()
    await dialog.getByLabel('Archive source thread').check()
    await expect(dialog.locator('summary')).toContainText('Archives this thread')
    await dialog.getByRole('button', { name: 'Hand off & start' }).click()

    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('status')).toContainText('Thread archived')
    await expect(log).toContainText('Handed off from “Implement auth token verification”')
    await expect(log).toContainText('antigravity handled: Finish auth hardening and add regression coverage')

    // Peek preview shows "From Codex · ..." lineage.
    await page.keyboard.down('Control')
    await page.keyboard.down('Space')
    await expect(rail).toContainText('From Codex')
    await expect(rail.getByRole('status')).toContainText('Handed off from “Implement auth token verification”')
    await page.keyboard.up('Space')
    await page.keyboard.up('Control')

    // Undo archive so the parent thread is available to attach via /thread.
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(rail.locator('button.thread')).toHaveCount(2)

    // Attach parent thread via /thread slash command.
    await message.click()
    await message.fill('/')
    await page.getByRole('group', { name: 'Slash commands' }).getByRole('button', { name: /\/thread/ }).click()
    await page.getByRole('group', { name: 'Attach thread' }).getByRole('button', { name: /Implement auth token verification/ }).click()
    await expect(page.getByLabel('Attached threads')).toContainText('Implement auth token verification')

    await message.fill('Check attached thread')
    await message.press('Enter')
    await expect(log).toContainText('antigravity handled: Check attached thread')
    const h2 = await getHarness()
    const attachPrompt = h2.prompts.find(p => p.text === 'Check attached thread')
    expect(attachPrompt?.attached).toEqual(['Implement auth token verification'])
    expect(h2.parked.length).toBeGreaterThanOrEqual(2)

    expect(errors).toEqual([])
  } finally {
    await app.close()
  }
})

test('quota-reached 1-click relay and closed-session recovery switch seamlessly inside the thread', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))

    await app.evaluate(({ ipcMain }) => {
      const state = {
        prompts: [] as { agent: AgentId; text: string }[],
        sender: undefined as Electron.WebContents | undefined
      }
      Object.assign(globalThis, { recoveryHarness: state })
      const handle = (name: string, action: Parameters<typeof ipcMain.handle>[1]) => {
        ipcMain.removeHandler(name)
        ipcMain.handle(name, action)
      }
      const installed = { source: 'installed' }
      handle('workspace', () => ({
        projects: [{ name: 'atlas', path: 'atlas' }], platform: process.platform, claudeTerminal: false, version: '0.1.0', scale: 100,
        launchers: { codex: installed, claude: installed, antigravity: installed }
      }))
      handle('agent:limits', (_e, agent: AgentId): Limits => {
        const resetsAt = Date.now() + 2 * 3_600_000
        if (agent === 'codex') {
          return { state: 'ready', pools: [{ models: [], windows: [{ label: '5-hour', left: 0, resetsAt }] }] }
        }
        return { state: 'ready', pools: [{ name: 'Gemini', models: ['Gemini'], windows: [{ label: '5-hour', left: 95, resetsAt }] }] }
      })
      handle('session:preload', () => ({ model: { current: 'm', options: [{ value: 'm', name: 'Model' }] } }))
      handle('session:configure', () => ({ model: { current: 'm', options: [{ value: 'm', name: 'Model' }] } }))
      handle('session:close', () => {})
      handle('session:notify', () => {})
      handle('session:dismiss-notification', () => {})
      handle('handoff:prepare', (_e, req: HandoffPrepareRequest): HandoffCapsule => ({
        sourceThreadId: req.threadId,
        sourceTitle: req.sourceTitle,
        sourceAgents: req.sourceAgents,
        project: req.project,
        turnCount: 1,
        objective: 'Keep working after limit',
        git: { isRepo: false, changedFiles: [], diffStat: '', diffExcerpt: '' },
        decisions: [],
        negativeSpace: [],
        touchedFiles: [],
        canNativeFork: false
      }))
      handle('session:prompt', ({ sender }, req: Prompt) => {
        state.sender = sender
        state.prompts.push({ agent: req.agent, text: req.text })
        sender.send('session:update', req.id, { type: 'text', text: `${req.agent}: ${req.text}` })
        return 'completed'
      })
    })

    await page.reload()
    const message = page.getByRole('textbox', { name: 'Message' })
    const log = page.getByRole('log', { name: 'Conversation' })

    // Trigger reading limits so Codex quota-reached (0%) + Antigravity (95%) are known.
    await page.getByRole('button', { name: 'Usage' }).click()
    await page.keyboard.press('Escape')

    await message.fill('Start with Codex')
    await message.press('Enter')
    await expect(log).toContainText('codex: Start with Codex')

    // 1-click relay button appears inside the active thread's limit banner.
    const relayBtn = page.getByRole('button', { name: 'Continue with Antigravity' })
    await expect(relayBtn).toBeVisible()
    await relayBtn.click()
    await message.fill('Continue on Antigravity')
    await message.press('Enter')
    await expect(log).toContainText('antigravity: Continue on Antigravity')

    // Emit closed update for active Antigravity session and verify recovery buttons appear.
    await app.evaluate(() => {
      const h = (globalThis as unknown as { recoveryHarness: { sender?: Electron.WebContents } }).recoveryHarness
      // Close whichever session is currently open via sending closed on all active sessions isn't needed;
      // grab the active session id from DOM? No, let's emit from prompt handler tracking below.
      void h
    })

    // Trigger a fresh turn that emits closed cleanly right after completion.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('session:prompt')
      ipcMain.handle('session:prompt', ({ sender }, req: Prompt) => {
        sender.send('session:update', req.id, { type: 'text', text: `${req.agent}: ${req.text}` })
        if (req.text === 'Trigger close') {
          setTimeout(() => sender.send('session:update', req.id, { type: 'closed' }), 20)
        }
        return 'completed'
      })
    })
    await message.fill('Trigger close')
    await message.press('Enter')
    await expect(page.locator('.closed')).toContainText('Session ended')
    await page.locator('.closed').getByRole('button', { name: 'Continue with Claude Agent' }).click()
    await expect(page.locator('.closed')).toHaveCount(0)
    await message.fill('Recovered on Claude')
    await message.press('Enter')
    await expect(log).toContainText('claude: Recovered on Claude')

    expect(errors).toEqual([])
  } finally {
    await app.close()
  }
})

test('Claude terminal bridge copies brief to terminal and never leaks terminal text back to ACP', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))

    await app.evaluate(({ ipcMain }) => {
      const state = {
        copied: [] as string[],
        prepares: [] as HandoffPrepareRequest[],
        prompts: [] as Prompt[]
      }
      Object.assign(globalThis, { termBridge: state })
      const handle = (name: string, action: Parameters<typeof ipcMain.handle>[1]) => {
        ipcMain.removeHandler(name)
        ipcMain.handle(name, action)
      }
      const installed = { source: 'installed' }
      handle('workspace', () => ({
        projects: [{ name: 'atlas', path: 'atlas' }], platform: process.platform, claudeTerminal: true, version: '0.1.0', scale: 100,
        launchers: { codex: installed, claude: installed, antigravity: installed }
      }))
      handle('session:preload', () => ({ model: { current: 'm', options: [{ value: 'm', name: 'Model' }] } }))
      handle('session:configure', () => ({ model: { current: 'm', options: [{ value: 'm', name: 'Model' }] } }))
      handle('session:close', () => {})
      handle('session:notify', () => {})
      handle('session:dismiss-notification', () => {})
      handle('app:copy', (_e, text: string) => { state.copied.push(text) })
      handle('terminal:open', ({ sender }, req: { id: string }) => {
        setTimeout(() => {
          sender.send('terminal:data:' + req.id, 'TOP_SECRET_TERMINAL_OUTPUT\r\n')
        }, 30)
      })
      handle('terminal:write', () => {})
      handle('terminal:resize', () => {})
      handle('handoff:prepare', (_e, req: HandoffPrepareRequest): HandoffCapsule => {
        state.prepares.push(req)
        return {
          sourceThreadId: req.threadId,
          sourceTitle: req.sourceTitle,
          sourceAgents: req.sourceAgents,
          project: req.project,
          turnCount: 0,
          objective: 'Continue from git state',
          git: {
            isRepo: true,
            branch: 'main',
            changedFiles: ['src/index.ts'],
            diffStat: 'src/index.ts | 1 +',
            diffExcerpt: '+export const ok = true'
          },
          decisions: [],
          negativeSpace: [],
          touchedFiles: ['src/index.ts'],
          canNativeFork: false
        }
      })
      handle('session:prompt', ({ sender }, req: Prompt) => {
        state.prompts.push(req)
        sender.send('session:update', req.id, { type: 'text', text: 'Done: ' + req.text })
        return 'completed'
      })
    })

    const getState = () => app.evaluate(() => (globalThis as unknown as {
      termBridge: { copied: string[]; prepares: HandoffPrepareRequest[]; prompts: Prompt[] }
    }).termBridge)

    await page.reload()
    const message = page.getByRole('textbox', { name: 'Message' })

    // 1. ACP thread -> Claude Code terminal.
    await message.fill('Prepare terminal brief')
    await message.press('Enter')
    await expect(page.getByRole('log')).toContainText('Done: Prepare terminal brief')

    await page.getByRole('button', { name: 'Session menu' }).click()
    await page.getByRole('button', { name: 'Hand off session' }).click()
    const dialog = page.getByRole('dialog', { name: 'Hand off' })
    await dialog.getByRole('radiogroup', { name: 'Target agent' }).getByRole('radio', { name: /Claude Code terminal/ }).click()
    await dialog.getByRole('button', { name: 'Copy brief & open terminal' }).click()

    await expect(page.locator('.terminal-banner')).toContainText('Handoff brief copied — paste into Claude Code')
    await expect(page.getByRole('region', { name: 'Claude Code terminal' }).locator('.xterm-rows')).toContainText('TOP_SECRET_TERMINAL_OUTPUT')
    const afterToTerminal = await getState()
    expect(afterToTerminal.copied.length).toBe(1)
    expect(afterToTerminal.copied[0]).toContain('Continue from git state')
    expect(afterToTerminal.copied[0]).toContain('src/index.ts')

    // 2. Claude Code terminal -> ACP thread: zero leaked terminal text.
    await page.getByRole('button', { name: 'Session menu' }).click()
    await page.getByRole('button', { name: 'Hand off session' }).click()
    await expect(dialog).toBeVisible()
    await dialog.getByRole('radiogroup', { name: 'Target agent' }).getByRole('radio', { name: /Codex/ }).click()
    await dialog.getByRole('button', { name: 'Hand off & start' }).click()

    await expect(page.getByRole('log')).toContainText('Done: Continue from git state')
    const afterFromTerminal = await getState()
    expect(afterFromTerminal.prepares[1].sourceSessionIds).toEqual([])
    expect(afterFromTerminal.prepares[1].fallbackMessages).toEqual([])
    const serialized = JSON.stringify(afterFromTerminal.prompts.at(-1))
    expect(serialized).toContain('src/index.ts')
    expect(serialized).not.toContain('TOP_SECRET_TERMINAL_OUTPUT')

    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('app:copy')
      ipcMain.handle('app:copy', () => { throw new Error('Clipboard unavailable') })
    })
    await page.getByRole('button', { name: 'Session menu' }).click()
    await page.getByRole('button', { name: 'Hand off session' }).click()
    await dialog.getByRole('radio', { name: 'Claude Code terminal' }).click()
    await dialog.getByText('Options', { exact: true }).click()
    await dialog.getByLabel('Archive source thread').check()
    await dialog.getByRole('button', { name: 'Copy brief & open terminal' }).click()
    await expect(page.getByText(/Couldn’t copy handoff brief/)).toBeVisible()
    await expect(page.getByRole('log')).toContainText('Done: Continue from git state')
    await expect(page.getByText('Thread archived')).toBeHidden()
    await expect(page.locator('.terminal-banner')).toBeHidden()

    expect(errors).toEqual([])
  } finally {
    await app.close()
  }
})

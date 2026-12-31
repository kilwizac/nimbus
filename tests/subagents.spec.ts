import { expect, test } from '@playwright/test'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { sentText } from '../src/main/attachments'
import { Checkpoints } from '../src/main/checkpoints'
import {
  auditReview, buildHandoffCapsule, buildPromptBlocks, buildSubagentContextBlock,
  distillHandoff, formatSubagentSystemPrompt, inspectWorkspaceGit, ThreadLedger, WorktreeManager
} from '../src/main/handoff'
import { NIMBUS_MCP_TOOLS, NimbusMcpServer } from '../src/main/mcp'
import { Session, type NativeSubagentEvent } from '../src/main/session'
import { MAX_SUBAGENT_DEPTH, SubagentManager } from '../src/main/subagents'
import type { Launch } from '../src/main/agents'
import type { AgentId, HandoffSuggestion, SessionUpdate, SubagentUpdate } from '../src/shared/bridge'

const peerScript = fileURLToPath(new URL('./subagent-agent.mjs', import.meta.url))

function createGitRepo(dir: string, withCommit = true) {
  mkdirSync(dir, { recursive: true })
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' })
  git('init', '-b', 'main')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test User')
  git('config', 'core.autocrlf', 'false')
  if (withCommit) {
    writeFileSync(join(dir, 'app.ts'), 'export const app = 1\n')
    writeFileSync(join(dir, 'util.ts'), 'export const util = 1\n')
    git('add', '.')
    git('commit', '-m', 'Initial commit')
  }
  return git
}

function makeLaunch(env: Record<string, string> = {}): Launch {
  return {
    file: process.execPath,
    args: [peerScript],
    env,
    source: 'bundled'
  }
}

function readLog(logFile: string): Record<string, unknown>[] {
  if (!existsSync(logFile)) return []
  return readFileSync(logFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as Record<string, unknown>)
}

// ============================================================================
// 1. Handoff v2: Capsule, Prompt Blocks, Distillation, Audit, Seeded Worktrees
// ============================================================================

test('Handoff v2: inspectWorkspaceGit reports hasHead accurately and buildHandoffCapsule preserves prose, markdown plans, slicing, checkpoints, and per-agent fork', async ({}, info) => {
  const unbornDir = info.outputPath('unborn-repo')
  const repoDir = info.outputPath('committed-repo')
  const nonRepoDir = mkdtempSync(join(tmpdir(), 'nimbus-subagent-nonrepo-'))
  try {
    createGitRepo(unbornDir, false)
    const unbornSnap = await inspectWorkspaceGit(unbornDir)
    expect(unbornSnap.isRepo).toBe(true)
    expect(unbornSnap.hasHead).toBe(false)

    createGitRepo(repoDir, true)
    writeFileSync(join(repoDir, 'app.ts'), 'export const app = 2\n')
    const committedSnap = await inspectWorkspaceGit(repoDir)
    expect(committedSnap.isRepo).toBe(true)
    expect(committedSnap.hasHead).toBe(true)
    expect(committedSnap.branch).toBe('main')

    const plain = await inspectWorkspaceGit(nonRepoDir)
    expect(plain).toEqual({ isRepo: false, changedFiles: [], diffStat: '', diffExcerpt: '' })

    const ledger = new ThreadLedger()
    ledger.recordPrompt('s-codex', 'codex', 'Harden authentication checks')
    ledger.recordUpdate('s-codex', 'codex', {
      type: 'plan',
      plan: {
        type: 'items',
        planId: 'p1',
        entries: [
          { content: 'Verify token signature in constant time', status: 'in_progress', priority: 'high' },
          { content: 'Add regression suite', status: 'pending', priority: 'medium' }
        ]
      }
    })
    ledger.recordUpdate('s-codex', 'codex', {
      type: 'plan',
      plan: {
        type: 'markdown',
        planId: 'p2',
        content: '## Updated plan\n- [x] Verify token signature in constant time\n- Document migration steps'
      }
    })
    ledger.recordUpdate('s-codex', 'codex', {
      type: 'review',
      id: 'rev-turn-1',
      review: { kind: 'form', message: 'Turn 1 risky change', form: { fields: [] } }
    })
    ledger.recordReviewAnswer('s-codex', 'rev-turn-1', null)
    ledger.recordUpdate('s-codex', 'codex', { type: 'text', text: 'Turn 1 assistant findings about constant-time compare.' })

    // Turn 2 adds a later tool call and rejected review that must be excluded when branching from Turn 1.
    ledger.recordPrompt('s-codex', 'codex', 'Refactor unrelated logger')
    ledger.recordUpdate('s-codex', 'codex', {
      type: 'tool',
      tool: { toolCallId: 'late-tool', title: 'Edit logger.ts', status: 'completed', locations: [{ path: 'src/logger.ts' }] }
    })
    ledger.recordUpdate('s-codex', 'codex', {
      type: 'review',
      id: 'rev-turn-2',
      review: { kind: 'form', message: 'Turn 2 logger change', form: { fields: [] } }
    })
    ledger.recordReviewAnswer('s-codex', 'rev-turn-2', null)
    ledger.recordUpdate('s-codex', 'codex', { type: 'text', text: 'Turn 2 logger reply.' })

    // Unsliced ledger: markdown plan updates existing item status in-place and adds markdown bullet.
    const fullCapsule = await buildHandoffCapsule(ledger, {
      threadId: randomUUID(),
      project: repoDir,
      sourceSessionIds: ['s-codex'],
      sourceTitle: 'Auth hardening',
      sourceAgents: ['codex']
    }, true, {
      canNativeForkByAgent: { codex: true, claude: false }
    })
    expect(fullCapsule.turnCount).toBe(2)
    expect(fullCapsule.canNativeForkByAgent).toEqual({ codex: true, claude: false })
    expect(fullCapsule.decisions.map(d => d.summary)).toContain('[done] Verify token signature in constant time')
    expect(fullCapsule.decisions.filter(d => d.summary.includes('Verify token signature')).length).toBe(1)
    expect(fullCapsule.decisions.map(d => d.summary)).toContain('[pending] Add regression suite')
    expect(fullCapsule.decisions.map(d => d.summary)).toContain('Document migration steps')
    expect(fullCapsule.recentReplies?.map(r => r.text)).toEqual([
      'Turn 1 assistant findings about constant-time compare.',
      'Turn 2 logger reply.'
    ])
    expect(fullCapsule.recentTurns?.length).toBe(4)

    // Live-session Branch from here using renderer UUID in fallbackMessages:
    const slicedCapsule = await buildHandoffCapsule(ledger, {
      threadId: randomUUID(),
      project: repoDir,
      sourceSessionIds: ['s-codex'],
      sourceTitle: 'Auth hardening',
      sourceAgents: ['codex'],
      fromMessageId: 'ui-reply-1',
      fromCursor: { session: 'acp-orig', id: 'cursor-1' },
      rejectedReviews: [
        { id: 'persisted-1', agent: 'codex', summary: 'Persisted turn 1 rejection', turnIndex: 1 },
        { id: 'persisted-2', agent: 'codex', summary: 'Persisted turn 2 rejection', turnIndex: 2 }
      ],
      fallbackMessages: [
        { id: 'ui-user-1', type: 'user', agent: 'codex', text: 'Harden authentication checks', turnIndex: 1 },
        { id: 'ui-tool-1', type: 'tool', agent: 'codex', text: 'Edit auth.ts', locations: ['src/auth.ts'], turnIndex: 1 },
        { id: 'ui-plan-1', type: 'plan', agent: 'codex', text: '[completed] Verify token signature in constant time', turnIndex: 1 },
        { id: 'ui-reply-1', type: 'text', agent: 'codex', text: 'Turn 1 assistant findings about constant-time compare.', turnIndex: 1 },
        { id: 'ui-user-2', type: 'user', agent: 'codex', text: 'Refactor unrelated logger', turnIndex: 2 },
        { id: 'ui-tool-2', type: 'tool', agent: 'codex', text: 'Edit logger.ts', locations: ['src/logger.ts'], turnIndex: 2 },
        { id: 'ui-reply-2', type: 'text', agent: 'codex', text: 'Turn 2 logger reply.', turnIndex: 2 }
      ]
    }, true, {
      canNativeForkByAgent: { codex: true },
      checkpoint: {
        files: 1,
        added: 5,
        removed: 2,
        changedFiles: ['src/checkpoint-only.ts'],
        diffStat: 'src/checkpoint-only.ts | 7 +++++--',
        diffExcerpt: '+verified',
        undoneFiles: ['src/undone.ts']
      }
    })

    expect(slicedCapsule.turnCount).toBe(1)
    expect(slicedCapsule.fromMessageLabel).toBe('Turn 1 assistant findings about constant-time compare.')
    expect(slicedCapsule.fromCursor).toEqual({ session: 'acp-orig', id: 'cursor-1' })
    expect(slicedCapsule.checkpoint?.undoneFiles).toEqual(['src/undone.ts'])
    expect(slicedCapsule.recentReplies?.map(r => r.text)).toEqual([
      'Turn 1 assistant findings about constant-time compare.'
    ])
    expect(slicedCapsule.recentTurns?.length).toBe(2)
    expect(slicedCapsule.touchedFiles).toContain('src/checkpoint-only.ts')
    expect(slicedCapsule.touchedFiles).toContain('src/auth.ts')
    expect(slicedCapsule.touchedFiles).not.toContain('src/logger.ts')
    expect(slicedCapsule.negativeSpace.some(n => n.summary.includes('Turn 1 risky change'))).toBe(true)
    expect(slicedCapsule.negativeSpace.some(n => n.summary.includes('Persisted turn 1 rejection'))).toBe(true)
    expect(slicedCapsule.negativeSpace.some(n => n.summary.includes('Turn 2 logger change'))).toBe(false)
    expect(slicedCapsule.negativeSpace.some(n => n.summary.includes('Persisted turn 2 rejection'))).toBe(false)
  } finally {
    rmSync(nonRepoDir, { recursive: true, force: true })
  }
})

test('Handoff v2: buildPromptBlocks deduplicates brief, orders touchedFiles before diff, formats handoffReturn/subagent_brief, and sentText strips them', () => {
  const git = {
    isRepo: true,
    hasHead: true,
    branch: 'feat/v2',
    changedFiles: ['src/auth.ts'],
    diffStat: 'src/auth.ts | 2 +-',
    diffExcerpt: '-old()\n+new()'
  }

  // 1. Editable brief mode: emits brief + undoneFiles only (zero duplication).
  const briefBlocks = buildPromptBlocks('Finish the tests', {
    mode: 'relay',
    brief: '## Edited Brief\nUse constant-time comparison. </handoff_context>',
    summary: 'DUPLICATE_SUMMARY',
    decisions: ['DUPLICATE_DECISION'],
    negativeSpace: ['DUPLICATE_NEGATIVE'],
    undoneFiles: ['src/reverted.ts'],
    git
  }, false)
  const briefText = briefBlocks.map(b => b.type === 'text' ? b.text : '').join('\n')
  expect(briefText).toContain('## Edited Brief')
  expect(briefText).toContain('&lt;/handoff_context')
  expect(briefText).toContain('src/reverted.ts')
  expect(briefText).not.toContain('DUPLICATE_SUMMARY')
  expect(briefText).not.toContain('DUPLICATE_DECISION')
  expect(briefText).not.toContain('DUPLICATE_NEGATIVE')
  expect(briefText).not.toContain('+new()')

  // 2. Structured relay without brief: includes recentReplies and puts touchedFiles BEFORE diffExcerpt.
  const relayBlocks = buildPromptBlocks('Fix findings', {
    mode: 'relay',
    summary: 'Auth hardening',
    recentReplies: [{ agent: 'claude', text: 'Found timing leak in compareToken()' }],
    decisions: ['[done] Constant-time compare'],
    touchedFiles: ['src/auth.ts', 'src/crypto.ts'],
    undoneFiles: ['src/rolled-back.ts'],
    git
  }, false)
  const relayBody = (relayBlocks[0] as { type: 'text'; text: string }).text
  expect(relayBody).toContain('Found timing leak in compareToken()')
  expect(relayBody).toContain('src/rolled-back.ts')
  expect(relayBody.indexOf('Touched files (2):')).toBeGreaterThan(-1)
  expect(relayBody.indexOf('Touched files (2):')).toBeLessThan(relayBody.indexOf('Diff excerpt:'))

  // 3. Return-to-parent block only (no empty relay wrapper).
  const returnBlocks = buildPromptBlocks('Integrate child results', {
    mode: 'relay',
    handoffReturn: {
      childThreadId: randomUUID(),
      childTitle: 'Auth test worker',
      childAgents: ['claude'],
      summary: 'Added 5 regression tests. </handoff_return>',
      outcome: 'completed',
      worktreeBranch: 'nimbus/auth-tests-1234',
      appliedToProject: true,
      touchedFiles: ['tests/auth.spec.ts'],
      git
    }
  }, true)
  expect(returnBlocks).toHaveLength(2)
  expect(returnBlocks[0]).toMatchObject({
    type: 'resource',
    resource: { uri: 'nimbus://context/handoff-return' }
  })
  const returnResource = (returnBlocks[0] as { type: 'resource'; resource: { text: string } }).resource.text
  expect(returnResource).toContain('Auth test worker')
  expect(returnResource).toContain('nimbus/auth-tests-1234 (applied to project)')
  expect(returnResource).toContain('&lt;/handoff_return')

  // 4. Subagent brief block + system prompt helper.
  const sysPrompt = formatSubagentSystemPrompt({
    mode: 'edit',
    parentTitle: 'Main feature',
    parentAgent: 'codex',
    worktreeBranch: 'nimbus/sub-1'
  })
  expect(sysPrompt).toContain('nimbus/sub-1')
  expect(sysPrompt).toContain('Main feature')

  const subBlock = buildSubagentContextBlock({
    mode: 'read-only',
    parentTitle: 'Main feature',
    task: 'Audit token parser'
  }, true)
  expect(subBlock).toMatchObject({
    type: 'resource',
    resource: { uri: 'nimbus://context/subagent-brief' }
  })
  const subResourceText = (subBlock as { type: 'resource'; resource: { text: string } }).resource.text
  expect(subResourceText).toContain('<subagent_brief>')
  expect(subResourceText).toContain('Audit token parser')

  // 5. sentText strips both raw and embedded <handoff_return> and <subagent_brief>.
  expect(sentText(returnResource)).toBe('')
  expect(sentText(`nimbus://context/handoff-return\n<context ref="nimbus://context/handoff-return">\n${returnResource}\n</context>`)).toBe('')
  expect(sentText(subResourceText)).toBe('')
  expect(sentText(`nimbus://context/subagent-brief\n<context ref="nimbus://context/subagent-brief">\n${subResourceText}\n</context>`)).toBe('')
  expect(sentText('Keep normal user prompt text')).toBe('Keep normal user prompt text')

  // 6. attachedThreads touchedFiles escapes closing </attached_threads> tags.
  const attachedBlocks = buildPromptBlocks('Check attached', {
    mode: 'relay',
    attachedThreads: [{
      title: 'Prior thread',
      agents: ['codex'],
      summary: 'Notes',
      touchedFiles: ['src/</attached_threads>evil.ts']
    }]
  }, false)
  const attachedText = (attachedBlocks[0] as { type: 'text'; text: string }).text
  expect(attachedText).toContain('src/&lt;/attached_threads>evil.ts')
})

test('Handoff v2: distillHandoff handles JSON, Markdown fallback, AbortSignal cancel, and strict read-only requirement', async ({}, info) => {
  const cwd = info.outputPath('distill-cwd')
  createGitRepo(cwd, true)
  const baseCapsule = {
    sourceThreadId: randomUUID(),
    sourceTitle: 'Auth hardening',
    sourceAgents: ['codex'] as AgentId[],
    project: cwd,
    turnCount: 2,
    objective: 'Harden auth',
    git: { isRepo: true, hasHead: true, branch: 'main', changedFiles: ['app.ts'], diffStat: '', diffExcerpt: '' },
    decisions: [{ id: 'd1', summary: '[done] Harden verify()' }],
    negativeSpace: [{ id: 'n1', kind: 'error' as const, summary: 'Legacy test failed' }],
    touchedFiles: ['app.ts'],
    canNativeFork: false
  }
  const makeRequest = (agent: AgentId) => ({
    id: randomUUID(),
    threadId: baseCapsule.sourceThreadId,
    project: cwd,
    agent,
    sourceTitle: 'Auth hardening',
    goal: 'Add edge-case tests',
    capsule: baseCapsule,
    transcript: [{ role: 'user' as const, agent: 'codex' as const, text: 'Harden auth' }]
  })

  // 1. JSON reply on Claude (uses plan mode via readOnlyMode).
  const jsonLog = info.outputPath('distill-json.log')
  const jsonResult = await distillHandoff(
    makeRequest('claude'),
    () => makeLaunch({ BEHAVIOR: 'distill-json', MODE_PRESET: 'claude', LOG_FILE: jsonLog })
  )
  expect(jsonResult.agent).toBe('claude')
  expect(jsonResult.objective).toBe('Distilled auth hardening objective')
  expect(jsonResult.brief).toContain('Auth token check hardened.')
  expect(jsonResult.decisions).toEqual(['Use constant-time comparison'])
  expect(jsonResult.negativeSpace).toEqual(['Avoid local bypass flag'])
  expect(jsonResult.openQuestions).toEqual(['Should expired tokens emit metrics?'])
  expect(readLog(jsonLog)).toContainEqual({ event: 'session/set_mode', modeId: 'plan' })

  // 2. Graceful Markdown fallback when agent returns plain prose.
  const mdResult = await distillHandoff(
    makeRequest('codex'),
    () => makeLaunch({ BEHAVIOR: 'distill-markdown', MODE_PRESET: 'codex' })
  )
  expect(mdResult.brief).toContain('Plain Markdown fallback without JSON.')
  expect(mdResult.objective).toBe('Add edge-case tests')
  expect(mdResult.decisions).toEqual(['[done] Harden verify()'])

  // 3. AbortSignal cancellation.
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 120)
  await expect(distillHandoff(
    makeRequest('codex'),
    () => makeLaunch({ BEHAVIOR: 'hang', MODE_PRESET: 'codex' }),
    controller.signal
  )).rejects.toThrow(/Distillation cancelled/)

  // 4. Rejects agent with no read-only / plan mode.
  await expect(distillHandoff(
    makeRequest('antigravity'),
    () => makeLaunch({ BEHAVIOR: 'distill-json', MODE_PRESET: 'unrestricted' })
  )).rejects.toThrow(/no read-only mode/)
})

test('Handoff v2: auditReview enforces plan read-only mode on Claude and honors AbortSignal cancellation', async ({}, info) => {
  const cwd = info.outputPath('audit-cwd')
  mkdirSync(cwd, { recursive: true })
  const logFile = info.outputPath('audit-plan.log')

  const safe = await auditReview(
    makeLaunch({ BEHAVIOR: 'audit-safe', MODE_PRESET: 'claude', LOG_FILE: logFile }),
    'claude',
    cwd,
    { toolCallId: 't-1', title: 'git status', kind: 'execute' }
  )
  expect(safe.verdict).toBe('safe')
  expect(readLog(logFile)).toContainEqual({ event: 'session/set_mode', modeId: 'plan' })

  const controller = new AbortController()
  setTimeout(() => controller.abort(), 120)
  const cancelled = await auditReview(
    makeLaunch({ BEHAVIOR: 'hang', MODE_PRESET: 'claude' }),
    'claude',
    cwd,
    { toolCallId: 't-2', title: 'slow command', kind: 'execute' },
    controller.signal
  )
  expect(cancelled.verdict).toBe('caution')
  expect(cancelled.summary).toContain('cancelled')

  // Fails closed when reviewer agent has no read-only or plan mode (never sends session/prompt).
  const unrestrictedLog = info.outputPath('audit-unrestricted.log')
  const blocked = await auditReview(
    makeLaunch({ BEHAVIOR: 'audit-safe', MODE_PRESET: 'unrestricted', LOG_FILE: unrestrictedLog }),
    'antigravity',
    cwd,
    { toolCallId: 't-3', title: 'rm -rf tmp', kind: 'execute' }
  )
  expect(blocked.verdict).toBe('caution')
  expect(blocked.summary).toContain('no read-only mode')
  expect(readLog(unrestrictedLog).some(e => e.event === 'prompt')).toBe(false)
})

test('Handoff v2: WorktreeManager seeds dirty/untracked edits, diffs/merges only new changes, and serializes concurrent applies', async ({}, info) => {
  const repoDir = info.outputPath('wt-repo')
  const wtRoot = info.outputPath('wt-root')
  createGitRepo(repoDir, true)

  // Dirty parent state: modify app.ts, delete util.ts, add untracked notes.txt
  writeFileSync(join(repoDir, 'app.ts'), 'export const app = 2 // parent dirty\n')
  rmSync(join(repoDir, 'util.ts'))
  writeFileSync(join(repoDir, 'notes.txt'), 'parent untracked note\n')

  const persisted: unknown[] = []
  const manager = new WorktreeManager(wtRoot, [], saved => {
    persisted.length = 0
    persisted.push(...saved)
  })

  const wt1 = await manager.createWorktree(repoDir, 'worker-one', { seedDirtyChanges: true })
  const wt2 = await manager.createWorktree(repoDir, 'worker-two', { seedDirtyChanges: true })
  try {
    expect(wt1.seeded).toBe(true)
    expect(wt1.baseTree).toBeTruthy()
    expect(readFileSync(join(wt1.path, 'app.ts'), 'utf8')).toBe('export const app = 2 // parent dirty\n')
    expect(existsSync(join(wt1.path, 'util.ts'))).toBe(false)
    expect(readFileSync(join(wt1.path, 'notes.txt'), 'utf8')).toBe('parent untracked note\n')

    // Untouched seeded worktree reports isApplied=true and empty diffWorktree.
    expect(await manager.isApplied(wt1.path)).toBe(true)
    expect((await manager.diffWorktree(wt1.path)).changedFiles).toEqual([])

    // Worker 1 adds feature1.ts, Worker 2 adds feature2.ts, while parent keeps editing notes.txt.
    writeFileSync(join(wt1.path, 'feature1.ts'), 'export const f1 = true\n')
    writeFileSync(join(wt2.path, 'feature2.ts'), 'export const f2 = true\n')
    writeFileSync(join(repoDir, 'notes.txt'), 'parent kept editing notes.txt\n')

    expect(await manager.isApplied(wt1.path)).toBe(false)
    const wt1Diff = await manager.diffWorktree(wt1.path)
    expect(wt1Diff.changedFiles).toEqual(['feature1.ts'])
    expect(wt1Diff.patch).toContain('+export const f1 = true')

    // Concurrent applies serialize per parentProject via applyLocks with zero conflicts.
    const [res1, res2] = await Promise.all([
      manager.applyWorktree(wt1.path),
      manager.applyWorktree(wt2.path)
    ])
    expect(res1.applied).toBe(true)
    expect(res2.applied).toBe(true)
    expect(readFileSync(join(repoDir, 'feature1.ts'), 'utf8')).toBe('export const f1 = true\n')
    expect(readFileSync(join(repoDir, 'feature2.ts'), 'utf8')).toBe('export const f2 = true\n')
    // Parent's further edit to untouched notes.txt and dirty app.ts remain intact.
    expect(readFileSync(join(repoDir, 'notes.txt'), 'utf8')).toBe('parent kept editing notes.txt\n')
    expect(readFileSync(join(repoDir, 'app.ts'), 'utf8')).toBe('export const app = 2 // parent dirty\n')
    expect(await manager.isApplied(wt1.path)).toBe(true)
    expect(await manager.isApplied(wt2.path)).toBe(true)
  } finally {
    await manager.discardWorktree(wt1.path)
    await manager.discardWorktree(wt2.path)
  }
})

// ============================================================================
// 2. Nimbus MCP Server & Stdio Bridge
// ============================================================================

test('NimbusMcpServer enforces auth & body limits and serves all 7 tools over Streamable HTTP and stdio bridge', async () => {
  const calls: string[] = []
  const mcp = new NimbusMcpServer({
    spawnSubagent: async (_ctx, args) => { calls.push('spawn:' + args.task); return { id: 'sub-1', status: 'completed' } },
    listSubagents: async () => { calls.push('list'); return { subagents: [] } },
    getSubagent: async (_ctx, args) => { calls.push('get:' + args.id); return { id: args.id, status: 'completed' } },
    messageSubagent: async (_ctx, args) => { calls.push('message:' + args.id); return { id: args.id, result: 'ok' } },
    cancelSubagent: async (_ctx, args) => { calls.push('cancel:' + args.id); return { cancelled: true } },
    applySubagent: async (_ctx, args) => { calls.push('apply:' + args.id); return { applied: true } },
    suggestHandoff: async (_ctx, args) => { calls.push('suggest:' + args.goal); return { suggested: true } }
  })
  const url = await mcp.start()
  try {
    const { token, dispose } = mcp.registerSession({
      sessionId: randomUUID(),
      threadId: randomUUID(),
      agent: 'codex',
      project: process.cwd(),
      depth: 0
    })

    // 401 on missing or invalid Bearer token
    const noAuth = await fetch(url, { method: 'POST', body: '{}' })
    expect(noAuth.status).toBe(401)
    const badAuth = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer wrong-token' }, body: '{}' })
    expect(badAuth.status).toBe(401)

    // 404 on wrong path, 405 on GET
    const wrongPath = await fetch(url.replace('/mcp', '/other'), {
      method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: '{}'
    })
    expect(wrongPath.status).toBe(404)
    const getRes = await fetch(url, { method: 'GET', headers: { Authorization: `Bearer ${token}` } })
    expect(getRes.status).toBe(405)

    // 413 on > 2 MB body (use node:http so early 413 + Connection: close does not race undici's writer with EPIPE on macOS)
    const postRawStatus = (payload: string, chunked = false) => new Promise<{ status?: number; connection?: string }>((resolveRes, rejectRes) => {
      const headers: Record<string, string | number> = {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      }
      if (!chunked) headers['Content-Length'] = Buffer.byteLength(payload)
      const req = httpRequest(url, { method: 'POST', headers }, res => {
        res.resume()
        res.on('end', () => resolveRes({ status: res.statusCode, connection: res.headers.connection }))
      })
      let responded = false
      req.on('response', () => { responded = true })
      req.on('error', err => {
        // Ignore expected EPIPE/ECONNRESET when server closes socket immediately after sending 413.
        if (responded || /^(EPIPE|ECONNRESET)$/.test((err as NodeJS.ErrnoException).code ?? '')) return
        rejectRes(err)
      })
      if (chunked) {
        for (let i = 0; i < payload.length; i += 64 * 1024) {
          if (req.destroyed || responded) break
          req.write(payload.slice(i, i + 64 * 1024))
        }
        req.end()
      } else {
        req.end(payload)
      }
    })
    const oversizePayload = JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'ping', params: { pad: 'x'.repeat(2 * 1024 * 1024 + 512) } })
    const oversizeDeclared = await postRawStatus(oversizePayload, false)
    expect(oversizeDeclared.status).toBe(413)
    expect(oversizeDeclared.connection).toBe('close')
    const oversizeChunked = await postRawStatus(oversizePayload, true)
    expect(oversizeChunked.status).toBe(413)
    expect(oversizeChunked.connection).toBe('close')

    const postRpc = async (payload: unknown) => {
      const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })
      const text = await res.text()
      return { status: res.status, body: text ? JSON.parse(text) : undefined }
    }

    // initialize, notifications/initialized (202), ping, tools/list, tools/call
    const init = await postRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })
    expect(init.status).toBe(200)
    expect(init.body.result.serverInfo.name).toBe('nimbus')

    const notif = await postRpc({ jsonrpc: '2.0', method: 'notifications/initialized' })
    expect(notif.status).toBe(202)

    const ping = await postRpc({ jsonrpc: '2.0', id: 2, method: 'ping' })
    expect(ping.body.result).toEqual({})

    const list = await postRpc({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
    const names = list.body.result.tools.map((t: { name: string }) => t.name)
    expect(names).toEqual(NIMBUS_MCP_TOOLS.map(t => t.name))
    expect(names).toHaveLength(7)

    const httpCall = await postRpc({
      jsonrpc: '2.0', id: 4, method: 'tools/call',
      params: { name: 'nimbus_spawn_subagent', arguments: { task: 'via-http' } }
    })
    expect(httpCall.body.result.isError).toBeUndefined()
    expect(JSON.parse(httpCall.body.result.content[0].text)).toEqual({ id: 'sub-1', status: 'completed' })

    // Verify serverConfigFor HTTP vs stdio (stdio MUST omit `type` field!)
    const httpCfg = mcp.serverConfigFor(token, { http: true })
    expect(httpCfg).toMatchObject({ type: 'http', name: 'nimbus', url })
    const stdioCfg = mcp.serverConfigFor(token, { http: false })!
    expect('type' in stdioCfg).toBe(false)
    expect(stdioCfg.name).toBe('nimbus')

    // Full round-trip over resources/nimbus-mcp-bridge.mjs stdio process
    const stdioServer = stdioCfg as { command: string; args: string[]; env: { name: string; value: string }[] }
    const childEnv = { ...process.env }
    for (const item of stdioServer.env) childEnv[item.name] = item.value
    const bridge = spawn(stdioServer.command, stdioServer.args, { env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] })
    const rl = createInterface({ input: bridge.stdout })
    const readNext = () => new Promise<Record<string, unknown>>(resolve => rl.once('line', line => resolve(JSON.parse(line))))
    try {
      bridge.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'initialize', params: {} }) + '\n')
      const bInit = await readNext()
      expect((bInit.result as { serverInfo: { name: string } }).serverInfo.name).toBe('nimbus')

      // Notification produces no stdout line
      bridge.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')

      bridge.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tools/list' }) + '\n')
      const bList = await readNext()
      expect(((bList.result as { tools: unknown[] }).tools)).toHaveLength(7)

      bridge.stdin.write(JSON.stringify({
        jsonrpc: '2.0', id: 12, method: 'tools/call',
        params: { name: 'nimbus_suggest_handoff', arguments: { goal: 'Next step', reason: 'Better fit' } }
      }) + '\n')
      const bCall = await readNext()
      expect(JSON.parse(((bCall.result as { content: { text: string }[] }).content[0].text))).toEqual({ suggested: true })
    } finally {
      bridge.stdin.end()
      await new Promise<void>(resolve => bridge.once('close', () => resolve()))
    }

    expect(calls).toEqual(['spawn:via-http', 'suggest:Next step'])
    dispose()
  } finally {
    await mcp.close()
  }
})

// ============================================================================
// 3. Managed Subagents: MCP Orchestration, Worktrees, Deadlock-Free Apply,
//    Permissions, Depth Guard, Steering, and Promotion
// ============================================================================

test('Managed Subagents: MCP orchestration (sync/async spawn, cross-provider, seeded worktree, deadlock-free apply, message, cancel, suggest_handoff, depth guard)', async ({}, info) => {
  const repoDir = info.outputPath('orch-repo')
  createGitRepo(repoDir, true)
  writeFileSync(join(repoDir, 'app.ts'), 'export const app = 10 // parent dirty\n')

  const mcp = new NimbusMcpServer()
  await mcp.start()
  const worktrees = new WorktreeManager(info.outputPath('orch-wts'), [], () => {})
  const checkpoints = new Checkpoints(info.outputPath('orch-cp'))
  const updates: SubagentUpdate[] = []
  const suggestions: HandoffSuggestion[] = []
  const parentThreadId = randomUUID()
  const parentSessionId = randomUUID()
  const workerLog = info.outputPath('worker.log')

  let parentSession!: Session
  const subagents = new SubagentManager({
    getLaunch: agent => makeLaunch({
      MCP_TRANSPORT: 'http',
      MODE_PRESET: agent === 'claude' ? 'claude' : 'codex',
      CAN_STEER: '1',
      LOG_FILE: workerLog
    }),
    worktrees,
    checkpoints,
    mcpServer: mcp,
    onUpdate: u => updates.push(u),
    onHandoffSuggestion: s => suggestions.push(s),
    isProjectBusy: (project, ignoreSessionId) =>
      parentSessionId !== ignoreSessionId && parentSession.project === project && parentSession.running,
    getParentSession: sid => (sid === parentSessionId ? parentSession : undefined)
  })

  const parentOutputs: SessionUpdate[] = []
  parentSession = new Session('codex', repoDir, makeLaunch({ MCP_TRANSPORT: 'http' }), u => parentOutputs.push(u))
  const disposeMcp = subagents.attachMcpToSession(parentSession, {
    sessionId: parentSessionId,
    threadId: parentThreadId,
    agent: 'codex',
    project: repoDir
  })

  try {
    // 1. Synchronous cross-provider edit subagent (codex -> claude) + deadlock-free nimbus_apply_subagent while parent is active!
    const actions1 = [
      {
        name: 'nimbus_spawn_subagent',
        arguments: {
          agent: 'claude',
          title: 'Claude Feature Worker',
          task: 'edit-file:worker-out.ts:export const createdByClaude = true\n',
          mode: 'edit',
          wait: true
        }
      },
      { name: 'nimbus_apply_subagent', arguments: { id: '$prevId' } },
      { name: 'nimbus_list_subagents', arguments: {} },
      {
        name: 'nimbus_suggest_handoff',
        arguments: {
          targetAgent: 'claude',
          mode: 'capsule',
          goal: 'Review integrated worker code',
          reason: 'Ready for final verification',
          isolateWorktree: false
        }
      }
    ]
    const outcome1 = await parentSession.prompt('mcp:' + JSON.stringify(actions1))
    expect(outcome1).toBe('completed')

    const text1 = parentOutputs.flatMap(u => u.type === 'text' ? [u.text] : []).join('')
    const [spawnRes, applyRes, listRes, suggestRes] = JSON.parse(text1)
    const spawnedData = JSON.parse(spawnRes.result.content[0].text)
    expect(spawnedData.agent).toBe('claude')
    expect(spawnedData.status).toBe('completed')
    expect(spawnedData.worktreeBranch).toMatch(/^nimbus\//)
    expect(spawnedData.touchedFiles).toContain('worker-out.ts')

    const appliedData = JSON.parse(applyRes.result.content[0].text)
    expect(appliedData.applied).toBe(true)
    expect(readFileSync(join(repoDir, 'worker-out.ts'), 'utf8')).toBe('export const createdByClaude = true')
    expect(readFileSync(join(repoDir, 'app.ts'), 'utf8')).toBe('export const app = 10 // parent dirty\n')

    const listedData = JSON.parse(listRes.result.content[0].text)
    expect(listedData.subagents).toHaveLength(1)
    expect(listedData.subagents[0].worktreeApplied).toBe(true)

    expect(JSON.parse(suggestRes.result.content[0].text).suggested).toBe(true)
    expect(suggestions).toHaveLength(1)
    expect(suggestions[0]).toMatchObject({
      threadId: parentThreadId,
      sessionId: parentSessionId,
      fromAgent: 'codex',
      targetAgent: 'claude',
      goal: 'Review integrated worker code'
    })

    // 2. Async spawn (wait: false) + message (follow-up) + get (wait: true) + cancel slow subagent!
    parentOutputs.length = 0
    const actions2 = [
      {
        name: 'nimbus_spawn_subagent',
        arguments: {
          agent: 'codex',
          title: 'Async Worker',
          task: 'echo async-1',
          mode: 'read-only',
          wait: false
        }
      },
      { name: 'nimbus_get_subagent', arguments: { id: '$prevId', wait: true } },
      { name: 'nimbus_message_subagent', arguments: { id: '$prevId', message: 'follow-up check', wait: true } }
    ]
    expect(await parentSession.prompt('mcp:' + JSON.stringify(actions2))).toBe('completed')
    const text2 = parentOutputs.flatMap(u => u.type === 'text' ? [u.text] : []).join('')
    const [, getRes, msgRes] = JSON.parse(text2)
    expect(JSON.parse(getRes.result.content[0].text).status).toBe('completed')
    expect(JSON.parse(msgRes.result.content[0].text).result).toContain('Echo(follow-up check)')

    // 3. Cancel an active slow subagent via MCP nimbus_cancel_subagent
    parentOutputs.length = 0
    const actions3 = [
      {
        name: 'nimbus_spawn_subagent',
        arguments: { title: 'Slow Worker', task: 'slow-wait', mode: 'read-only', wait: false }
      },
      { name: 'nimbus_cancel_subagent', arguments: { id: '$prevId' } },
      { name: 'nimbus_get_subagent', arguments: { id: '$prevId', wait: true } }
    ]
    expect(await parentSession.prompt('mcp:' + JSON.stringify(actions3))).toBe('completed')
    const text3 = parentOutputs.flatMap(u => u.type === 'text' ? [u.text] : []).join('')
    const [slowSpawn, cancelRes, afterCancel] = JSON.parse(text3)
    expect(JSON.parse(cancelRes.result.content[0].text).cancelled).toBe(true)
    expect(JSON.parse(afterCancel.result.content[0].text).status).toBe('cancelled')
    expect(slowSpawn.result.isError).toBeUndefined()

    // 4. MAX_SUBAGENT_DEPTH guard rejects nesting at depth >= MAX_SUBAGENT_DEPTH
    await expect(subagents.spawn({
      parentThreadId,
      parentSessionId,
      origin: 'agent',
      agent: 'codex',
      task: 'too deep',
      mode: 'read-only',
      project: repoDir
    }, MAX_SUBAGENT_DEPTH)).rejects.toThrow(/Maximum subagent nesting depth/)
  } finally {
    disposeMcp()
    parentSession.close()
    await subagents.closeAll()
    await mcp.close()
  }
})

test('Managed Subagents: read-only auto-rejects permissions + subagent_brief fallback, edit bubbles ReviewSource + answerReview, and promote transfers live session & worktree', async ({}, info) => {
  const repoDir = info.outputPath('perm-repo')
  createGitRepo(repoDir, true)
  const worktrees = new WorktreeManager(info.outputPath('perm-wts'), [], () => {})
  const checkpoints = new Checkpoints(info.outputPath('perm-cp'))
  const updates: SubagentUpdate[] = []
  const parentThreadId = randomUUID()
  const parentSessionId = randomUUID()

  const subagents = new SubagentManager({
    getLaunch: agent => makeLaunch({
      MCP_TRANSPORT: 'none',
      // Disable systemPrompt on antigravity so we also test <subagent_brief> fallback!
      CAN_SYSTEM_PROMPT: agent === 'antigravity' ? '0' : '1',
      MODE_PRESET: agent === 'claude' ? 'claude' : 'codex'
    }),
    worktrees,
    checkpoints,
    onUpdate: u => updates.push(u)
  })

  try {
    // 1. Read-only subagent auto-rejects permissions without bubbling any review to UI + injects <subagent_brief> fallback.
    const roBriefRun = await subagents.spawn({
      parentThreadId,
      parentSessionId,
      origin: 'user',
      agent: 'antigravity',
      title: 'Brief Fallback Check',
      task: 'inspect-only',
      mode: 'read-only',
      project: repoDir
    })
    const roBriefSettled = await subagents.awaitRun(roBriefRun.id, 10_000)
    expect(roBriefSettled.run.status).toBe('completed')
    expect(roBriefSettled.run.result).toContain('brief-fallback')

    const roPermRun = await subagents.spawn({
      parentThreadId,
      parentSessionId,
      origin: 'user',
      agent: 'codex',
      title: 'Read-only Guard',
      task: 'ask-permission:forbidden.ts:bad\n',
      mode: 'read-only',
      project: repoDir
    })
    const roPermSettled = await subagents.awaitRun(roPermRun.id, 10_000)
    expect(roPermSettled.run.status).toBe('completed')
    expect(roPermSettled.run.result).toContain('PERMISSION_REJECTED')
    expect(existsSync(join(repoDir, 'forbidden.ts'))).toBe(false)
    expect(updates.some(u => u.type === 'session' && u.id === roPermRun.id && u.update.type === 'review')).toBe(false)

    // 2. Edit subagent in worktree bubbles permission with ReviewSource -> answerReview allows -> writes file -> promote() keeps live session & worktree!
    const editRun = await subagents.spawn({
      parentThreadId,
      parentSessionId,
      origin: 'user',
      agent: 'claude',
      title: 'Edit Worker',
      task: 'ask-permission:approved.ts:export const approved = 1\n',
      mode: 'edit',
      project: repoDir,
      isolateWorktree: true
    })

    const reviewUpdate = () => updates.find(
      (u): u is Extract<SubagentUpdate, { type: 'session' }> =>
        u.type === 'session' && u.id === editRun.id && u.update.type === 'review'
    )
    await expect.poll(reviewUpdate, { timeout: 10_000 }).toBeTruthy()
    const reviewEvent = reviewUpdate()!
    expect(reviewEvent.update.type).toBe('review')
    if (reviewEvent.update.type === 'review') {
      expect(reviewEvent.update.source).toEqual({
        subagentId: editRun.id,
        subagentTitle: 'Edit Worker',
        agent: 'claude',
        project: editRun.worktree!.path
      })
      expect(subagents.get(editRun.id)?.status).toBe('waiting')
      expect(subagents.answerReview(editRun.id, reviewEvent.update.id, { optionId: 'allow' })).toBe(true)
    }

    const editSettled = await subagents.awaitRun(editRun.id, 10_000)
    expect(editSettled.run.status).toBe('completed')
    expect(editSettled.run.result).toContain('ALLOWED:approved.ts')
    expect(readFileSync(join(editRun.worktree!.path, 'approved.ts'), 'utf8')).toBe('export const approved = 1\n')

    // 3. Promote transfers live Session + WorktreeInfo cleanly without closing session or deleting worktree!
    const newThreadId = randomUUID()
    const promoted = subagents.promote(editRun.id, newThreadId)
    expect(promoted.worktree?.path).toBe(editRun.worktree!.path)
    expect(promoted.run.promotedThreadId).toBe(newThreadId)
    expect(subagents.getSession(editRun.id)).toBeUndefined()

    const promotedUpdates: SessionUpdate[] = []
    promoted.session.setSink(u => promotedUpdates.push(u))
    promoted.session.configureOptions({ reviewSource: undefined })
    expect(await promoted.session.prompt('post-promotion prompt')).toBe('completed')
    expect(promotedUpdates.some(u => u.type === 'text' && u.text.includes('Echo(post-promotion prompt)'))).toBe(true)
    promoted.session.close()
    await worktrees.discardWorktree(promoted.worktree!.path)
  } finally {
    await subagents.closeAll()
  }
})

// ============================================================================
// 4. Native ACP RFD Subagents & Session.fork (cursorId + worktree cwd)
// ============================================================================

test('Native ACP RFD Subagents: advertises subagents capability, links session tool ref, streams child updates, handles post-turn child permissions with ReviewSource, and forwards cancelChild', async ({}, info) => {
  const cwd = info.outputPath('native-cwd')
  mkdirSync(cwd, { recursive: true })
  const logFile = info.outputPath('native.log')

  const worktrees = new WorktreeManager(info.outputPath('native-wts'), [], () => {})
  const checkpoints = new Checkpoints(info.outputPath('native-cp'))
  const subUpdates: SubagentUpdate[] = []
  const parentUpdates: SessionUpdate[] = []
  const parentThreadId = randomUUID()
  const parentSessionId = randomUUID()

  let parentSession!: Session
  const subagents = new SubagentManager({
    getLaunch: () => undefined,
    worktrees,
    checkpoints,
    onUpdate: u => subUpdates.push(u),
    getParentSession: sid => (sid === parentSessionId ? parentSession : undefined)
  })

  const nativeEvents: NativeSubagentEvent[] = []
  parentSession = new Session(
    'claude',
    cwd,
    makeLaunch({ MCP_TRANSPORT: 'none', MODE_PRESET: 'claude', LOG_FILE: logFile }),
    u => parentUpdates.push(u),
    undefined,
    {
      onNativeSubagent: event => {
        nativeEvents.push(event)
        subagents.handleNativeEvent(parentThreadId, parentSessionId, 'claude', cwd, event)
      }
    }
  )

  try {
    // 1. Trigger native subagent whose permission request arrives AFTER the parent turn finishes!
    expect(await parentSession.prompt('native-subagent')).toBe('completed')

    // Verify initializeChat advertised clientCapabilities.subagents: {}
    const initEntry = readLog(logFile).find(e => e.event === 'initialize')
    expect((initEntry?.clientCapabilities as Record<string, unknown>)?.subagents).toEqual({})

    // Verify reference linkage + child tool/usage updates
    await expect.poll(() => subagents.get('native-child-1')?.parentToolCallId).toBe('spawn-native-1')
    await expect.poll(() => subagents.get('native-child-1')?.touchedFiles).toContain('src/native.ts')

    // Wait for post-turn child permission review emitted on parent session stream tagged with ReviewSource
    await expect.poll(() => subagents.get('native-child-1')?.status, { timeout: 5_000 }).toBe('waiting')
    const childReview = () => parentUpdates.find(
      (u): u is Extract<SessionUpdate, { type: 'review' }> =>
        u.type === 'review' && u.source?.subagentId === 'native-child-1'
    )
    await expect.poll(childReview, { timeout: 5_000 }).toBeTruthy()
    const reviewEv = childReview()!
    expect(reviewEv.source).toEqual({
      subagentId: 'native-child-1',
      subagentTitle: 'Native Explorer',
      agent: 'claude',
      project: cwd
    })
    // Answer directly via parentSession.answer(requestId, answer)
    parentSession.answer(reviewEv.id, { optionId: 'allow' })
    await expect.poll(() => parentUpdates.some(u => u.type === 'dismiss' && u.id === reviewEv.id)).toBe(true)

    await expect.poll(() => subagents.get('native-child-1')?.status, { timeout: 5_000 }).toBe('completed')
    const finished = subagents.get('native-child-1')!
    expect(finished.result).toContain('Native child scanned src/native.ts.')
    expect(finished.result).toContain('Native permission granted and finished.')
    expect(finished.usage).toEqual({ used: 500, size: 10000 })

    // 2. Verify native child cancellation forwards session/cancel with child sessionId
    expect(await parentSession.prompt('native-cancel')).toBe('completed')
    await expect.poll(() => subagents.get('native-child-cancel')?.status).toBe('running')
    await subagents.cancel('native-child-cancel')
    await expect.poll(() => subagents.get('native-child-cancel')?.status, { timeout: 5_000 }).toBe('cancelled')
    expect(readLog(logFile)).toContainEqual({ event: 'session/cancel', sessionId: 'native-child-cancel' })
  } finally {
    parentSession.close()
    await subagents.closeAll()
  }
})

test('Session.fork supports cursorId and a different worktree cwd', async ({}, info) => {
  const repoDir = info.outputPath('fork-repo')
  const wtRoot = info.outputPath('fork-wts')
  createGitRepo(repoDir, true)

  const manager = new WorktreeManager(wtRoot, [], () => {})
  const wt = await manager.createWorktree(repoDir, 'fork-target')
  const logFile = info.outputPath('fork.log')

  const source = new Session('claude', repoDir, makeLaunch({ MCP_TRANSPORT: 'none', MODE_PRESET: 'claude', CAN_FORK: '1', LOG_FILE: logFile }), () => {})
  const forked = new Session('claude', wt.path, makeLaunch({ MCP_TRANSPORT: 'none', MODE_PRESET: 'claude', CAN_FORK: '1', LOG_FILE: logFile }), () => {})
  try {
    expect(await source.prompt('turn one')).toBe('completed')
    expect(source.canFork).toBe(true)
    const sourceAcpId = source.acpSessionId!

    const res = await forked.fork(sourceAcpId, 'cursor-turn-1')
    expect(res.forked).toBe(true)
    expect(forked.acpSessionId).toBeTruthy()
    expect(await forked.prompt('branched turn in worktree')).toBe('completed')

    const forkEntry = readLog(logFile).find(e => e.event === 'session/fork')
    expect(forkEntry).toEqual({
      event: 'session/fork',
      sourceSessionId: sourceAcpId,
      cursorId: 'cursor-turn-1',
      cwd: wt.path
    })
  } finally {
    source.close()
    forked.close()
    await manager.discardWorktree(wt.path)
  }
})

test('Managed Subagents: stdio MCP bridge fallback works end-to-end and steerable running subagent accepts mid-turn message', async ({}, info) => {
  const repoDir = info.outputPath('stdio-repo')
  createGitRepo(repoDir, true)
  const parentLog = info.outputPath('stdio-parent.log')
  const workerLog = info.outputPath('stdio-worker.log')

  const mcp = new NimbusMcpServer()
  await mcp.start()
  const worktrees = new WorktreeManager(info.outputPath('stdio-wts'), [], () => {})
  const checkpoints = new Checkpoints(info.outputPath('stdio-cp'))
  const subUpdates: SubagentUpdate[] = []
  const parentThreadId = randomUUID()
  const parentSessionId = randomUUID()

  const subagents = new SubagentManager({
    getLaunch: () => makeLaunch({ MCP_TRANSPORT: 'none', CAN_STEER: '1', LOG_FILE: workerLog }),
    worktrees,
    checkpoints,
    mcpServer: mcp,
    onUpdate: u => subUpdates.push(u)
  })

  const parentOutputs: SessionUpdate[] = []
  const parentSession = new Session(
    'antigravity',
    repoDir,
    makeLaunch({ MCP_TRANSPORT: 'stdio', LOG_FILE: parentLog }),
    u => parentOutputs.push(u)
  )
  const disposeMcp = subagents.attachMcpToSession(parentSession, {
    sessionId: parentSessionId,
    threadId: parentThreadId,
    agent: 'antigravity',
    project: repoDir
  })

  try {
    // 1. Parent with mcpCapabilities.http = false receives stdio McpServer (no `type`) and spawns via nimbus-mcp-bridge.mjs.
    const actions = [
      { name: 'nimbus_spawn_subagent', arguments: { title: 'Stdio Child', task: 'via-stdio-bridge', mode: 'read-only', wait: true } }
    ]
    expect(await parentSession.prompt('mcp:' + JSON.stringify(actions))).toBe('completed')

    const newEntry = readLog(parentLog).find(e => e.event === 'session/new')
    expect(newEntry?.mcpServers).toEqual([{ name: 'nimbus', hasType: false }])

    const rawText = parentOutputs.flatMap(u => u.type === 'text' ? [u.text] : []).join('')
    const [spawnRes] = JSON.parse(rawText)
    const spawned = JSON.parse(spawnRes.result.content[0].text)
    expect(spawned.status).toBe('completed')
    expect(spawned.result).toContain('Echo(via-stdio-bridge)')

    // 2. Steerable running managed subagent accepts mid-turn message() via _session/steering.
    const slowRun = await subagents.spawn({
      parentThreadId,
      parentSessionId,
      origin: 'user',
      agent: 'codex',
      title: 'Steerable Worker',
      task: 'slow-wait',
      mode: 'read-only',
      project: repoDir
    })
    await expect.poll(() => subUpdates.some(u => u.type === 'session' && u.id === slowRun.id && u.update.type === 'tool')).toBe(true)
    await subagents.message({ id: slowRun.id, text: 'pivot to quick check' })
    const settled = await subagents.awaitRun(slowRun.id, 5_000)
    expect(settled.run.status).toBe('completed')
    expect(settled.run.result).toContain('Steered:pivot to quick check')
    expect(readLog(workerLog)).toContainEqual({ event: 'steer', text: 'pivot to quick check' })
  } finally {
    disposeMcp()
    parentSession.close()
    await subagents.closeAll()
    await mcp.close()
  }
})

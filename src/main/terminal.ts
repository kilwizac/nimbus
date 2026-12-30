import type { IPty } from '@lydell/node-pty'
import { z } from 'zod'
import { getLaunch } from './agents'

export const terminalSize = z.object({
  cols: z.int().min(2).max(1000),
  rows: z.int().min(1).max(500)
})
export const terminalRequest = terminalSize.extend({ id: z.uuid(), project: z.string() })

// The renderer can operate only the interactive Claude CLI. There is no
// renderer-controlled command, argument, environment or shell invocation.
export class ClaudeTerminal {
  private pty?: IPty
  private closed = false

  constructor(readonly project: string) {}

  get running() {
    return !this.closed
  }

  async open(
    { cols, rows }: z.infer<typeof terminalSize>,
    send: (data: string | null) => void
  ) {
    const launch = getLaunch('claude-terminal')
    if (!launch) throw new Error('Install Claude Code on PATH and restart Nimbus.')
    // Load the native module on demand so ACP remains usable on unsupported platforms.
    const { spawn } = await import('@lydell/node-pty')
    if (this.closed) return
    const pty = spawn(launch.file, [], {
      name: 'xterm-256color', cols, rows, cwd: this.project,
      env: { ...launch.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' }
    })
    this.pty = pty
    pty.onData(data => {
      if (!this.closed) send(data)
    })
    pty.onExit(() => {
      if (this.closed) return
      this.closed = true
      this.pty = undefined
      send(null)
    })
  }

  write(data: string) {
    this.pty?.write(data)
  }

  resize({ cols, rows }: z.infer<typeof terminalSize>) {
    this.pty?.resize(cols, rows)
  }

  close() {
    this.closed = true
    this.pty?.kill()
    this.pty = undefined
  }
}

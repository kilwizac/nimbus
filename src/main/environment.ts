import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'

// These describe the shell that answered, not the user's setup.
const temporary = new Set(['_', 'OLDPWD', 'PWD', 'SHLVL', 'TERM'])

// The variables a new terminal window would have, or none if the shell doesn't answer in time.
export function readShellEnvironment(shell: string, timeout = 10_000) {
  return new Promise<NodeJS.ProcessEnv>(done => {
    const marker = randomUUID()
    // A startup file can print anything first, or leave something running that keeps the output open.
    const child = spawn(shell, ['-ilc', `echo ${marker}; /usr/bin/env -0; echo ${marker}`], {
      cwd: homedir(), detached: true, stdio: ['ignore', 'pipe', 'ignore']
    })
    const finish = (env: NodeJS.ProcessEnv) => {
      clearTimeout(timer)
      child.stdout.destroy()
      done(env)
    }
    const timer = setTimeout(() => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL')
      } catch {
        // It has just exited.
      }
      finish({})
    }, timeout)
    let output = ''
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      output += text
      const [, variables, end] = output.split(marker)
      if (end === undefined) return
      finish(Object.fromEntries(variables.trimStart().split('\0').flatMap(line => {
        const equals = line.indexOf('=')
        const name = line.slice(0, equals)
        return equals > 0 && !temporary.has(name) ? [[name, line.slice(equals + 1)]] : []
      })))
    })
    child.on('error', () => finish({}))
    child.on('close', () => finish({}))
  })
}

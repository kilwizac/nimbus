// Stands in for the Antigravity CLI (agy / agy.exe) in real-stack Electron E2E tests.
// Loaded via NODE_OPTIONS=--import=<file URL> into a symlink/copy of Node named "agy" or
// "agy.exe", so it works across any cwd (including newly created Git worktrees) on Linux,
// macOS, and Windows without leaving an untracked "acp" file inside test repositories.
import { basename } from 'node:path'
import { pathToFileURL } from 'node:url'

if (/^agy(\.exe)?$/i.test(basename(process.argv0))) {
  delete process.env.NODE_OPTIONS
  if (process.argv.includes('--help')) {
    console.log('Usage: agy acp')
    process.exit(0)
  }
  const peer = process.env.NIMBUS_TEST_PEER
  if (!peer) {
    console.error('Missing NIMBUS_TEST_PEER')
    process.exit(1)
  }
  await import(pathToFileURL(peer).href)
  process.exit(0)
}

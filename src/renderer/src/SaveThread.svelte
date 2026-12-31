<script lang="ts">
  import { untrack } from 'svelte'
  import { savedThread, stored, unsaved } from './history'
  import type { Thread } from './workspace'

  let { thread, onerror }: { thread: Thread; onerror: (error: unknown) => void } = $props()

  // Reading a whole conversation for every word an agent sends would be slow. After a save, the first
  // change starts a timer, and nothing is read again until it ends.
  const delay = 1000
  let turn = $state(0)
  let watching = false
  let timer: ReturnType<typeof setTimeout> | undefined

  $effect(() => {
    void turn
    const id = untrack(() => thread.id)
    if (watching) {
      watching = false
      unsaved.add(id)
      timer = setTimeout(() => {
        timer = undefined
        turn++
      }, delay)
      return
    }
    watching = true
    if (turn === 0 && stored.has(id)) {
      // Just loaded. Watch for changes without reading every message of every thread at startup.
      const { messages, subagents, handoffSuggestions: _suggestions, ...rest } = thread
      JSON.stringify([
        messages.length,
        subagents?.length ?? 0,
        subagents?.map(s => [s.id, s.status, s.messages.length, s.worktree?.path, s.worktreeApplied, s.promotedThreadId, s.result]),
        rest
      ])
      return
    }
    const next = savedThread(thread)
    if (next.data === stored.get(id)) {
      unsaved.delete(id)
      return
    }
    unsaved.add(id)
    window.nimbus.saveThread(next).then(() => {
      stored.set(id, next.data)
      if (!timer) unsaved.delete(id)
    }, onerror)
  })

  $effect(() => () => clearTimeout(timer))
</script>

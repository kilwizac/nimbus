import { onDestroy } from 'svelte'

export function createCopyState<K = true>(ms = 2200) {
  let key = $state.raw<K>()
  let status = $state<'copying' | 'ok' | 'failed'>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let seq = 0

  function reset() {
    seq++
    clearTimeout(timer)
    timer = undefined
    key = undefined
    status = undefined
  }

  async function copy(text: string, target: K = true as K) {
    const token = ++seq
    clearTimeout(timer)
    key = target
    status = 'copying'
    try {
      await window.nimbus.copyText(text)
      if (seq !== token) return
      status = 'ok'
    } catch {
      if (seq !== token) return
      status = 'failed'
    }
    timer = setTimeout(() => { if (seq === token) reset() }, ms)
  }

  onDestroy(reset)

  return {
    get key() { return key },
    get status() { return status },
    copy,
    reset
  }
}

export function useTicker(active: () => boolean, ms = 1000) {
  let now = $state(Date.now())
  $effect(() => {
    if (!active()) return
    now = Date.now()
    const timer = setInterval(() => now = Date.now(), ms)
    return () => clearInterval(timer)
  })
  return { get now() { return now } }
}

export function cycleMenuKey(event: KeyboardEvent, container?: HTMLElement) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  event.preventDefault()
  const buttons = [...container?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? []]
  if (!buttons.length) return
  const idx = buttons.indexOf(document.activeElement as HTMLButtonElement)
  const next = idx < 0
    ? (event.key === 'ArrowDown' ? 0 : buttons.length - 1)
    : (idx + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
  buttons[next]?.focus()
}

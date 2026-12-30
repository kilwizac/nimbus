import { imageTypes, maxAttachmentText, type Attachment, type ImageType } from '../../shared/bridge'

// Providers scale larger images down anyway, and reject files over 5 MB once encoded.
const maxSide = 2000
const maxBytes = 3_700_000

// A longer paste would push the rest of the message out of view.
export function isLongPaste(text: string) {
  return text.length > 2_000 || text.split('\n', 21).length > 20
}

export function pastedText(text: string): Attachment {
  const name = text.trim().split('\n', 1)[0].trim()
  return { id: crypto.randomUUID(), kind: 'text', name: shorten(name) || 'Pasted text', text }
}

export function shorten(text: string) {
  return text.length > 80 ? text.slice(0, 79).trimEnd() + '…' : text
}

type TextAttachment = Exclude<Attachment, { kind: 'image' }>

export function diffLines(text: string) {
  const runs: { type?: 'added' | 'removed' | 'header'; text: string }[] = []
  let files = 0
  let added = 0
  let removed = 0
  let header = false
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      files++
      header = true
    } else if (line.startsWith('@@')) header = false
    const type = header || line.startsWith('@@') ? 'header' : line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : undefined
    if (type === 'added') added++
    if (type === 'removed') removed++
    const last = runs.at(-1)
    if (last && last.type === type) last.text += '\n' + line
    else runs.push({ type, text: line })
  }
  return { runs, files, added, removed }
}

function count(number: number, noun: string) {
  return number.toLocaleString() + ' ' + noun + (number === 1 ? '' : 's')
}

// A chip only has room for the most useful part.
export function describe(item: TextAttachment, short = false) {
  if (item.kind === 'comments') return short ? '' : 'Sent with the lines they’re on'
  if ((item.kind === 'link' || item.kind === 'issue') && item.url) return URL.parse(item.url)?.hostname.replace(/^www\./, '') ?? ''
  if (item.kind === 'diff') {
    const { files, added, removed } = diffLines(item.text)
    return [!short && files && count(files, 'file'), `+${added} −${removed}`].filter(Boolean).join(' · ')
  }
  return count(item.text.trimEnd().split('\n').length, 'line')
}

// Splits a message around file references such as @"src/auth.ts".
export function splitReferences(text: string) {
  return text.split(/(@"[^"\n]+")/).map((part, i) => ({ text: part, reference: i % 2 === 1 }))
}

export function isImage(file: File) {
  return imageTypes.includes(file.type as ImageType)
}

function encode(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

export async function readImage(file: File): Promise<Attachment> {
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('Couldn’t read ' + file.name + '.') })
  let image: Blob = file
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
  if (scale < 1 || file.size > maxBytes) {
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)))
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    image = await canvas.convertToBlob({ type: 'image/png' })
    if (image.size > maxBytes) image = await canvas.convertToBlob({ type: 'image/jpeg', quality: .85 })
  }
  bitmap.close()
  return {
    id: crypto.randomUUID(), kind: 'image', // Chromium gives every image on the clipboard the same name.
    name: file.name === 'image.png' ? 'Pasted image' : file.name.slice(0, 300) || 'Image',
    mimeType: image.type as ImageType, data: await encode(image)
  }
}

export function pageText(html: string) {
  const page = new DOMParser().parseFromString(html, 'text/html')
  const title = page.title.trim()
  for (const node of page.querySelectorAll('script, style, noscript, template, svg, nav, footer, aside, form, iframe')) node.remove()
  const root = page.querySelector('main') ?? page.querySelector('article') ?? page.body
  const texts = page.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  while (texts.nextNode()) {
    const text = texts.currentNode as Text
    if (!text.parentElement?.closest('pre')) text.data = text.data.replace(/\s+/g, ' ')
  }
  for (const node of root.querySelectorAll('p, div, section, li, tr, pre, blockquote, br, h1, h2, h3, h4, h5, h6')) node.after('\n')
  const text = (root.textContent ?? '').replace(/[^\S\n]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  return { title, text: text.slice(0, maxAttachmentText) }
}

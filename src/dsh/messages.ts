import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'

export function contentText(content: readonly ContentBlock[] | undefined): string {
  if (content === undefined) return ''
  return content
    .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('')
}

/** Durable image blocks in message order; text and tool blocks are ignored. */
export function contentImages(content: readonly ContentBlock[] | undefined): ImageAttachmentRef[] {
  if (content === undefined) return []
  return content
    .filter((block): block is Extract<ContentBlock, { type: 'image' }> => block.type === 'image')
    .map((block) => block.attachment)
}

export function reasoningText(content: readonly ContentBlock[] | undefined): string {
  if (content === undefined) return ''
  return content
    .filter((block): block is Extract<ContentBlock, { type: 'reasoning' }> => block.type === 'reasoning')
    .map((block) => block.text)
    .join('')
}

export function parseToolArguments(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

export function summarizeValue(value: unknown, maxLength = 240): string {
  if (value === undefined || value === null) return ''
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  if (text === undefined) return String(value)
  const singleLine = text.replace(/\s+/g, ' ').trim()
  return singleLine.length > maxLength ? `${singleLine.slice(0, maxLength - 1)}…` : singleLine
}

export function summarizeToolArguments(raw: string): string {
  const value = parseToolArguments(raw)
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    const preferred = ['command', 'path', 'file_path', 'pattern', 'query', 'url', 'description']
    for (const key of preferred) {
      if (typeof record[key] === 'string' && record[key] !== '') {
        return summarizeValue(record[key])
      }
    }
  }
  return summarizeValue(value)
}

export function formatDuration(durationMs: number): string {
  const seconds = Math.max(0, durationMs) / 1000
  if (seconds < 10) return `${seconds.toFixed(1)}s`
  if (seconds < 60) return `${Math.floor(seconds)}s`
  const minutes = Math.floor(seconds / 60)
  const rest = Math.floor(seconds % 60)
  return `${minutes}m${rest.toString().padStart(2, '0')}s`
}

export function formatElapsed(durationMs: number): string {
  const total = Math.max(0, Math.floor(durationMs / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`
}

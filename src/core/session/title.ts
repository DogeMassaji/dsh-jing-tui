/** Pure session title validation and fork-title rules. */

/** UTF-8 byte length without Node Buffer so validation stays pure. */
function utf8ByteLength(value: string): number {
  let bytes = 0
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    if (code <= 0x7f) bytes += 1
    else if (code <= 0x7ff) bytes += 2
    else if (code <= 0xffff) bytes += 3
    else bytes += 4
  }
  return bytes
}
export type TitleValidation =
  | { ok: true; title: string }
  | { ok: false; messageKey: 'command.rename.empty' | 'command.rename.control' | 'command.rename.tooLong' }

/**
 * Validate a user-supplied session title before it reaches the DSH title
 * service. Empty and control-character titles are rejected here; the byte cap
 * leaves room for the service's UTF-8 limit without letting a huge string into
 * the session log.
 */
export function validateSessionTitle(raw: string): TitleValidation {
  const title = raw.trim()
  if (title === '') return { ok: false, messageKey: 'command.rename.empty' }
  if (/[\u0000-\u001f\u007f]/u.test(title)) return { ok: false, messageKey: 'command.rename.control' }
  if (utf8ByteLength(title) > 400) return { ok: false, messageKey: 'command.rename.tooLong' }
  return { ok: true, title }
}

/** Prefix every forked child gets so branches are recognizable in /resume. */
export const FORK_TITLE_PREFIX = 'Fork: '

/**
 * Branch title for a child session: `Fork: <parent title>`.
 *
 * An existing `Fork:` prefix is not doubled, so forking a fork keeps one
 * marker. The 400-byte cap matches {@link validateSessionTitle}; the DSH
 * service may enforce a smaller limit and reject the rename, which callers
 * treat as a non-fatal degradation.
 */
export function forkSessionTitle(parentTitle: string | undefined): string | undefined {
  const title = parentTitle?.trim()
  if (title === undefined || title === '') return undefined
  const base = title.replace(/^Fork:\s*/u, '').trim()
  if (base === '') return undefined
  const candidate = `${FORK_TITLE_PREFIX}${base}`
  if (utf8ByteLength(candidate) <= 400) return candidate
  const chars = [...candidate]
  while (chars.length > 0 && utf8ByteLength(chars.join('')) > 400) chars.pop()
  return chars.join('')
}

export type TitleValidation =
  | { ok: true; title: string }
  | { ok: false; messageKey: string }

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
  if (Buffer.byteLength(title, 'utf8') > 400) return { ok: false, messageKey: 'command.rename.tooLong' }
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
  if (Buffer.byteLength(candidate, 'utf8') <= 400) return candidate
  const chars = [...candidate]
  while (chars.length > 0 && Buffer.byteLength(chars.join(''), 'utf8') > 400) chars.pop()
  return chars.join('')
}

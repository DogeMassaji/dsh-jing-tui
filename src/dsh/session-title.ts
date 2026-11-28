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

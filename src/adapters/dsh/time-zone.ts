/**
 * Strict profile for a client-reported time zone: `UTC` or an IANA
 * Area/Location name, matching DSH's `canonicalizeTimeZone` boundary.
 */
const IANA_AREA_LOCATION = /^[A-Za-z][A-Za-z0-9_+.-]*(?:\/[A-Za-z0-9_+.-]+)+$/

function isAcceptedZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) return false
  return value === 'UTC' || IANA_AREA_LOCATION.test(value)
}

/**
 * Resolve the runtime's local time zone to the canonical IANA name DSH accepts.
 * Returns undefined when the local zone cannot be resolved; callers omit the
 * field instead of blocking message submission.
 */
export function localTimeZone(): string | undefined {
  try {
    const resolved = new Intl.DateTimeFormat().resolvedOptions().timeZone
    if (!isAcceptedZone(resolved)) return undefined
    const canonical = new Intl.DateTimeFormat('en-US', { timeZone: resolved }).resolvedOptions().timeZone
    return isAcceptedZone(canonical) ? canonical : undefined
  } catch {
    return undefined
  }
}

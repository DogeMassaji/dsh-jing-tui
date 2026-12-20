import { resolve } from 'node:path'

/** Plugin configuration fields accepted from the Cordis patch row. */
export interface Config {
  /** Attach to this live session, or resume it when it is not live. */
  sessionId?: string
  /** Working directory for a new session. Defaults to process.cwd(). */
  cwd?: string
}

interface ConfigValidationIssue {
  readonly message: string
  readonly path?: readonly (string | number)[]
}

type ConfigValidationResult = { readonly value: Config } | { readonly issues: readonly ConfigValidationIssue[] }

/**
 * Standard-schema validator consumed by the Cordis loader before `apply`.
 * Unknown keys are ignored for forward compatibility; the normalized config
 * keeps only validated, trimmed `cwd`/`sessionId` fields.
 */
export const Config = {
  '~standard': {
    version: 1 as const,
    vendor: 'dsh-jing-tui',
    validate(value: unknown): ConfigValidationResult {
      if (value === undefined || value === null) return { value: {} }
      if (typeof value !== 'object' || Array.isArray(value)) {
        return { issues: [{ message: 'config must be an object' }] }
      }
      const raw = value as Record<string, unknown>
      const issues: ConfigValidationIssue[] = []
      const result: Config = {}
      if (raw.cwd !== undefined) {
        if (typeof raw.cwd !== 'string' || raw.cwd.trim() === '') {
          issues.push({ message: 'cwd must be a non-empty string', path: ['cwd'] })
        } else {
          result.cwd = resolve(raw.cwd.trim())
        }
      }
      if (raw.sessionId !== undefined) {
        if (typeof raw.sessionId !== 'string' || raw.sessionId.trim() === '') {
          issues.push({ message: 'sessionId must be a non-empty string', path: ['sessionId'] })
        } else {
          result.sessionId = raw.sessionId.trim()
        }
      }
      return issues.length > 0 ? { issues } : { value: result }
    },
  },
}

/**
 * Stable structured error codes for adapter/controller boundaries.
 * P3 introduces the minimal envelope; P4 completes the i18n code mapping.
 */
export type ErrorCode =
  | 'SESSION_OPEN_FAILED'
  | 'SESSION_COMMIT_FAILED'
  | 'SESSION_ROLLBACK_FAILED'
  | 'COMMAND_FAILED'
  | 'PROVIDER_UNAVAILABLE'
  | 'PROVIDER_CONFLICT'
  | 'CREDENTIAL_MISSING'
  | 'CREDENTIAL_UNAVAILABLE'
  | 'INTERACTION_UNAVAILABLE'
  | (string & {})

export interface AppError {
  readonly code: ErrorCode
  readonly detail?: string
  readonly cause?: unknown
}

export function appError(code: ErrorCode, detail?: string, cause?: unknown): AppError {
  return {
    code,
    ...(detail === undefined ? {} : { detail }),
    ...(cause === undefined ? {} : { cause }),
  }
}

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
  | 'PROVIDER_SETTINGS_UNAVAILABLE'
  | 'PROVIDER_SETTINGS_READ_ONLY'
  | 'PROVIDER_CREDENTIALS_UNAVAILABLE'
  | 'PROVIDER_CREDENTIAL_FAILED'
  | 'PROVIDER_CREDENTIALS_MISSING'
  | 'PROVIDER_CREDENTIAL_READ_FAILED'
  | 'PROVIDER_DISCOVERY_UNAVAILABLE'
  | 'PROVIDER_DISCOVERY_FAILED'
  | 'PROVIDER_DISCOVERY_ABORTED'
  | 'PROVIDER_AUTHORIZATION_UNAVAILABLE'
  | 'PROVIDER_AUTHORIZATION_FAILED'
  | 'PROVIDER_AUTHORIZATION_CANCELLED'
  | 'PROVIDER_LOGOUT_CANCEL_PENDING'
  | 'PROVIDER_LOGOUT_CANCEL_FAILED'
  | 'PROVIDER_LOGOUT_FAILED'
  | 'PROVIDER_PROFILE_NOT_ENABLED'
  | 'PROVIDER_ACCOUNT_UNAVAILABLE'
  | 'PROVIDER_ACCOUNT_FAILED'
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

/** A one-shot or unknown-mode subagent is viewable but accepts no input. */
export class SubagentReadOnlyError extends Error {
  constructor() {
    super('subagent is read-only')
    this.name = 'SubagentReadOnlyError'
  }
}

/** v1 subagent continuation supports text only; images and files are rejected. */
export class SubagentAttachmentUnsupportedError extends Error {
  constructor() {
    super('subagent continuation does not accept attachments')
    this.name = 'SubagentAttachmentUnsupportedError'
  }
}

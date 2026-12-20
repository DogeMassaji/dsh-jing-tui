/** Plugin configuration fields accepted from the Cordis patch row. */
export interface Config {
  /** Attach to this live session, or resume it when it is not live. */
  sessionId?: string
  /** Working directory for a new session. Defaults to process.cwd(). */
  cwd?: string
}

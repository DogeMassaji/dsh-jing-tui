/**
 * Pure working-directory decision for every new-session entry point.
 *
 * Keeping the source of each entry explicit stops a new controller from
 * falling back to `process.cwd()` or TUI defaults by accident:
 * startup uses the configured/startup cwd, `/new` inherits the live session's
 * cwd, `/bg ctrl+n` uses the explicitly selected workspace, and fork/resume
 * inherit their recorded session context.
 */

export type NewSessionContextRequest =
  | { readonly entry: 'startup'; readonly configCwd?: string; readonly startupCwd: string }
  | { readonly entry: 'new'; readonly currentSessionCwd: string; readonly fallbackCwd: string }
  | { readonly entry: 'workspace'; readonly workspaceCwd: string }
  | { readonly entry: 'fork'; readonly parentSessionCwd?: string; readonly fallbackCwd: string }
  | { readonly entry: 'resume'; readonly sessionCwd?: string; readonly fallbackCwd: string }

function present(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  return value.trim() === '' ? undefined : value
}

/** Resolve the cwd for one new-session entry; blank required values are rejected. */
export function resolveNewSessionContext(request: NewSessionContextRequest): string {
  switch (request.entry) {
    case 'startup': {
      const cwd = present(request.configCwd) ?? present(request.startupCwd)
      if (cwd === undefined) throw new Error('startup cwd is required')
      return cwd
    }
    case 'new': {
      const cwd = present(request.currentSessionCwd) ?? present(request.fallbackCwd)
      if (cwd === undefined) throw new Error('current session cwd is required')
      return cwd
    }
    case 'workspace': {
      const cwd = present(request.workspaceCwd)
      if (cwd === undefined) throw new Error('workspace cwd is required')
      return cwd
    }
    case 'fork': {
      const cwd = present(request.parentSessionCwd) ?? present(request.fallbackCwd)
      if (cwd === undefined) throw new Error('fork cwd is required')
      return cwd
    }
    case 'resume': {
      const cwd = present(request.sessionCwd) ?? present(request.fallbackCwd)
      if (cwd === undefined) throw new Error('resume cwd is required')
      return cwd
    }
  }
}

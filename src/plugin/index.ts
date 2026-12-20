/**
 * Plugin public surface: Cordis entry (`startPlugin`, `Config`) plus the
 * composition helpers re-exported for tests and consumers.
 */
export type { Config } from './config.js'
export { startPlugin } from './lifecycle.js'
export {
  diagnoseMissingServices,
  Lifecycle,
  type LifecycleDeps,
  type LifecycleState,
  type StartupApp,
  startAppWithGate,
  startupMissingMessage,
} from './lifecycle.js'
export {
  contextPressureProbe,
  gateStartup,
  HARD_SERVICES,
  installSessionStatusEvents,
  missingServices,
  permissionPresetsProbe,
  projectionCacheProbe,
  runtimeServices,
  SERVICE_WAIT_MS,
  type ServiceSource,
  sessionTitleProbe,
  SOFT_SERVICES,
  type StartupGate,
  type StartupReadiness,
  toDisposer,
  type WaitForServicesOptions,
  waitForServices,
} from './capabilities.js'
export {
  acquireTerminalLease,
  createTerminalSurface,
  installStderrLog,
  sanitizeLog,
  type StderrLease,
  type TerminalLease,
  type TerminalSurface,
  type TerminalSurfaceDeps,
  stderrLogPath,
} from './terminal-host.js'
export { composeTui, type ComposedTui, type ComposeTuiOptions, startupBanner } from './compose.js'

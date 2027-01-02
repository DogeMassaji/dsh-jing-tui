import { randomUUID } from 'node:crypto'
import type { Agent, AgentHandle, AgentOptions, AgentSetup } from '@deepseek-ai/dsh-agent'
import type { CommandRuntime } from '@deepseek-ai/dsh-commands'
import type { SessionEvent, SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionObservation, SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { resolveNewSessionContext } from '../../core/session/new-session-context.js'
import type { DefaultsStorePort } from '../../core/ports/preferences.js'
import type {
  AgentLike,
  BackgroundTokenRateSource,
  InteractionBrokerLike,
  LastActivityIndexLike,
  LiveAgentLike,
  NewSessionOverrides,
  SessionFeed,
  PreparedSessionSnapshot,
  SessionBrowserLike,
  SessionEventLike,
  SessionWarning,
  SubagentOpenTarget,
  SubagentSessionInfo,
  TuiSessionHost,
} from '../../core/ports/session.js'
import { normalizeSubagentMode } from '../../core/session/subagent-navigation.js'
import { SubagentReadOnlyError } from '../../core/errors.js'
import type { ApprovalHost, QuestionHost } from '../../core/interaction/types.js'
import type { CommandGateway as CommandGatewayPort } from '../../core/ports/command.js'
import { ApprovalBroker } from './interactions/approval-broker.js'
import { QuestionBroker } from './interactions/question-broker.js'
import { CommandGateway } from './command-gateway.js'
import { skillCatalogForAgent } from './skill-catalog.js'
import { SessionBrowser } from './session-browser.js'
import { LastActivityIndex } from './last-activity.js'
import { loadBackgroundData as loadDshBackgroundData } from './background.js'
import type { BackgroundLoadOptions } from '../../core/ports/background.js'
import type { BackgroundData } from '../../core/session/background.js'
import { buildForkSeed, SessionLogOffset, SessionSeq } from './fork-seed.js'
import { decidePark, type JobsFact, type OpenTurnFact, type SubagentsFact } from '../../core/session/park-decision.js'
import type { ProviderGateway } from '../../core/provider/plan.js'
import type { ModelSelectionChoice } from '../../core/provider/model-catalog.js'
import type { NoticeMessageKey } from '../../core/transcript/types.js'
import type {
  AgentPresetsLike,
  AgentTeamsLike,
  AttachmentsLike,
  JobsLike,
  LlmLike,
  PermissionPresetsLike,
  ProjectionSnapshotLike,
  SessionPersistenceLike,
  SessionPersistenceSnapshotLike,
  SessionProjectionCacheLike,
  SessionTitleLike,
  SubagentModelSelectionSettingsLike,
  SubagentsLike,
  WorkspaceEntityLike,
  WorkspaceFilesLike,
  WorkspaceRegistryLike,
} from './services.js'
import type { ContextPressureService } from './session-adapter.js'
import type { ReclaimResult } from '../../core/session/reclaim.js'
import { SessionAdapter, type SessionAdapterOptions } from './session-adapter.js'
import { SubagentHistoryAdapter } from './subagent-history-adapter.js'
import type { SessionStatusStore } from './session-status.js'
import type { ToolRegistryLike } from './tool-presenters.js'
import { localTimeZone } from './time-zone.js'
import { ImageAttachmentsUnavailableError, type OutgoingImage } from '../../core/attachment/types.js'
import { buildPromptParts } from './attachments.js'

export interface AgentRegistryLike {
  create(options: {
    sessionId: SessionId
    meta?: {
      cwd?: string
      parentSession?: SessionId
      isSeeded?: boolean
      agentPreset?: string
    }
    /** Exact fork-inherited prefix length when the session metadata sets `isSeeded`. */
    inheritedEventCount?: SessionLogOffset
    /** Source prefix this seeded branch was forked from. */
    parentSource?: {
      sessionId: SessionId
      endSeq: SessionLogOffset
    }
    /** Initial replay/fork history; contiguous from seq 0. */
    seed?: readonly SessionEvent[]
    agentOptions?: AgentOptions
    setup?: AgentSetup
  }): Promise<AgentHandle>
  resume(options: { resumeSessionId: SessionId; agentOptions?: AgentOptions; setup?: AgentSetup }): Promise<AgentHandle>
  get(id: SessionId): Agent | undefined
  /** Available on the live DSH registry; used to decide whether a preset may switch. */
  turnBoundaryOf?(session: Agent['session']): { openTurnStartSeq: number | null; lastTurn: number }
}

export interface AgentDefaultModelService {
  currentSelection(): {
    provider?: string
    model?: string
    reasoningEffort?: AgentOptions['reasoningEffort']
  }
  /** Persist the complete selection as the default for future sessions. */
  saveSelection(selection: {
    provider: string
    model: string
    reasoningEffort?: AgentOptions['reasoningEffort']
  }): Promise<void>
}

/** Session/query capability slice exposed by the composition root. */
export interface SessionCapabilitySlice {
  agents: AgentRegistryLike
  sessionQuery?: SessionQueryEngine
  sessionPersistence?: SessionPersistenceLike
  sessionProjectionCache?: SessionProjectionCacheLike
  sessionTitle?: SessionTitleLike
  /** Live session status observed by this process; absent in bare test compositions. */
  sessionStatus?: SessionStatusStore
  /** Live background subagent token rates; absent in bare test compositions. */
  backgroundTokenRates?: BackgroundTokenRateSource
}

/** Preset/permission/default/preference capability slice. */
export interface PresetCapabilitySlice {
  agentPresets?: AgentPresetsLike
  permissionPresets?: PermissionPresetsLike
  agentDefaultModel?: AgentDefaultModelService
  defaults?: DefaultsStorePort
}

/** Command/tool/token-meter capability slice. */
export interface InteractionCapabilitySlice {
  commands?: CommandRuntime
  tools?: ToolRegistryLike
  tokenMeter?: ContextPressureService
}

/** Workspace capability slice. */
export interface WorkspaceCapabilitySlice {
  workspaceFiles?: WorkspaceFilesLike
  workspaceRegistry?: WorkspaceRegistryLike
}

/** Background jobs/team/subagent capability slice. */
export interface BackgroundCapabilitySlice {
  jobs?: JobsLike
  agentTeams?: AgentTeamsLike
  subagents?: SubagentsLike
}

/** Provider/model/attachment capability slice. */
export interface ProviderCapabilitySlice {
  llm?: LlmLike
  providerAdmin?: ProviderGateway
  attachments?: AttachmentsLike
  subagentModelSelection?: SubagentModelSelectionSettingsLike
}

/** Aggregated structural view of the optional DSH services; consumers depend on narrow slices. */
export interface RuntimeServices
  extends SessionCapabilitySlice,
    PresetCapabilitySlice,
    InteractionCapabilitySlice,
    WorkspaceCapabilitySlice,
    BackgroundCapabilitySlice,
    ProviderCapabilitySlice {
  cwd?: string
}

export interface RuntimeSession {
  agent: Agent
  owned: boolean
  /** Structured warnings gathered while preparing/opening this binding. */
  warnings?: readonly SessionWarning[]
}

export interface PreparedSession extends RuntimeSession {
  handle: AgentHandle
  /**
   * True when the handle came out of the parked map. A rollback must put it
   * back instead of disposing a session that is still doing background work.
   */
  parked?: boolean
  /** Workspace membership failed; the session is still usable. */
  attachWarning?: string
  /** Working directory resolved for this session entry; the UI binds it on commit. */
  contextCwd?: string
  /** Structured warnings produced while preparing this binding. */
  warnings: readonly SessionWarning[]
  /** Present when this binding is a subagent child rather than an ordinary session. */
  subagent?: SubagentSessionInfo
  /** Present when a cold subagent is displayed from durable history only. */
  snapshot?: PreparedSessionSnapshot
}

/** Commit options: park the previous owned handle instead of disposing it. */
export interface CommitOptions {
  park?: boolean
}

/** Disk-side reclaim for a session this process created but never used. */
export type SessionReclaim = (sessionId: string) => Promise<ReclaimResult>

export interface DshSessionHostOptions {
  /** Best-effort removal of unused sessions; absent disables reclaim. */
  reclaim?: SessionReclaim
  /** Upper bound for one background workspace attach; defaults to 3000 ms. */
  attachTimeoutMs?: number
}

interface AttachToken {
  readonly controller: AbortController
}

const DEFAULT_ATTACH_TIMEOUT_MS = 3_000

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function cancelledError(): Error {
  const error = new Error('operation was cancelled')
  error.name = 'AbortError'
  return error
}

/** Race a host call against abort without leaving a late rejection unhandled. */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(cancelledError())
  return new Promise<T>((resolve, reject) => {
    const cleanup = (): void => {
      signal.removeEventListener('abort', onAbort)
    }
    const onAbort = (): void => {
      cleanup()
      reject(cancelledError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        cleanup()
        resolve(value)
      },
      (error: unknown) => {
        cleanup()
        reject(error)
      },
    )
  })
}

function sessionCwd(agent: Agent): string | undefined {
  return (agent.session as { header?: { cwd?: string } }).header?.cwd
}

function sessionOrigin(agent: Agent): string | undefined {
  return (agent.session as { header?: { origin?: string } }).header?.origin
}

interface SubagentModelState {
  selection: ModelSelectionChoice | undefined
}

function normalizeModelSelection(value: unknown): ModelSelectionChoice | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const selection = value as {
    readonly provider?: unknown
    readonly model?: unknown
    readonly reasoningEffort?: unknown
  }
  if (typeof selection.provider !== 'string' || selection.provider === '') return undefined
  if (typeof selection.model !== 'string' || selection.model === '') return undefined
  return {
    provider: selection.provider,
    model: selection.model,
    ...(typeof selection.reasoningEffort === 'string' && selection.reasoningEffort !== ''
      ? { reasoningEffort: selection.reasoningEffort }
      : {}),
  }
}

/** Latest well-formed durable `model/selection`; malformed records are ignored. */
function lastModelSelection(events: readonly SessionEventLike[]): ModelSelectionChoice | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type !== 'model/selection') continue
    const selection = normalizeModelSelection(event.data)
    if (selection !== undefined) return selection
  }
  return undefined
}

/**
 * Minimal idle Agent shape used only to let views/commands inspect a cold
 * subagent snapshot. It owns no inbox or live event stream; its model face
 * exposes the selection recorded in history and is updated by the host route.
 */
function subagentFacade(header: PreparedSessionSnapshot['header'], modelState: SubagentModelState): Agent {
  return {
    id: header.id,
    status: 'idle',
    session: {
      id: header.id,
      seq: 0,
      header,
      snapshotEvents: () => [],
    },
    inbox: {
      nextTurn: [],
      nextStep: [],
      remove: () => false,
    },
    model: {
      current: () => modelState.selection,
      select: () => {},
    },
    ctx: {
      get: () => undefined,
      on: () => () => true,
    },
    followup: () => {
      throw new SubagentReadOnlyError()
    },
    steer: () => {
      throw new SubagentReadOnlyError()
    },
    cancel: () => {},
  } as unknown as Agent
}

function presetValue(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/**
 * Owns the live AgentHandle and the optional DSH services used by the TUI.
 * A handle returned by create/resume is owned; a live agent obtained with
 * agents.get() is borrowed and is never disposed by this runtime.
 */
export class DshSessionHost implements TuiSessionHost {
  /**
   * The service source, not a snapshot: DSH services finish async init after
   * the TUI starts, and a health check can only gate input if the runtime
   * observes the services that arrive while it waits. Every optional getter
   * therefore reads the source on each access.
   */
  private readonly services: RuntimeServices
  readonly cwd: string
  private handle: AgentHandle | undefined
  private owned = false
  /** True while the current binding is a cold read-only subagent snapshot. */
  private snapshotCurrent = false
  /** Sessions with unfinished work, keyed by session id; always owned handles. */
  private readonly parked = new Map<string, AgentHandle>()
  private readonly reclaim: SessionReclaim | undefined
  /** Session ids this process created; only these may be reclaimed. */
  private readonly created = new Set<string>()
  /** Created sessions that recorded content, so reclaim skips the disk scan. */
  private readonly used = new Set<string>()
  /** Adapters waiting for commit, keyed by their prepared handle for used-marking. */
  private readonly pendingAdapters = new Map<AgentHandle, SessionFeed>()
  /** Mutable model selection behind each cold snapshot facade. */
  private readonly snapshotModelStates = new WeakMap<Agent, SubagentModelState>()
  /** Sessions this process attached to a workspace, for detach on reclaim. */
  private readonly attached = new Map<string, WorkspaceEntityLike>()
  /** Created sessions waiting for a late workspace registry. */
  private readonly pendingAttach = new Map<string, string>()
  private readonly attachTokens = new Map<string, AttachToken>()
  private readonly attachTasks = new Set<Promise<void>>()
  private readonly attachWarnings: string[] = []
  private disposed = false
  private disposePromise: Promise<void> | undefined
  /** Owned prepared handles not yet committed, rolled back or released. */
  private readonly outstanding = new Set<AgentHandle>()
  /** In-flight release/reclaim operations that dispose must await before sweeping. */
  private readonly releases = new Set<Promise<void>>()
  private readonly attachTimeoutMs: number

  constructor(services: RuntimeServices, options: DshSessionHostOptions = {}) {
    this.services = services
    this.cwd = services.cwd ?? process.cwd()
    this.reclaim = options.reclaim
    this.attachTimeoutMs = Math.max(1, Math.floor(options.attachTimeoutMs ?? DEFAULT_ATTACH_TIMEOUT_MS))
  }

  get agents(): AgentRegistryLike {
    return this.services.agents
  }

  get sessionQuery(): SessionQueryEngine | undefined {
    return this.services.sessionQuery
  }

  /** Live status view shared by the pickers; absent in bare test compositions. */
  get sessionStatus(): SessionStatusStore | undefined {
    return this.services.sessionStatus
  }

  /** Live background token-rate view used while the bound session waits on subagents. */
  get backgroundTokenRates(): BackgroundTokenRateSource | undefined {
    return this.services.backgroundTokenRates
  }

  get commands(): CommandRuntime | undefined {
    return this.services.commands
  }

  get tools(): ToolRegistryLike | undefined {
    return this.services.tools
  }

  get tokenMeter(): ContextPressureService | undefined {
    return this.services.tokenMeter
  }

  get agentDefaultModel(): AgentDefaultModelService | undefined {
    return this.services.agentDefaultModel
  }

  get workspaceFiles(): WorkspaceFilesLike | undefined {
    return this.services.workspaceFiles
  }

  get sessionTitle(): SessionTitleLike | undefined {
    return this.services.sessionTitle
  }

  get sessionProjectionCache(): SessionProjectionCacheLike | undefined {
    return this.services.sessionProjectionCache
  }

  get sessionPersistence(): SessionPersistenceLike | undefined {
    return this.services.sessionPersistence
  }

  get llm(): LlmLike | undefined {
    return this.services.llm
  }

  get attachments(): AttachmentsLike | undefined {
    return this.services.attachments
  }

  get jobs(): JobsLike | undefined {
    return this.services.jobs
  }

  get agentPresets(): AgentPresetsLike | undefined {
    return this.services.agentPresets
  }

  get permissionPresets(): PermissionPresetsLike | undefined {
    return this.services.permissionPresets
  }

  get agentTeams(): AgentTeamsLike | undefined {
    return this.services.agentTeams
  }

  get subagents(): SubagentsLike | undefined {
    return this.services.subagents
  }

  get workspaceRegistry(): WorkspaceRegistryLike | undefined {
    return this.services.workspaceRegistry
  }

  get providerAdmin(): ProviderGateway | undefined {
    return this.services.providerAdmin
  }

  get subagentModelSelection(): SubagentModelSelectionSettingsLike | undefined {
    return this.services.subagentModelSelection
  }

  get defaults(): DefaultsStorePort | undefined {
    return this.services.defaults
  }

  get agent(): Agent | undefined {
    return this.handle?.agent
  }

  get isOwned(): boolean {
    return this.owned
  }

  /**
   * Prepare a session without disturbing the current one. Callers can load
   * the new transcript first and only then commit, so a failed /new or
   * /resume never destroys the live session.
   *
   * @param sessionId - resume this session; omitted means create a new one.
   * @param overrides - draft choices; only used when creating.
   */
  async prepare(sessionId?: string, overrides: NewSessionOverrides = {}): Promise<PreparedSession> {
    if (this.disposed) throw new Error('session host is disposed')
    const warnings: SessionWarning[] = []
    if (sessionId !== undefined) {
      // Switching to the session that already owns the UI is a no-op: returning
      // a borrowed handle would let commit dispose the live agent underneath it.
      if (this.handle !== undefined && !this.snapshotCurrent && String(this.handle.agent.id) === sessionId) {
        return {
          agent: this.handle.agent,
          owned: this.owned,
          handle: this.handle,
          warnings,
          contextCwd: this.resumeContextCwd(this.handle.agent),
        }
      }
      // A parked session is already live: reuse its handle instead of resuming
      // (and re-reading) the same session. The entry is claimed here and either
      // becomes current on commit or returns to the map on rollback.
      const parked = this.parked.get(sessionId)
      if (parked !== undefined) {
        this.parked.delete(sessionId)
        this.outstanding.add(parked)
        return {
          agent: parked.agent,
          owned: true,
          handle: parked,
          parked: true,
          warnings,
          contextCwd: this.resumeContextCwd(parked.agent),
        }
      }
      const live = this.agents.get(sessionId as SessionId)
      if (live !== undefined) {
        if (sessionOrigin(live) === 'subagent') {
          throw new Error('subagent sessions must be opened through subagent navigation')
        }
        return {
          agent: live,
          owned: false,
          handle: { agent: live, dispose: async () => {} },
          warnings,
          contextCwd: this.resumeContextCwd(live),
        }
      }
      let resumeSnapshot: SessionPersistenceSnapshotLike | undefined
      let statChecked = false
      const stat = this.sessionPersistence?.stat
      if (stat !== undefined) {
        statChecked = true
        try {
          resumeSnapshot = await stat.call(this.sessionPersistence, sessionId)
        } catch {
          resumeSnapshot = undefined
        }
      }
      if (resumeSnapshot?.header.origin === 'subagent') {
        throw new Error('subagent sessions must be opened through subagent navigation')
      }
      const cachedPreset = await this.cachedPreset(sessionId, statChecked ? { snapshot: resumeSnapshot } : undefined)
      if (this.disposed) throw new Error('session host is disposed')
      const setup =
        cachedPreset !== undefined
          ? this.presetSetup(await this.applyRecordedPreset(cachedPreset, warnings))
          : this.agentPresets !== undefined && this.sessionPersistence !== undefined
            ? this.presetSetupForResume(sessionId, warnings)
            : this.presetSetup(await this.presetForResume(sessionId, warnings))
      if (this.disposed) throw new Error('session host is disposed')
      const handle = await this.agents.resume({
        resumeSessionId: sessionId as SessionId,
        ...(this.agentOptions() === undefined ? {} : { agentOptions: this.agentOptions() }),
        ...(setup === undefined ? {} : { setup }),
      })
      if (this.disposed) {
        await this.disposeLateHandle(handle)
        throw new Error('session host is disposed')
      }
      this.outstanding.add(handle)
      return {
        agent: handle.agent,
        owned: true,
        handle,
        warnings,
        contextCwd: this.resumeContextCwd(handle.agent),
      }
    }

    const presetId = overrides.presetId ?? (await this.defaultPresetId(warnings))
    if (this.disposed) throw new Error('session host is disposed')
    const setup = this.presetSetup(presetId)
    const cwd =
      overrides.cwd ?? resolveNewSessionContext({ entry: 'startup', configCwd: this.cwd, startupCwd: this.cwd })
    const handle = await this.agents.create({
      sessionId: `session-${randomUUID()}` as SessionId,
      meta: { cwd },
      ...(this.agentOptions() === undefined ? {} : { agentOptions: this.agentOptions() }),
      ...(setup === undefined ? {} : { setup }),
    })
    const createdId = String(handle.agent.id)
    if (this.disposed) {
      await this.disposeLateHandle(handle)
      this.created.add(createdId)
      await this.reclaimUnused(createdId)
      throw new Error('session host is disposed')
    }
    this.created.add(createdId)
    this.used.delete(createdId)
    const contextCwd = sessionCwd(handle.agent) ?? cwd
    this.scheduleAttach(createdId, contextCwd)
    this.applyPermission(handle.agent, overrides.permission ?? this.defaults?.permission(), warnings)
    this.outstanding.add(handle)
    return {
      agent: handle.agent,
      owned: true,
      handle,
      warnings,
      contextCwd,
    }
  }

  /**
   * Open one subagent child without taking ownership of it.
   *
   * A live child is borrowed from the agent registry; a cold child is read as a
   * durable snapshot through sessionQuery without activating an Agent. The
   * ordinary `prepare(sessionId)` path refuses subagent-origin sessions so no
   * older entry can resume one as an ordinary session.
   */
  async prepareSubagent(target: SubagentOpenTarget): Promise<PreparedSession> {
    if (this.disposed) throw new Error('session host is disposed')
    const sessionId = target.sessionId
    if (sessionId === '') throw new Error('invalid subagent session id')
    const mode = normalizeSubagentMode(target.mode)
    const base = {
      sessionId,
      mode,
      readOnly: mode !== 'continuable',
      ...(target.parentId === undefined ? {} : { parentId: target.parentId }),
      ...(target.path === undefined ? {} : { path: target.path }),
      ...(target.name === undefined ? {} : { name: target.name }),
      ...(target.label === undefined ? {} : { label: target.label }),
    }
    const live = this.agents.get(sessionId as SessionId)
    if (live !== undefined) {
      if (sessionOrigin(live) !== 'subagent') throw new Error('session is not a subagent child')
      return {
        agent: live,
        owned: false,
        handle: { agent: live, dispose: async () => {} },
        warnings: [],
        contextCwd: this.resumeContextCwd(live),
        subagent: { ...base, live: true },
      }
    }
    const query = this.sessionQuery
    if (query === undefined) throw new Error('subagent history is unavailable: session query service is missing')
    let observation: SessionObservation
    try {
      observation = await query.observeSession(sessionId as SessionId, { projectionMode: 'none' })
    } catch (error) {
      throw new Error(`could not read subagent history: ${errorMessage(error)}`)
    }
    try {
      if (this.disposed) throw new Error('session host is disposed')
      const header = observation.header
      if (header.origin !== 'subagent') throw new Error('session is not a subagent child')
      const snapshotHeader: PreparedSessionSnapshot['header'] = {
        id: String(header.id),
        createdAt: typeof header.createdAt === 'number' ? header.createdAt : 0,
        ...(header.cwd === undefined ? {} : { cwd: header.cwd }),
        ...(header.origin === undefined ? {} : { origin: header.origin }),
        ...(header.parentSession === undefined ? {} : { parentSession: String(header.parentSession) }),
        ...(header.agentPreset === undefined ? {} : { agentPreset: header.agentPreset }),
      }
      const events = observation.events.map((event) => event as unknown as SessionEventLike)
      const modelState: SubagentModelState = { selection: lastModelSelection(events) }
      const facade = subagentFacade(snapshotHeader, modelState)
      this.snapshotModelStates.set(facade, modelState)
      const parentId = base.parentId ?? snapshotHeader.parentSession
      return {
        agent: facade,
        owned: false,
        handle: { agent: facade, dispose: async () => {} },
        warnings: [],
        contextCwd: this.resumeContextCwd(facade),
        subagent: { ...base, ...(parentId === undefined ? {} : { parentId }), live: false },
        snapshot: { header: snapshotHeader, events },
      }
    } finally {
      observation[Symbol.dispose]()
    }
  }

  /**
   * Prepare a child session forked from the live session at an inclusive
   * event boundary. `null` means "before the first event": the child starts
   * with empty history but still records its parent lineage.
   *
   * The returned handle follows the same prepare → commit → rollback contract
   * as {@link prepare}; the caller owns it until commit or rollback.
   */
  async prepareFork(boundary: number | null): Promise<PreparedSession> {
    if (this.disposed) throw new Error('session host is disposed')
    if (this.snapshotCurrent) throw new Error('cannot fork a read-only subagent snapshot')
    const warnings: SessionWarning[] = []
    const current = this.handle
    if (current === undefined) throw new Error('no live session to branch from')
    const session = current.agent.session
    const parentSession = session.id
    const parentCwd = sessionCwd(current.agent)
    const cwd = resolveNewSessionContext({
      entry: 'fork',
      ...(parentCwd === undefined ? {} : { parentSessionCwd: parentCwd }),
      fallbackCwd: this.cwd,
    })
    // Validate the cut before any optional session I/O, so an invalid boundary
    // cannot leave a preset warning behind for the next open.
    const seed = boundary === null ? undefined : this.forkSeed(session, boundary)
    // The seed replays the parent's preset and permission events, so the child
    // must compose the same preset. The header is durable; the log fallback
    // covers a legacy session that predates it.
    const presetId = session.header.agentPreset ?? (await this.presetForResume(String(parentSession), warnings))
    if (this.disposed) throw new Error('session host is disposed')
    const setup = this.presetSetup(presetId)
    const agentOptions = this.agentOptions()
    const handle = await this.agents.create({
      sessionId: `session-${randomUUID()}` as SessionId,
      meta: {
        cwd,
        parentSession,
        ...(seed === undefined ? {} : { isSeeded: true }),
        ...(presetId === undefined ? {} : { agentPreset: presetId }),
      },
      ...(seed === undefined || boundary === null
        ? {}
        : {
            seed,
            inheritedEventCount: SessionLogOffset(boundary + 1),
            parentSource: { sessionId: parentSession, endSeq: SessionLogOffset(boundary + 1) },
          }),
      ...(agentOptions === undefined ? {} : { agentOptions }),
      ...(setup === undefined ? {} : { setup }),
    })
    const createdId = String(handle.agent.id)
    if (this.disposed) {
      await this.disposeLateHandle(handle)
      this.created.add(createdId)
      await this.reclaimUnused(createdId)
      throw new Error('session host is disposed')
    }
    this.created.add(createdId)
    this.used.delete(createdId)
    const contextCwd = sessionCwd(handle.agent) ?? cwd
    this.scheduleAttach(createdId, contextCwd)
    this.outstanding.add(handle)
    return {
      agent: handle.agent,
      owned: true,
      handle,
      warnings,
      contextCwd,
    }
  }

  private resumeContextCwd(agent: Agent): string {
    const recorded = sessionCwd(agent)
    return resolveNewSessionContext({
      entry: 'resume',
      ...(recorded === undefined ? {} : { sessionCwd: recorded }),
      fallbackCwd: this.cwd,
    })
  }

  /**
   * Validate one exact contiguous event boundary and build the fork seed.
   * `buildForkSeed` closes any open tool call / step / turn in the tail.
   */
  private forkSeed(session: Agent['session'], boundary: number): readonly SessionEvent[] {
    if (!Number.isSafeInteger(boundary) || boundary < 0) throw new Error('invalid fork boundary')
    const events = session.snapshotEvents()
    if (boundary >= events.length) throw new Error('invalid fork boundary')
    // buildForkSeed assumes a contiguous prefix from seq 0; validate the whole
    // inherited range, not just the cut, before borrowing the events.
    for (let index = 0; index <= boundary; index += 1) {
      if (events[index]?.seq !== index) throw new Error('invalid fork boundary')
    }
    return buildForkSeed(events, SessionSeq(boundary))
  }

  /**
   * Pin the stored permission preset on a freshly created session. Resumed
   * sessions keep their recorded permission; failure degrades to the
   * composition default instead of blocking the new session.
   */
  private applyPermission(agent: Agent, wanted: string | undefined, warnings: SessionWarning[]): void {
    const service = this.permissionPresets
    const set = service?.set
    if (service === undefined || set === undefined || wanted === undefined) return
    try {
      if (service.current(agent.session) === wanted) return
      set.call(service, agent.session, wanted)
    } catch (error) {
      // The session stays usable under the composition default, but the user
      // asked for this preset and must hear that it did not apply.
      if (!warnings.some((warning) => warning.kind === 'permission')) {
        warnings.push({ kind: 'permission', reason: errorMessage(error) })
      }
    }
  }

  /**
   * Whether the session may still switch composition: no open turn and no
   * completed turn. Mirrors the registry's own pre-selection check.
   *
   * `undefined` means the deployment cannot answer (no turn-boundary
   * projection); the caller then defers to the registry instead of claiming
   * the session already started.
   */
  isBlankSession(agentInput: AgentLike): boolean | undefined {
    const agent = agentInput as Agent
    const turnBoundaryOf = this.agents.turnBoundaryOf
    if (turnBoundaryOf === undefined) return undefined
    try {
      const boundary = turnBoundaryOf.call(this.agents, agent.session)
      return boundary.openTurnStartSeq === null && boundary.lastTurn === 0
    } catch {
      return undefined
    }
  }

  /**
   * Whether switching away from this session must keep it live: it still has a
   * running turn, an unclosed turn, queued input that will wake it again, a
   * background job that still owns execution resources, or a live subagent
   * descendant whose completion notice needs a resident parent. Evaluated once
   * per switch; nothing observes later transitions.
   */
  async shouldPark(agentInput: AgentLike): Promise<boolean> {
    const agent = agentInput as Agent
    const sessionId = String(agent.id)
    const openTurn = this.openTurnFact(agent)
    const jobs = this.jobsFact(sessionId)
    const subagents = await this.subagentsFact(sessionId)
    const decision = decidePark({
      agentStatus: agent.status,
      openTurn,
      queuedNextTurn: agent.inbox.nextTurn.length,
      queuedNextStep: agent.inbox.nextStep.length,
      jobs,
      subagents,
    })
    for (const diagnostic of decision.diagnostics) {
      console.warn(`[dsh-jing-tui] ${diagnostic}`)
    }
    return decision.park
  }

  private openTurnFact(agent: Agent): OpenTurnFact {
    const turnBoundaryOf = this.agents.turnBoundaryOf
    if (turnBoundaryOf === undefined) return 'unknown'
    try {
      return turnBoundaryOf.call(this.agents, agent.session).openTurnStartSeq !== null ? 'open' : 'closed'
    } catch {
      // An unreadable projection is uncertain; the decision keeps the session resident.
      return 'error'
    }
  }

  /**
   * A live job keeps its owner's agent alive: disposing the owner settles the
   * job as killed. `stopping` still holds producer resources, so it counts as
   * live. Unowned jobs are not tied to this session's lifecycle; a broken
   * roster is uncertain and therefore keeps the session parked.
   */
  private jobsFact(sessionId: string): JobsFact {
    const jobs = this.services.jobs
    if (jobs === undefined) return { kind: 'missing' }
    try {
      return { kind: 'ok', sessionId, jobs: jobs.list(sessionId) }
    } catch (error) {
      return { kind: 'error', sessionId, message: errorMessage(error) }
    }
  }

  /**
   * A running child keeps its parent resident so the child's completion notice
   * has somewhere to land. The durable catalog covers descendants whose
   * intermediate creators already left; unreadable branches or a failed read
   * keep the parent parked.
   */
  private async subagentsFact(sessionId: string): Promise<SubagentsFact> {
    const subagents = this.services.subagents
    if (subagents === undefined) return { kind: 'missing' }
    try {
      const rows = await subagents.listDescendants(sessionId)
      const status = this.services.sessionStatus
      return { kind: 'ok', sessionId, rows, ...(status === undefined ? {} : { status }) }
    } catch (error) {
      return { kind: 'error', sessionId, message: errorMessage(error) }
    }
  }

  /**
   * Stop every subagent activation under an owned root before its handle is
   * disposed. Throws so the caller can decide whether cleanup failure is fatal.
   */
  private async drainSubagents(agent: Agent): Promise<void> {
    const subagents = this.services.subagents
    if (subagents?.drainDescendants === undefined) return
    await subagents.drainDescendants([agent])
  }

  /**
   * Exit paths must keep going even when cleanup fails: record the failure and
   * let the handle disposal proceed.
   */
  private async drainSubagentsBestEffort(agent: Agent): Promise<void> {
    try {
      await this.drainSubagents(agent)
    } catch (error) {
      console.warn(`[dsh-jing-tui] could not drain subagents for session ${String(agent.id)}: ${errorMessage(error)}`)
    }
  }

  /**
   * Park decision for the currently bound session. Keeps "what is judged" and
   * "what gets parked" on the same object: callers do not pass an agent in.
   */
  async shouldParkCurrent(): Promise<boolean> {
    return this.handle !== undefined && !this.snapshotCurrent && this.shouldPark(this.handle.agent)
  }

  async commit(prepared: PreparedSession, options: CommitOptions = {}): Promise<void> {
    this.outstanding.delete(prepared.handle)
    if (this.disposed) throw new Error('session host is disposed')
    const adapter = this.pendingAdapters.get(prepared.handle)
    this.pendingAdapters.delete(prepared.handle)
    const previous = this.handle
    const previousOwned = this.owned
    const previousSnapshot = this.snapshotCurrent
    this.handle = prepared.handle
    this.owned = prepared.owned
    this.snapshotCurrent = prepared.snapshot !== undefined
    if (previous === undefined || !previousOwned) {
      this.markCommittedContent(prepared, adapter)
      return
    }
    // Same-handle commit (the no-op switch above) must never dispose the agent
    // that is still bound to the UI.
    if (previous === prepared.handle) {
      this.markCommittedContent(prepared, adapter)
      return
    }
    if (options.park === true) {
      // Keep the old agent live without owning the UI; ownership moves into the
      // parked map so a later prepare or dispose still releases it exactly once.
      this.parked.set(String(previous.agent.id), previous)
      this.markCommittedContent(prepared, adapter)
      return
    }
    // A drain failure must not leave the previous session current with its
    // subagent admission already closed. Record it and let the switch finish;
    // the handle disposal below is what clears the admission cutoff.
    await this.drainSubagentsBestEffort(previous.agent)
    try {
      await previous.dispose()
    } catch (error) {
      // Keep the old session live when the new handle cannot be committed.
      // The drain attempt may already have closed its subagent admission;
      // record that so a later DRAINING failure is diagnosable.
      this.handle = previous
      this.owned = previousOwned
      this.snapshotCurrent = previousSnapshot
      console.warn(
        `[dsh-jing-tui] could not dispose session ${String(previous.agent.id)}; its subagent admission may be closed`,
      )
      throw error
    }
    this.markCommittedContent(prepared, adapter)
    await this.reclaimUnused(String(previous.agent.id))
  }

  async rollback(prepared: PreparedSession): Promise<void> {
    this.outstanding.delete(prepared.handle)
    this.pendingAdapters.delete(prepared.handle)
    // The UI never took ownership of a claimed parked session, and a same-id
    // prepare is still the current binding: return it untouched.
    if (prepared.handle === this.handle) return
    // A disposed host already released every outstanding prepared handle; never
    // park or re-dispose a late handle against the dead generation.
    if (this.disposed) return
    if (prepared.parked === true) {
      this.parked.set(String(prepared.agent.id), prepared.handle)
      return
    }
    if (prepared.owned) {
      const id = String(prepared.agent.id)
      const release = (async (): Promise<void> => {
        try {
          await prepared.handle.dispose()
        } finally {
          // A session created just before the failure may be empty; reclaim it
          // rather than leaving the aborted attempt on disk.
          await this.reclaimUnused(id)
        }
      })()
      this.trackRelease(release)
      await release
    }
  }

  async open(sessionId?: string): Promise<RuntimeSession> {
    const prepared = await this.prepare(sessionId)
    try {
      await this.commit(prepared)
    } catch (error) {
      // A failed commit already restored the previous binding; the prepared
      // handle must still be returned to its parked slot or disposed.
      await this.rollback(prepared)
      throw error
    }
    return { agent: prepared.agent, owned: prepared.owned, warnings: prepared.warnings }
  }

  async newSession(): Promise<RuntimeSession> {
    return this.open()
  }

  async resume(sessionId: string): Promise<RuntimeSession> {
    return this.open(sessionId)
  }

  createApprovalBroker(agent: AgentLike, host: ApprovalHost): InteractionBrokerLike {
    return new ApprovalBroker(agent as Agent, host)
  }

  createQuestionBroker(agent: AgentLike, host: QuestionHost): InteractionBrokerLike {
    return new QuestionBroker(agent as Agent, host)
  }

  createCommandGateway(agent: AgentLike): CommandGatewayPort {
    const liveAgent = agent as Agent
    const skills = skillCatalogForAgent(liveAgent, this.cwd)
    return new CommandGateway({
      agent: liveAgent,
      ...(this.commands === undefined ? {} : { commands: this.commands }),
      ...(skills === undefined ? {} : { skills }),
    })
  }

  createSessionBrowser(options: {
    readonly cwd: string
    readonly lastActivity?: (ids: readonly string[]) => Promise<ReadonlyMap<string, number>>
  }): SessionBrowserLike | undefined {
    const query = this.sessionQuery
    if (query === undefined) return undefined
    return new SessionBrowser({
      query,
      cwd: options.cwd,
      ...(this.sessionProjectionCache === undefined ? {} : { cache: this.sessionProjectionCache }),
      ...(options.lastActivity === undefined ? {} : { lastActivity: options.lastActivity }),
    })
  }

  createLastActivityIndex(): LastActivityIndexLike {
    return new LastActivityIndex({ persistence: () => this.sessionPersistence })
  }

  loadBackgroundData(options: BackgroundLoadOptions): Promise<BackgroundData> {
    return loadDshBackgroundData(options)
  }

  /** Deliver one follow-up with text and ordered images through DSH's subagent continuation service. */
  private async continueSubagent(
    sessionId: string,
    text: string,
    images: readonly OutgoingImage[],
    delivery: 'queue' | 'steer',
  ): Promise<void> {
    const service = this.subagents
    const prompt = service?.prompt
    if (service === undefined || typeof prompt !== 'function') {
      throw new Error('subagent continuation is unavailable')
    }
    if (images.length > 0 && this.attachments === undefined) {
      throw new ImageAttachmentsUnavailableError()
    }
    const clientTimeZone = localTimeZone()
    await prompt.call(
      service,
      {
        requestId: randomUUID(),
        childSessionId: sessionId,
        delivery,
        content: buildPromptParts(text, images),
        ...(clientTimeZone === undefined ? {} : { clientTimeZone }),
      },
      new AbortController().signal,
    )
  }

  /**
   * Route one child model/effort selection through DSH's subagent control
   * entry. Missing methods fail explicitly; host errors propagate unchanged.
   */
  private async selectSubagentModel(sessionId: string, selection: ModelSelectionChoice): Promise<ModelSelectionChoice> {
    const service = this.subagents
    const select = service?.selectModelByUser
    if (service === undefined || typeof select !== 'function') {
      throw new Error('subagent model selection is unavailable')
    }
    const requested: ModelSelectionChoice = {
      provider: selection.provider,
      model: selection.model,
      ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
    }
    const receipt = await select.call(
      service,
      { childSessionId: sessionId, ...requested },
      new AbortController().signal,
    )
    return normalizeModelSelection(receipt?.selected) ?? requested
  }

  private updateSnapshotModel(agent: Agent, selection: ModelSelectionChoice): void {
    const state = this.snapshotModelStates.get(agent)
    if (state !== undefined) state.selection = selection
  }

  /** Interrupt one live child through DSH's trusted user authority. */
  private interruptSubagent(sessionId: string): void {
    const service = this.subagents
    const interrupt = service?.interrupt
    if (service === undefined || typeof interrupt !== 'function') {
      throw new Error('subagent interrupt is unavailable')
    }
    interrupt.call(service, sessionId, { kind: 'user' })
  }

  /** Options supplied by the UI shell; services and agent wiring stay here. */
  createSessionAdapter(
    prepared: PreparedSession,
    options: Omit<
      SessionAdapterOptions,
      'agent' | 'tools' | 'sessionQuery' | 'tokenMeter' | 'attachments' | 'llm' | 'defaultModel' | 'onContent'
    >,
  ): SessionFeed {
    const id = String(prepared.agent.id)
    const subagent = prepared.subagent
    const snapshot = prepared.snapshot
    if (snapshot !== undefined) {
      const prompt =
        subagent !== undefined && !subagent.readOnly
          ? (text: string, images: readonly OutgoingImage[], delivery: 'queue' | 'steer') =>
              this.continueSubagent(subagent.sessionId, text, images, delivery)
          : undefined
      const selectModel =
        subagent !== undefined && !subagent.readOnly
          ? async (selection: ModelSelectionChoice): Promise<void> => {
              const selected = await this.selectSubagentModel(subagent.sessionId, selection)
              this.updateSnapshotModel(prepared.agent, selected)
            }
          : undefined
      const adapter = new SubagentHistoryAdapter({
        agent: prepared.agent as unknown as LiveAgentLike,
        sessionId: id,
        header: snapshot.header,
        events: snapshot.events,
        readOnly: subagent?.readOnly ?? true,
        ...(this.tools === undefined ? {} : { tools: this.tools }),
        ...(options.clock === undefined ? {} : { clock: options.clock }),
        ...(options.loadChunkSize === undefined ? {} : { loadChunkSize: options.loadChunkSize }),
        ...(options.emitHydrationFrames === undefined ? {} : { emitHydrationFrames: options.emitHydrationFrames }),
        ...(options.yieldToLoop === undefined ? {} : { yieldToLoop: options.yieldToLoop }),
        ...(options.submissionMode === undefined ? {} : { submissionMode: options.submissionMode }),
        ...(prompt === undefined ? {} : { prompt }),
        ...(selectModel === undefined ? {} : { selectModel }),
        ...(options.onSubagentContinued === undefined ? {} : { onPromptAccepted: options.onSubagentContinued }),
        onState: options.onState,
        onDraft: options.onDraft,
        onStatus: options.onStatus,
        ...(options.onPending === undefined ? {} : { onPending: options.onPending }),
        ...(options.onJobHistoryChange === undefined ? {} : { onJobHistoryChange: options.onJobHistoryChange }),
      })
      this.pendingAdapters.set(prepared.handle, adapter)
      return adapter
    }
    const subagentHooks =
      subagent === undefined
        ? undefined
        : {
            readOnly: subagent.readOnly,
            ...(subagent.readOnly
              ? {}
              : {
                  prompt: async (text: string, images: readonly OutgoingImage[], delivery: 'queue' | 'steer') => {
                    await this.continueSubagent(subagent.sessionId, text, images, delivery)
                    // A settled activation is disposed by the host; the next
                    // prompt resumes a fresh live Agent, so the UI must rebind
                    // its event subscription instead of watching the old one.
                    if (this.agents.get(subagent.sessionId as SessionId) !== prepared.agent) {
                      options.onSubagentContinued?.()
                    }
                  },
                  selectModel: async (selection: ModelSelectionChoice) => {
                    await this.selectSubagentModel(subagent.sessionId, selection)
                  },
                  interrupt: () => this.interruptSubagent(subagent.sessionId),
                }),
          }
    const adapter = new SessionAdapter({
      ...options,
      agent: prepared.agent,
      owned: prepared.owned,
      ...(subagentHooks === undefined ? {} : { subagent: subagentHooks }),
      ...(this.tools === undefined ? {} : { tools: this.tools }),
      ...(this.sessionQuery === undefined ? {} : { sessionQuery: this.sessionQuery }),
      ...(this.tokenMeter === undefined ? {} : { tokenMeter: this.tokenMeter }),
      attachments: () => this.attachments,
      llm: () => this.llm,
      ...(this.defaultModel() === undefined ? {} : { defaultModel: this.defaultModel() }),
      onContent: () => {
        if (this.handle === prepared.handle && this.created.has(id)) this.used.add(id)
      },
    })
    this.pendingAdapters.set(prepared.handle, adapter)
    return adapter
  }

  private markCommittedContent(prepared: PreparedSession, adapter: SessionFeed | undefined): void {
    if (adapter === undefined || !adapter.hasContent) return
    const id = String(prepared.agent.id)
    if (this.created.has(id)) this.used.add(id)
  }

  /**
   * Remember that a created session already carries content. Reclaim already
   * keeps such sessions, and knowing that here avoids decompressing and
   * parsing the whole durable log synchronously on exit just to prove it.
   */
  markUsed(sessionId: string): void {
    if (this.created.has(sessionId)) this.used.add(sessionId)
  }

  defaultModel(): string | undefined {
    try {
      return this.agentDefaultModel?.currentSelection()?.model
    } catch {
      return undefined
    }
  }

  /**
   * Release the current binding without opening a replacement. A session with
   * unfinished work is parked (so a later prepare can claim it back); an idle
   * one is disposed, then reclaimed when this process created it.
   */
  async releaseCurrent(options: CommitOptions = {}): Promise<void> {
    const handle = this.handle
    const owned = this.owned
    this.handle = undefined
    this.owned = false
    this.snapshotCurrent = false
    if (handle !== undefined) this.pendingAdapters.delete(handle)
    if (handle === undefined || !owned) return
    if (options.park === true && !this.disposed) {
      this.parked.set(String(handle.agent.id), handle)
      return
    }
    const id = String(handle.agent.id)
    const release = (async (): Promise<void> => {
      try {
        // The parent handle is going away either way; a failed drain is worth a
        // diagnostic but must not keep the exit path alive.
        await this.drainSubagentsBestEffort(handle.agent)
        await handle.dispose()
      } finally {
        // Even a failed teardown gets a reclaim attempt: the lock probe decides
        // whether it is safe, and the caller still sees the dispose error.
        await this.reclaimUnused(id)
      }
    })()
    this.trackRelease(release)
    await release
  }

  async closeCurrent(): Promise<void> {
    await this.releaseCurrent()
  }

  private trackRelease(release: Promise<void>): void {
    this.releases.add(release)
    void release.then(
      () => {
        this.releases.delete(release)
      },
      () => {
        this.releases.delete(release)
      },
    )
  }

  private async disposeLateHandle(handle: AgentHandle): Promise<void> {
    try {
      await handle.dispose()
    } catch (error) {
      console.warn(`[dsh-jing-tui] could not release session ${String(handle.agent.id)}: ${errorMessage(error)}`)
    }
  }

  private async disposeOne(handle: AgentHandle): Promise<void> {
    this.outstanding.delete(handle)
    try {
      // Best effort: one handle that fails to dispose must not strand the rest.
      await this.drainSubagentsBestEffort(handle.agent)
      await handle.dispose()
    } catch (error) {
      console.warn(`[dsh-jing-tui] could not release session ${String(handle.agent.id)}: ${errorMessage(error)}`)
    } finally {
      await this.reclaimUnused(String(handle.agent.id))
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.disposePromise ??= this.runDispose()
    return this.disposePromise
  }

  private async runDispose(): Promise<void> {
    this.pendingAdapters.clear()
    this.cancelAllAttachments()
    const current = this.handle
    const currentOwned = this.owned
    this.handle = undefined
    this.owned = false
    this.snapshotCurrent = false
    const parked = [...this.parked.values()]
    this.parked.clear()
    const outstanding = [...this.outstanding]
    this.outstanding.clear()
    if (current !== undefined && currentOwned) {
      const id = String(current.agent.id)
      const release = (async (): Promise<void> => {
        try {
          await this.drainSubagentsBestEffort(current.agent)
          await current.dispose()
        } finally {
          await this.reclaimUnused(id)
        }
      })()
      this.trackRelease(release)
      try {
        await release
      } catch (error) {
        console.warn(`[dsh-jing-tui] could not close the current session: ${errorMessage(error)}`)
      }
    }
    for (const handle of parked) {
      await this.disposeOne(handle)
    }
    for (const handle of outstanding) {
      if (handle === current) continue
      await this.disposeOne(handle)
    }
    // Wait for releases already started by rollback/releaseCurrent, and for
    // attachment tasks to observe cancellation, before the final reclaim sweep.
    await Promise.allSettled([...this.releases])
    await Promise.allSettled([...this.attachTasks])
    // Anything still marked as created either failed to dispose or was left
    // behind by an earlier path; one best-effort sweep gives it another chance.
    for (const sessionId of [...this.created]) {
      await this.reclaimUnused(sessionId)
    }
  }

  /** Cancel one pending/in-flight workspace attach before its session settles. */
  private cancelAttach(sessionId: string): void {
    const token = this.attachTokens.get(sessionId)
    if (token !== undefined) {
      token.controller.abort()
      this.attachTokens.delete(sessionId)
    }
    this.pendingAttach.delete(sessionId)
  }

  private cancelAllAttachments(): void {
    for (const token of this.attachTokens.values()) token.controller.abort()
    this.attachTokens.clear()
    this.pendingAttach.clear()
  }

  /**
   * Account a created session in its workspace in the background. A hang in
   * registry resolution or attach never blocks prepare/commit/shutdown; each
   * attempt is bounded by `attachTimeoutMs` and invalidated by cancellation,
   * rollback, reclaim or host disposal.
   */
  private scheduleAttach(sessionId: string, cwd: string): void {
    if (this.disposed || !this.created.has(sessionId)) return
    const registry = this.workspaceRegistry
    if (registry === undefined) {
      this.pendingAttach.set(sessionId, cwd)
      return
    }
    const previous = this.attachTokens.get(sessionId)
    if (previous !== undefined) {
      previous.controller.abort()
      this.attachTokens.delete(sessionId)
    }
    const token: AttachToken = { controller: new AbortController() }
    this.attachTokens.set(sessionId, token)
    const timeout = setTimeout(() => {
      if (this.attachTokens.get(sessionId) === token) token.controller.abort()
    }, this.attachTimeoutMs)
    timeout.unref?.()
    let task!: Promise<void>
    task = this.runAttach(sessionId, cwd, token).finally(() => {
      clearTimeout(timeout)
      this.attachTasks.delete(task)
      if (this.attachTokens.get(sessionId) === token) this.attachTokens.delete(sessionId)
    })
    this.attachTasks.add(task)
  }

  private async runAttach(sessionId: string, cwd: string, token: AttachToken): Promise<void> {
    const alive = (): boolean =>
      !this.disposed &&
      !token.controller.signal.aborted &&
      this.attachTokens.get(sessionId) === token &&
      this.created.has(sessionId)
    try {
      const registry = this.workspaceRegistry
      if (registry === undefined) {
        if (alive()) this.pendingAttach.set(sessionId, cwd)
        return
      }
      if (!alive()) return
      let workspace: WorkspaceEntityLike | undefined
      try {
        workspace = await raceAbort(registry.resolveByPath(cwd), token.controller.signal)
      } catch (error) {
        if (alive()) this.attachWarnings.push(errorMessage(error))
        return
      }
      if (!alive() || workspace === undefined) return
      if (this.attached.has(sessionId)) return
      const attaching = Promise.resolve().then(() => workspace.attachSession(sessionId))
      try {
        await raceAbort(attaching, token.controller.signal)
      } catch (error) {
        if (alive()) {
          this.attachWarnings.push(errorMessage(error))
          return
        }
        // A timed-out or cancelled attach may still complete later: remove the
        // ghost membership instead of letting a disposed session reappear.
        void attaching.then(
          () => {
            const current = this.attachTokens.get(sessionId)
            if (current !== undefined && current !== token && !this.disposed && this.created.has(sessionId)) {
              return undefined
            }
            return this.detachWorkspace(sessionId, workspace)
          },
          () => {},
        )
        return
      }
      // Re-check after await and before publishing the membership.
      if (!alive()) {
        await this.detachWorkspace(sessionId, workspace)
        return
      }
      this.attached.set(sessionId, workspace)
    } catch (error) {
      if (alive()) this.attachWarnings.push(errorMessage(error))
    }
  }

  /**
   * Retry attachments queued before the workspace service arrived and wait for
   * the active background attempts to settle. Bounded by each attempt's timeout;
   * returns the last failure for an explicit caller to surface.
   */
  async flushPendingAttachments(): Promise<string | undefined> {
    if (this.disposed) return undefined
    const registry = this.workspaceRegistry
    if (registry !== undefined && this.pendingAttach.size > 0) {
      for (const [sessionId, cwd] of [...this.pendingAttach]) {
        this.pendingAttach.delete(sessionId)
        if (this.created.has(sessionId)) this.scheduleAttach(sessionId, cwd)
      }
    }
    if (this.attachTasks.size > 0) await Promise.allSettled([...this.attachTasks])
    const warnings = this.attachWarnings.splice(0)
    return warnings.at(-1)
  }

  /** Remove one workspace membership; a failure only leaves a diagnostic. */
  private async detachWorkspace(sessionId: string, workspace: WorkspaceEntityLike): Promise<void> {
    try {
      await workspace.detachSession(sessionId)
    } catch (error) {
      console.warn(`[dsh-jing-tui] could not detach reclaimed session ${sessionId}: ${errorMessage(error)}`)
    }
  }

  /** Remove one attached session from its workspace; a failure only leaves a diagnostic. */
  private async detachAttached(sessionId: string): Promise<void> {
    const workspace = this.attached.get(sessionId)
    this.attached.delete(sessionId)
    if (workspace === undefined) return
    await this.detachWorkspace(sessionId, workspace)
  }

  /**
   * Reclaim a session this process created once its write handle is gone.
   * The handle must be disposed first: the reclaim scan probes the writer lock.
   * A failure is logged and never fails the caller.
   */
  private async reclaimUnused(sessionId: string): Promise<void> {
    // One attempt per created session: a failed attempt is reported and left
    // to `npm run prune` rather than retried on every later teardown.
    if (!this.created.delete(sessionId)) return
    this.cancelAttach(sessionId)
    const used = this.used.delete(sessionId)
    const reclaim = this.reclaim
    if (reclaim === undefined || used) {
      // The log stays on disk, so its workspace accounting stays too.
      this.attached.delete(sessionId)
      return
    }
    try {
      const result = await reclaim(sessionId)
      if (result.status === 'removed') {
        await this.detachAttached(sessionId)
        return
      }
      // Kept or failed: the session still exists, so the membership is valid.
      this.attached.delete(sessionId)
      if (result.status === 'failed') {
        console.warn(`[dsh-jing-tui] could not reclaim unused session ${sessionId}: ${result.reason ?? 'failed'}`)
      }
    } catch (error) {
      // The log may remain; keep the accounting rather than risk a missing row.
      this.attached.delete(sessionId)
      console.warn(`[dsh-jing-tui] could not reclaim unused session ${sessionId}: ${errorMessage(error)}`)
    }
  }

  /** Resolve the deployment default; a missing or broken catalog means no preset setup. */
  private async defaultPresetId(warnings: SessionWarning[]): Promise<string | undefined> {
    const presets = this.agentPresets
    if (presets === undefined) return undefined
    // A jing-tui default wins when it still resolves to a usable definition;
    // otherwise fall back to the deployment default.
    const preferred = this.defaults?.preset()
    if (preferred !== undefined && (await this.presetUsable(preferred))) return preferred
    try {
      const row = await presets.resolve()
      if (row.broken !== undefined) {
        this.warnPreset(warnings, { key: 'notice.preset.unavailable', params: { reason: row.broken } })
        return undefined
      }
      return row.id
    } catch (error) {
      this.warnPreset(warnings, { key: 'notice.preset.unavailable', params: { reason: errorMessage(error) } })
      return undefined
    }
  }

  private warnPreset(
    warnings: SessionWarning[],
    warning: { readonly key: NoticeMessageKey; readonly params?: Readonly<Record<string, string | number>> },
  ): void {
    if (warnings.some((row) => row.kind === 'preset')) return
    warnings.push({
      kind: 'preset',
      key: warning.key,
      ...(warning.params === undefined ? {} : { params: warning.params }),
    })
  }

  /** Prefer the id recorded by the session log; fall back to the default. */
  private async presetForResume(sessionId: string, warnings: SessionWarning[]): Promise<string | undefined> {
    if (this.agentPresets === undefined) return undefined
    const recorded = (await this.cachedPreset(sessionId)) ?? (await this.observedPreset(sessionId))
    return this.applyRecordedPreset(recorded, warnings)
  }

  /** Apply a recorded preset or produce the existing one-shot fallback warning. */
  private async applyRecordedPreset(
    recorded: string | undefined,
    warnings: SessionWarning[],
  ): Promise<string | undefined> {
    if (recorded !== undefined && (await this.presetUsable(recorded))) return recorded
    const fallback = await this.defaultPresetId(warnings)
    if (recorded !== undefined && fallback !== undefined) {
      this.warnPreset(warnings, { key: 'notice.preset.fallback', params: { id: recorded, fallback } })
    }
    return fallback
  }

  /**
   * Resolve the preset after the resumed session has been entered and published
   * by the agent factory but before the agent itself is announced. The exact
   * observation then reads the live session projections without a cold log read,
   * so resume stays exact without paying for a second full decode.
   */
  private presetSetupForResume(sessionId: string, warnings: SessionWarning[]): AgentSetup | undefined {
    const presets = this.agentPresets
    if (presets === undefined) return undefined
    return async (agentCtx, agent) => {
      let recorded: string | undefined
      let exact = false
      if (agent !== undefined && presets.presetForSession !== undefined) {
        try {
          const value = presets.presetForSession(agent.session)
          if (value !== undefined) {
            recorded = typeof value === 'string' && value !== '' ? value : undefined
            exact = true
          }
        } catch {
          exact = false
        }
      }
      if (!exact) recorded = await this.observedPreset(sessionId)
      const presetId = await this.applyRecordedPreset(recorded, warnings)
      if (presetId !== undefined) await presets.mount(agentCtx, presetId)
    }
  }

  /**
   * Read the composed preset from one exact session cut without replaying the
   * log into a new Session. The `agentPreset` projection starts at the header
   * value and advances on every `agent-preset/selected`, so a session that
   * never switched presets still resumes under the preset it was created with.
   */
  private async observedPreset(sessionId: string): Promise<string | undefined> {
    const sessionQuery = this.sessionQuery
    if (sessionQuery === undefined) return undefined
    let observation: SessionObservation
    try {
      observation = await sessionQuery.observeSession(sessionId as SessionId, { projectionMode: 'all' })
    } catch {
      // A log that cannot be read still resumes with the default preset.
      return undefined
    }
    try {
      const values = observation.projections?.values as Record<string, unknown> | undefined
      return presetValue(values?.agentPreset)
    } finally {
      observation[Symbol.dispose]()
    }
  }

  /**
   * Resolve the recorded preset from the projection cache only when the
   * backend proves the row covers the whole stored log. The cache is a fold
   * shortcut, never an authority: without a comparable event count (or when
   * the row is absent, stale, or unreadable) the exact observation fallback
   * runs. The creation-time header preset is never used as an answer because
   * later `agent-preset/selected` events can change it.
   */
  private async cachedPreset(
    sessionId: string,
    preloaded?: { readonly snapshot: SessionPersistenceSnapshotLike | undefined },
  ): Promise<string | undefined> {
    let snapshot: SessionPersistenceSnapshotLike | undefined
    if (preloaded !== undefined) {
      snapshot = preloaded.snapshot
    } else {
      const persistence = this.sessionPersistence
      if (persistence?.stat === undefined) return undefined
      try {
        snapshot = await persistence.stat(sessionId)
      } catch {
        return undefined
      }
    }
    if (snapshot === undefined) return undefined
    const eventCount = snapshot.eventCount
    if (typeof eventCount !== 'number' || !Number.isInteger(eventCount) || eventCount < 0) return undefined
    const cache = this.sessionProjectionCache
    if (cache === undefined) return undefined
    let block: ProjectionSnapshotLike | undefined
    try {
      block = cache.cachedSnapshot(snapshot.header as unknown as SessionHeader)
    } catch {
      return undefined
    }
    const cached = presetValue(block?.values.agentPreset)
    if (cached === undefined || typeof block?.asOfSeq !== 'number') return undefined
    if (block.asOfSeq < eventCount - 1) return undefined
    return cached
  }

  /** A recorded preset only resumes when it is still defined and composable. */
  private async presetUsable(id: string): Promise<boolean> {
    const presets = this.agentPresets
    if (presets === undefined) return false
    try {
      const row = await presets.resolve(id)
      return row.broken === undefined
    } catch {
      return false
    }
  }

  private presetSetup(presetId: string | undefined): AgentSetup | undefined {
    const presets = this.agentPresets
    if (presets === undefined || presetId === undefined) return undefined
    return async (agentCtx) => {
      await presets.mount(agentCtx, presetId)
    }
  }

  private agentOptions(): AgentOptions | undefined {
    try {
      const selection = this.agentDefaultModel?.currentSelection()
      if (selection === undefined) return undefined
      return {
        ...(selection.provider === undefined ? {} : { provider: selection.provider }),
        ...(selection.model === undefined ? {} : { model: selection.model }),
        ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
      }
    } catch {
      return undefined
    }
  }
}

/** Backwards-compatible name for callers/tests written before the SessionHost boundary. */
export { DshSessionHost as DshRuntime }
export type { DshSessionHostOptions as DshRuntimeOptions }

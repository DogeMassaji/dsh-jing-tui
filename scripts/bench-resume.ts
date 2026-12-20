import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { stripTerminalSequences, TuiAltScreen } from '@earendil-works/pi-tui'
import { type AgentRegistryLike, DshRuntime } from '../src/adapters/dsh/session-host.js'
import type {
  AgentPresetSummary,
  AgentPresetsLike,
  SessionPersistenceLike,
  SessionProjectionCacheLike,
} from '../src/core/ports/services.js'
import { applySessionEvents, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import type { TranscriptState } from '../src/core/transcript/types.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { App } from '../src/app/tui-app.js'
import { createTheme } from '../src/ui/theme.js'
import { TranscriptView } from '../src/ui/transcript-view.js'
import { FakeAgent } from '../test/fake-dsh.js'
import { FakeTerminal } from '../test/fake-terminal.js'

const i18n = new I18n(en)
const theme = createTheme('256color')

export interface ParsedSessionLog {
  header: Record<string, unknown>
  events: SessionEvent[]
}

export interface ComponentBenchmark {
  events: number
  entries: number
  chunkSize: number
  width: number
  foldMs: number
  fullRenderMs: number
  fullRenderLines: number
  progressiveMs: number
  progressiveFirstFrameMs: number
  progressiveFrames: number
  progressiveMaxRenderMs: number
  progressiveRenderedBlocks: number
  progressiveReusedBlocks: number
}

export interface SwitchTimeline {
  events: number
  chunkSize: number
  firstFrameMs: number | null
  inputMs: number | null
  fullHistoryMs: number | null
  frames: number
  observations: number
  fullLogObservations: number
  firstMarker: string
  lastMarker: string
}

/** Parse the JSONL text of a v4 session log: one header line followed by events. */
export function parseSessionLog(text: string): ParsedSessionLog {
  const lines = text.split(/\r?\n/u).filter((line) => line.trim() !== '')
  if (lines.length === 0) throw new Error('session log is empty')
  const header = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>
  const events = lines.slice(1).map((line) => JSON.parse(line) as SessionEvent)
  return { header, events }
}

/** Read a plain or zstd-compressed JSONL session log into events. */
export function readSessionEvents(path: string): ParsedSessionLog {
  const raw = readFileSync(path)
  const text = path.endsWith('.zstd') ? zstdDecompressSync(raw).toString('utf8') : raw.toString('utf8')
  return parseSessionLog(text)
}

export function measureComponents(
  events: readonly SessionEvent[],
  options: { chunkSize?: number; width?: number } = {},
): ComponentBenchmark {
  const chunkSize = Math.max(1, Math.floor(options.chunkSize ?? 200))
  const width = options.width ?? 120

  let started = performance.now()
  const fullState = applySessionEvents(emptyTranscriptState(), events)
  const foldMs = performance.now() - started

  const fullView = new TranscriptView(i18n, theme)
  fullView.reset()
  fullView.setState(fullState, undefined)
  started = performance.now()
  const fullLines = fullView.render(width)
  const fullRenderMs = performance.now() - started

  const view = new TranscriptView(i18n, theme)
  let state: TranscriptState = emptyTranscriptState()
  view.reset()
  view.setState(state, undefined)
  view.render(width)
  started = performance.now()
  let firstFrameMs = 0
  let maxRenderMs = 0
  let frames = 0
  for (let index = 0; index < events.length; index += chunkSize) {
    state = applySessionEvents(state, events.slice(index, index + chunkSize))
    view.setState(state, undefined)
    const renderStarted = performance.now()
    view.render(width)
    const renderMs = performance.now() - renderStarted
    if (renderMs > maxRenderMs) maxRenderMs = renderMs
    if (frames === 0) firstFrameMs = performance.now() - started
    frames += 1
  }
  const progressiveMs = performance.now() - started

  return {
    events: events.length,
    entries: fullState.entries.length,
    chunkSize,
    width,
    foldMs,
    fullRenderMs,
    fullRenderLines: fullLines.length,
    progressiveMs,
    progressiveFirstFrameMs: firstFrameMs,
    progressiveFrames: frames,
    progressiveMaxRenderMs: maxRenderMs,
    progressiveRenderedBlocks: view.renderStats.renderedBlocks,
    progressiveReusedBlocks: view.renderStats.reusedBlocks,
  }
}

function markerCandidates(state: TranscriptState): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  for (const entry of state.entries) {
    if (entry.kind !== 'user' && entry.kind !== 'assistant') continue
    const words = entry.text.match(/[\p{L}\p{N}]{4,}/gu) ?? []
    for (const word of words) {
      const marker = word.slice(0, 16)
      if (marker.length < 4 || seen.has(marker)) continue
      seen.add(marker)
      found.push(marker)
      break
    }
  }
  return found
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Switch from a one-message session to `events` through the real App and
 * record when the terminal first shows the target, when the switch settles,
 * and when the final target history is painted.
 */
export async function measureSwitchTimeline(
  events: readonly SessionEvent[],
  options: { chunkSize?: number } = {},
): Promise<SwitchTimeline> {
  const chunkSize = Math.max(1, Math.floor(options.chunkSize ?? 200))
  const oldId = 'bench-old'
  const targetId = 'bench-target'
  const oldEvents: SessionEvent[] = [
    {
      type: 'user/message',
      seq: 0,
      time: 1,
      data: {
        id: 'old-user',
        role: 'user',
        content: [{ type: 'text', text: 'old session only marker' }],
        source: { kind: 'user' },
      },
    } as unknown as SessionEvent,
  ]

  let observations = 0
  let fullLogObservations = 0
  const sessionQuery = {
    observeSession: async (id: string, observationOptions?: { projectionMode?: string }) => {
      observations += 1
      const mode = observationOptions?.projectionMode
      if (mode === 'all') fullLogObservations += 1
      const list = id === targetId ? events : oldEvents
      const lastSeq = list.at(-1)?.seq ?? -1
      const observation = {
        source: 'live' as const,
        header: { id, version: 4, createdAt: 1, cwd: '/tmp/project', isSeeded: false, agentPreset: 'standard' },
        inheritedEventCount: 0,
        events: list,
        cursor: lastSeq,
        ...(mode === 'all'
          ? { projections: { asOfSeq: lastSeq, values: { title: 'bench', agentPreset: 'standard' } } }
          : {}),
        retain() {
          return observation
        },
        [Symbol.dispose]: () => {},
      }
      return observation
    },
    listSessions: async () => [],
  } as unknown as SessionQueryEngine

  let current: FakeAgent | undefined
  const registry: AgentRegistryLike = {
    create: async (createOptions) => {
      const agent = new FakeAgent(String(createOptions.sessionId), 'standard')
      agent.session.header.cwd = '/tmp/project'
      current = agent
      await createOptions.setup?.(agent.ctx as never, agent.asAgent())
      return { agent: agent.asAgent(), dispose: async () => {} }
    },
    resume: async (resumeOptions) => {
      const id = String(resumeOptions.resumeSessionId)
      const agent = new FakeAgent(id, 'standard')
      agent.session.header.cwd = '/tmp/project'
      current = agent
      await resumeOptions.setup?.(agent.ctx as never, agent.asAgent())
      return { agent: agent.asAgent(), dispose: async () => {} }
    },
    get: (id): Agent | undefined => (current?.id === String(id) ? current.asAgent() : undefined),
  }

  const presetRow: AgentPresetSummary = { id: 'standard' }
  const agentPresets: AgentPresetsLike = {
    available: true,
    list: async () => [presetRow],
    resolve: async (id) => ({ id: id ?? 'standard' }),
    select: async (_agent, id) => id,
    mount: async (_ctx, id) => id,
    defaultId: async () => 'standard',
    diagnostics: async () => [],
  }

  const lastSeq = events.at(-1)?.seq ?? -1
  const headerFor = (id: string): SessionHeader => ({
    version: 4 as SessionHeader['version'],
    id: id as SessionHeader['id'],
    createdAt: 1,
    cwd: '/tmp/project',
    isSeeded: false,
    agentPreset: 'standard',
  })
  // Mirror the shipped JSONL backend's lightweight snapshot: it carries the
  // header, revision and byte size, but no event count.
  const sessionPersistence: SessionPersistenceLike = {
    stat: async (id) => ({
      header: headerFor(String(id)),
      revision: 'bench',
    }),
    list: async () => [],
  }
  const sessionProjectionCache: SessionProjectionCacheLike = {
    cachedSnapshot: () => ({
      asOfSeq: lastSeq,
      values: { title: 'bench', agentPreset: 'standard' },
    }),
    cachedPredecessorTitle: () => undefined,
  }

  const terminal = new FakeTerminal()
  terminal.columns = 120
  terminal.rows = 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery,
    agentPresets,
    sessionPersistence,
    sessionProjectionCache,
    cwd: '/tmp/project',
  })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n,
    theme,
    loadChunkSize: chunkSize,
    onExit: () => {},
  })

  const frames: Array<{ at: number; screen: string }> = []
  const tuiInternal = tui as unknown as { doRender?: () => void }
  if (typeof tuiInternal.doRender !== 'function') throw new Error('pi-tui renderer has no doRender hook')
  const originalDoRender = tuiInternal.doRender.bind(tui)
  tuiInternal.doRender = () => {
    originalDoRender()
    frames.push({
      at: performance.now(),
      screen: stripTerminalSequences(tui.getScreenLines().join('\n')),
    })
  }

  await app.start(oldId)
  await sleep(5)
  tui.renderNow(true)
  const oldScreen = stripTerminalSequences(tui.getScreenLines().join('\n'))
  const targetState = applySessionEvents(emptyTranscriptState(), events)
  const markers = markerCandidates(targetState).filter((candidate) => !oldScreen.includes(candidate))
  const firstMarker = markers[0]
  const lastMarker = markers.at(-1)
  if (firstMarker === undefined || lastMarker === undefined) {
    await app.quit(0)
    throw new Error('could not find a target marker that is absent from the old session screen')
  }

  frames.length = 0
  observations = 0
  fullLogObservations = 0
  const startedAt = performance.now()
  let inputMs: number | null = null
  const switchSession = (app as unknown as { switchSession(sessionId?: string): Promise<void> }).switchSession.bind(app)
  const switching = switchSession(targetId)
  switching.then(
    () => {
      inputMs = performance.now() - startedAt
    },
    () => {},
  )
  try {
    await switching
  } catch (error) {
    await app.quit(0)
    throw error
  }
  const deadline = Date.now() + 3_000
  while (!frames.some((frame) => frame.screen.includes(lastMarker)) && Date.now() < deadline) {
    await sleep(5)
  }
  if (!frames.some((frame) => frame.screen.includes(lastMarker))) tui.renderNow(true)

  const firstFrame = frames.find((frame) => markers.some((marker) => frame.screen.includes(marker)))
  const fullFrame = frames.find((frame) => frame.screen.includes(lastMarker))
  const timeline: SwitchTimeline = {
    events: events.length,
    chunkSize,
    firstFrameMs: firstFrame === undefined ? null : firstFrame.at - startedAt,
    inputMs,
    fullHistoryMs: fullFrame === undefined ? null : fullFrame.at - startedAt,
    frames: frames.length,
    observations,
    fullLogObservations,
    firstMarker,
    lastMarker,
  }
  await app.quit(0)
  return timeline
}

async function main(): Promise<void> {
  const path = process.argv[2] ?? process.env.BENCH_SESSION_LOG
  if (path === undefined || path === '') {
    process.stderr.write('usage: tsx scripts/bench-resume.ts <session.v4.jsonl[.zstd]>\n')
    process.exitCode = 2
    return
  }
  const { header, events } = readSessionEvents(path)
  const components = measureComponents(events)
  const switchTimeline = await measureSwitchTimeline(events)
  process.stdout.write(
    `${JSON.stringify(
      {
        file: basename(path),
        sessionId: header.id,
        events: events.length,
        components,
        switch: switchTimeline,
      },
      null,
      2,
    )}\n`,
  )
}

const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  await main()
}

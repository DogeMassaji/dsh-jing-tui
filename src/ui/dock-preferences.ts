import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { DockPanel } from '../dsh/dock-controller.js'

export interface DockPreferences {
  expanded: boolean
  width: number
  panel: DockPanel
}

export interface PreferencesStore {
  load(): DockPreferences
  save(preferences: DockPreferences): void
}

export const DEFAULT_DOCK_PREFERENCES: DockPreferences = {
  expanded: false,
  width: 32,
  panel: 'workspace',
}

const PANELS = new Set<DockPanel>(['workspace', 'subagents', 'jobs', 'todo'])

export function sanitizePreferences(value: unknown): DockPreferences {
  if (typeof value !== 'object' || value === null) return { ...DEFAULT_DOCK_PREFERENCES }
  const record = value as Record<string, unknown>
  const width = typeof record.width === 'number' && Number.isFinite(record.width)
    ? Math.max(24, Math.min(60, Math.floor(record.width)))
    : DEFAULT_DOCK_PREFERENCES.width
  return {
    expanded: typeof record.expanded === 'boolean' ? record.expanded : DEFAULT_DOCK_PREFERENCES.expanded,
    width,
    panel: PANELS.has(record.panel as DockPanel) ? (record.panel as DockPanel) : DEFAULT_DOCK_PREFERENCES.panel,
  }
}

export class MemoryPreferencesStore implements PreferencesStore {
  private value: DockPreferences

  constructor(initial: Partial<DockPreferences> = {}) {
    this.value = sanitizePreferences({ ...DEFAULT_DOCK_PREFERENCES, ...initial })
  }

  load(): DockPreferences {
    return { ...this.value }
  }

  save(preferences: DockPreferences): void {
    this.value = sanitizePreferences(preferences)
  }
}

/** Persists Dock state under `$DSH_HOME/storages/dsh-jing-tui/ui.json`. */
export class FilePreferencesStore implements PreferencesStore {
  private readonly path: string

  constructor(path = defaultPreferencesPath()) {
    this.path = path
  }

  load(): DockPreferences {
    try {
      const raw = readFileSync(this.path, 'utf8')
      return sanitizePreferences(JSON.parse(raw))
    } catch {
      return { ...DEFAULT_DOCK_PREFERENCES }
    }
  }

  save(preferences: DockPreferences): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      const temporary = `${this.path}.${process.pid}.tmp`
      writeFileSync(temporary, `${JSON.stringify(sanitizePreferences(preferences), null, 2)}\n`, {
        mode: 0o600,
      })
      renameSync(temporary, this.path)
    } catch {
      // UI preferences are best-effort and must never break the TUI.
    }
  }
}

export function defaultPreferencesPath(): string {
  const root = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(root, 'storages', 'dsh-jing-tui', 'ui.json')
}

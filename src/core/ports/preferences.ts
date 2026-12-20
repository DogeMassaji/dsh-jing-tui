/** Persisted preferences store port implemented by the platform adapter. */
import type { GlobalDefaults, GlobalSettings } from '../preferences/settings.js'

export type {
  GlobalDefaults,
  GlobalSettings,
  SendWhileRunning,
  SettingsKey,
  StepsViewSetting,
  ToggleSetting,
} from '../preferences/settings.js'

/** Behavioural contract of the JSON defaults store; IO stays in adapters/platform. */
export interface PreferencesStore {
  load(): GlobalDefaults
  preset(): string
  permission(): string
  settings(): GlobalSettings
  setPreset(id: string): void
  setPermission(id: string): void
  setSettings(next: Partial<GlobalSettings>): void
  resumeHistory(): string[]
  setResumeHistory(ids: readonly string[]): void
}

export type DefaultsStorePort = PreferencesStore

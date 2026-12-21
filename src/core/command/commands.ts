export interface CommandItem {
  name: string
  description: string
  /** Placeholder for the command's free-form input, shown while it is empty. */
  inputHint?: string
}

/** One row the UI may render in a picker opened by a command. */
export interface CommandChoiceItem {
  id: string
  label: string
  description?: string
  /** Rendered muted; the cursor may rest on it, but enter never selects it. */
  disabled?: boolean
  /** Marks the value currently in effect (leading `·`). */
  active?: boolean
  /** Marks the persisted default for future sessions (`(default)`). */
  default?: boolean
}

/** A command's request to render a picker and resolve the chosen id. */
export interface CommandChoice {
  title: string
  hint: string
  items: readonly CommandChoiceItem[]
  /** Shown when `items` is empty; defaults to the picker's built-in message. */
  emptyText?: string
  /** shift+enter: persist a default; false rejects it (marker stays put). */
  onDefault?: (id: string) => boolean
  /** Item id the picker's cursor starts on; defaults to the first row. */
  initialId?: string
  /** Hide the filter input for simple confirmations. Defaults to true. */
  searchable?: boolean
}

export interface ParsedSlashCommand {
  name: string
  rawInput: string
}

const LOCAL = new Set([
  'new',
  'resume',
  'compact',
  'help',
  'quit',
  'model',
  'provider',
  'login',
  'logout',
  'effort',
  'rename',
  'preset',
  'permission',
  'settings',
  'bg',
  'tree',
  'fork',
  'jobs',
  'team',
  'subagents',
  'parent',
])

export function parseSlashCommand(line: string): ParsedSlashCommand | undefined {
  const match = /^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/u.exec(line.trim())
  if (match === null) return undefined
  return { name: match[1].toLowerCase(), rawInput: match[2] ?? '' }
}

export function localCommand(name: string): boolean {
  return LOCAL.has(name)
}

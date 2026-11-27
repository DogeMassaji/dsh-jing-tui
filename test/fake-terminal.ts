import type { ProgramStatus, Terminal } from '@earendil-works/pi-tui'

/** Minimal in-memory Terminal used by integration tests and fake renderers. */
export class FakeTerminal implements Terminal {
  columns = 80
  rows = 24
  readonly writes: string[] = []
  readonly kittyProtocolActive = false
  started = false
  stopped = false
  onInput: ((data: string) => void) | undefined
  onResize: (() => void) | undefined
  title = ''
  progress = false
  programStatus: ProgramStatus | undefined

  start(onInput: (data: string) => void, onResize: () => void): void {
    this.started = true
    this.onInput = onInput
    this.onResize = onResize
  }

  stop(): void {
    this.stopped = true
  }

  async drainInput(): Promise<void> {}

  write(data: string): void {
    this.writes.push(data)
  }

  get output(): string {
    return this.writes.join('')
  }

  input(data: string): void {
    this.onInput?.(data)
  }

  resize(columns: number, rows: number): void {
    this.columns = columns
    this.rows = rows
    this.onResize?.()
  }

  moveBy(_lines: number): void {}
  hideCursor(): void {}
  showCursor(): void {}
  clearLine(): void {}
  clearFromCursor(): void {}
  clearScreen(): void {}
  setTitle(title: string): void {
    this.title = title
  }

  setProgress(active: boolean): void {
    this.progress = active
  }

  setProgramStatus(status: ProgramStatus): void {
    this.programStatus = status
  }
}

export type NoticeLevel = 'info' | 'warn' | 'error'

/** Sink that records local notices and command output in the shell. */
export interface NoticeSink {
  notice(level: NoticeLevel, messageKey: string, params?: Readonly<Record<string, string | number>>): void
  output(text: string): void
}

/**
 * Single entry point for controller-side notices and command output.
 *
 * Controllers never reach into the shell's transcript state directly; they
 * call this service and the shell decides where the local row lands. A broken
 * sink must not break a running flow, so sink errors are isolated.
 */
export class NoticeService {
  constructor(private readonly sink: NoticeSink) {}

  info(messageKey: string, params?: Readonly<Record<string, string | number>>): void {
    this.emit('info', messageKey, params)
  }

  warn(messageKey: string, params?: Readonly<Record<string, string | number>>): void {
    this.emit('warn', messageKey, params)
  }

  error(messageKey: string, params?: Readonly<Record<string, string | number>>): void {
    this.emit('error', messageKey, params)
  }

  notice(level: NoticeLevel, messageKey: string, params?: Readonly<Record<string, string | number>>): void {
    this.emit(level, messageKey, params)
  }

  output(text: string): void {
    try {
      this.sink.output(text)
    } catch {
      // Output presentation failure never breaks command execution.
    }
  }

  private emit(level: NoticeLevel, messageKey: string, params?: Readonly<Record<string, string | number>>): void {
    try {
      this.sink.notice(level, messageKey, params)
    } catch {
      // Notice presentation failure never breaks controller flows.
    }
  }
}

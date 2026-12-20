/** Structured command gateway port shared by the UI router and DSH adapter. */

/** One user-invocable skill offered by the live agent's skill catalog. */
export interface GatewaySkill {
  readonly name: string
  readonly description: string
}

/** Structured outcome of one remote command execution. */
export type RemoteCommandResult =
  | { readonly kind: 'success'; readonly text?: string }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'unknown' }
  | { readonly kind: 'notRegistered' }

/** Minimal remote command descriptor; the DSH adapter maps its full type onto this. */
export interface CommandDescriptorLike {
  readonly name: string
  readonly description: string
  readonly inputHint?: string
  readonly input?: { readonly hint?: string }
  readonly source?: string
}

/** Narrow face of a command gateway used by controllers and tests. */
export interface CommandGateway {
  descriptors(): readonly CommandDescriptorLike[]
  handles(line: string): boolean
  execute(line: string, signal: AbortSignal): Promise<RemoteCommandResult>
  skills(): Promise<readonly GatewaySkill[]>
}

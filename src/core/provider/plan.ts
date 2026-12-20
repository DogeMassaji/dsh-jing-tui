/**
 * Pure Provider plan model and the gateway contract.
 *
 * A plan describes the desired settings and credential operations without
 * carrying any previously stored secret value. The DSH provider gateway owns
 * the transaction: reading old secrets, writing/rolling them back and mutating
 * settings stay inside the adapter.
 */
import type { AppError } from '../errors.js'
import type { AuthorizationInteractionLike, CredentialInfoLike, DeepSeekClientMetadataLike } from '../ports/services.js'
import type {
  ProviderAuthorizationOutcome,
  ProviderCredentialOutcome,
  ProviderDescribeContext,
  ProviderDiscoveryOutcome,
  ProviderDiscoveryRequest,
  ProviderHostEvent,
  ProviderSettingsOp,
  ProviderSnapshot,
} from './admin.js'

export type ProviderPlanKind = 'add' | 'edit' | 'delete' | 'reset'

export interface ProviderPlanSettings {
  readonly ns: string
  /** Revision observed when the wizard built the plan; conflicts never retry. */
  readonly expectedRevision: number
  readonly ops: readonly ProviderSettingsOp[]
}

/**
 * One credential mutation requested by a plan. Only a newly typed draft value
 * may travel with an `ensure`/`replace` op; old values never enter a plan.
 */
export type ProviderCredentialOp =
  | {
      readonly op: 'ensure'
      readonly ref: string
      readonly value: string
      /** Another route resolves this same reference, so rollback must not delete it. */
      readonly shared: boolean
    }
  | {
      readonly op: 'replace'
      readonly ref: string
      readonly value: string
      readonly shared: boolean
    }
  | { readonly op: 'remove'; readonly ref: string; readonly shared: boolean }
  | { readonly op: 'deleteRecord'; readonly key: string }

export type ProviderPlanWarningCode =
  'credentialMaybeChanged' | 'credentialCleanupFailed' | 'credentialReadFailed' | 'rollbackFailed'

export interface ProviderPlanWarning {
  readonly code: ProviderPlanWarningCode
  readonly ref?: string
  readonly key?: string
  readonly detail?: string
}

export interface ProviderPlanReviewRow {
  readonly labelKey: string
  readonly valueKey?: string
  readonly value?: string
  readonly muted?: boolean
}

export interface ProviderPlan {
  readonly kind: ProviderPlanKind
  /** Target route, when the plan edits or creates one. */
  readonly route?: string
  readonly settings?: ProviderPlanSettings
  /** Credential operations applied before settings (and rolled back on failure). */
  readonly beforeSettings?: readonly ProviderCredentialOp[]
  /** Credential cleanup applied after settings; failures degrade to warnings. */
  readonly afterSettings?: readonly ProviderCredentialOp[]
  readonly warnings?: readonly ProviderPlanWarning[]
  readonly reviewRows?: readonly ProviderPlanReviewRow[]
}

export interface ProviderApplyOutcome {
  readonly kind: 'applied' | 'noop' | 'conflict' | 'refused' | 'unavailable'
  readonly route?: string
  readonly error?: AppError
  /** Sanitized external diagnostic; never a UI sentence or a secret. */
  readonly detail?: string
  readonly warnings: readonly ProviderPlanWarning[]
}

export type ProviderDiscoverRequest = ProviderDiscoveryRequest

export interface ProviderApplyOptions {
  readonly signal?: AbortSignal
}

/** Live authorization flow state re-read from the host right before logout. */
export interface ProviderLiveFlowState {
  readonly key: string
  readonly inFlight: boolean
}

/** Outcome of deleting one stored credential record; logout is per-record. */
export interface ProviderRecordDeleteResult {
  readonly key: string
  readonly deleted: boolean
  readonly error?: string
  readonly code?: string
}

/** The only provider surface controllers and wizards consume. */
export interface ProviderGateway {
  /** Project the redacted provider state. */
  snapshot(context?: ProviderDescribeContext): Promise<ProviderSnapshot>
  /** Apply one plan inside the adapter's credential/settings transaction. */
  applyPlan(plan: ProviderPlan, options?: ProviderApplyOptions): Promise<ProviderApplyOutcome>
  describeCredential?(ref: string): Promise<CredentialInfoLike | undefined>
  discoverModels(ns: string, request: ProviderDiscoverRequest, signal?: AbortSignal): Promise<ProviderDiscoveryOutcome>
  beginAuthorization(request: {
    readonly key: string
    readonly method?: string
    readonly interaction: AuthorizationInteractionLike
    readonly signal?: AbortSignal
  }): Promise<ProviderAuthorizationOutcome>
  cancelAuthorization?(key: string): void | Promise<void>
  waitForAuthorizationSettled?(key: string, timeoutMs?: number): Promise<boolean>
  /** Re-read live authorization flow state; older fakes omit this capability. */
  listAuthorizationFlows?(): Promise<readonly ProviderLiveFlowState[]>
  /** Delete stored credential records one by one, reporting partial success. */
  deleteCredentialRecords?(keys: readonly string[]): Promise<readonly ProviderRecordDeleteResult[]>
  deepSeekSignOut?(metadata: DeepSeekClientMetadataLike): Promise<ProviderCredentialOutcome>
  subscribe?(listener: (event: ProviderHostEvent) => void): () => void
}

/** Convenience constructors keep wizard plan assembly explicit and pure. */
export function providerPlan(input: ProviderPlan): ProviderPlan {
  return input
}

export function isCredentialWrite(op: ProviderCredentialOp): boolean {
  return op.op === 'ensure' || op.op === 'replace'
}

export function planFlags(plan: ProviderPlan): {
  readonly hasSettings: boolean
  readonly hasBeforeSettings: boolean
  readonly hasAfterSettings: boolean
  readonly deletesRecords: readonly string[]
} {
  return {
    hasSettings: plan.settings !== undefined && plan.settings.ops.length > 0,
    hasBeforeSettings: (plan.beforeSettings?.length ?? 0) > 0,
    hasAfterSettings: (plan.afterSettings?.length ?? 0) > 0,
    deletesRecords: [...(plan.beforeSettings ?? []), ...(plan.afterSettings ?? [])]
      .filter((op): op is Extract<ProviderCredentialOp, { op: 'deleteRecord' }> => op.op === 'deleteRecord')
      .map((op) => op.key),
  }
}

export type { AppError }

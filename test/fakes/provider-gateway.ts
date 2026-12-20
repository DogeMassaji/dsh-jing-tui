/**
 * Test-side implementation of the ProviderGateway plan transaction.
 *
 * The real transaction lives in `adapters/dsh/provider/admin.ts`. Fakes in
 * older wizard/app tests expose the low-level host methods directly; this
 * helper lets them implement `applyPlan` while keeping the same call log and
 * fault-injection seams the tests assert on.
 */
import { appError } from '../../src/core/errors.js'
import type { ResolvedCredentialLike } from '../../src/core/ports/services.js'
import {
  isEnvironmentCredentialSource,
  type ProviderCredentialOutcome,
  type ProviderWriteOutcome,
  redactSecretText,
} from '../../src/core/provider/admin.js'
import type {
  ProviderApplyOptions,
  ProviderApplyOutcome,
  ProviderCredentialOp,
  ProviderPlan,
  ProviderPlanWarning,
  ProviderRecordDeleteResult,
} from '../../src/core/provider/plan.js'

export interface FakePlanHost {
  mutate(ns: string, ops: readonly unknown[], revision: number | undefined): Promise<ProviderWriteOutcome>
  setCredential(ref: string, value: string): Promise<ProviderCredentialOutcome>
  removeCredential(ref: string): Promise<ProviderCredentialOutcome>
  resolveCredential(ref: string): Promise<ResolvedCredentialLike | undefined>
  deleteRecord(key: string): Promise<ProviderCredentialOutcome>
}

interface AppliedFakeCredential {
  readonly kind: 'write' | 'remove' | 'deleteRecord'
  readonly ref?: string
  readonly key?: string
  readonly shared: boolean
  readonly previous?: string
  readonly written?: string
  readonly hadPrevious: boolean
  readonly unknown: boolean
  readonly environment?: boolean
}

function faultKind(outcome: ProviderWriteOutcome | ProviderCredentialOutcome): {
  readonly kind: 'conflict' | 'refused' | 'unavailable'
  readonly code:
    | 'PROVIDER_CONFLICT'
    | 'PROVIDER_SETTINGS_UNAVAILABLE'
    | 'PROVIDER_CREDENTIALS_UNAVAILABLE'
    | 'PROVIDER_CREDENTIAL_FAILED'
    | 'PROVIDER_WRITE_FAILED'
  readonly detail?: string
} {
  if (outcome.kind === 'unavailable') {
    return {
      kind: 'unavailable',
      code: outcome.error?.code?.toString().includes('CREDENTIAL')
        ? 'PROVIDER_CREDENTIALS_UNAVAILABLE'
        : 'PROVIDER_SETTINGS_UNAVAILABLE',
      ...(outcome.message === '' ? {} : { detail: outcome.message }),
    }
  }
  if (outcome.kind === 'conflict') {
    return {
      kind: 'conflict',
      code: 'PROVIDER_CONFLICT',
      ...(outcome.message === '' ? {} : { detail: outcome.message }),
    }
  }
  if (outcome.kind === 'refused') {
    return {
      kind: 'refused',
      code:
        outcome.error?.code === 'PROVIDER_CREDENTIAL_FAILED' ? 'PROVIDER_CREDENTIAL_FAILED' : 'PROVIDER_WRITE_FAILED',
      ...(outcome.message === '' ? {} : { detail: outcome.message }),
    }
  }
  return { kind: 'refused', code: 'PROVIDER_CREDENTIAL_FAILED' }
}

export async function applyPlanWithFake(
  host: FakePlanHost,
  plan: ProviderPlan,
  options: ProviderApplyOptions = {},
): Promise<ProviderApplyOutcome> {
  const warnings: ProviderPlanWarning[] = []
  const secrets = new Set<string>()
  const rememberSecret = (value: string | undefined): void => {
    if (value !== undefined && value !== '') secrets.add(value)
  }
  for (const op of [...(plan.beforeSettings ?? []), ...(plan.afterSettings ?? [])]) {
    if (op.op === 'ensure' || op.op === 'replace') rememberSecret(op.value)
  }
  const redact = (value: string): string => redactSecretText(value, [...secrets])
  const pushWarning = (warning: ProviderPlanWarning): void => {
    if (
      warnings.some(
        (existing) => existing.code === warning.code && existing.ref === warning.ref && existing.key === warning.key,
      )
    ) {
      return
    }
    warnings.push(warning)
  }
  const finish = (
    kind: ProviderApplyOutcome['kind'],
    code?: Parameters<typeof appError>[0],
    detail?: string,
  ): ProviderApplyOutcome => ({
    kind,
    ...(plan.route === undefined ? {} : { route: plan.route }),
    ...(code === undefined ? {} : { error: appError(code, detail) }),
    ...(detail === undefined || detail === '' ? {} : { detail }),
    warnings: [...warnings],
  })
  const cancelled = (): boolean => options.signal?.aborted === true
  const cancelledOutcome = (): ProviderApplyOutcome =>
    finish('refused', 'PROVIDER_WRITE_FAILED', 'operation was cancelled')

  try {
    if (cancelled()) return cancelledOutcome()
    const beforeOps = plan.beforeSettings ?? []
    const afterOps = plan.afterSettings ?? []
    const applied: AppliedFakeCredential[] = []
    let didWork = false

    const currentValue = async (
      ref: string,
    ): Promise<
      { readonly ok: true; readonly value: string | undefined } | { readonly ok: false; readonly error: unknown }
    > => {
      try {
        const hit = await host.resolveCredential(ref)
        return { ok: true, value: hit?.value }
      } catch (error) {
        return { ok: false, error }
      }
    }

    const rollback = async (): Promise<void> => {
      for (const entry of [...applied].reverse()) {
        if (entry.kind === 'write' && entry.ref !== undefined) {
          if (entry.unknown || entry.environment === true) {
            pushWarning({ code: 'credentialMaybeChanged', ref: entry.ref })
          } else if (!entry.hadPrevious && entry.shared) {
            pushWarning({ code: 'credentialMaybeChanged', ref: entry.ref })
          } else {
            const current = await currentValue(entry.ref)
            if (!current.ok) {
              pushWarning({
                code: 'credentialMaybeChanged',
                ref: entry.ref,
                detail: redact(String(current.error instanceof Error ? current.error.message : current.error)),
              })
            } else if (current.value !== entry.written) {
              pushWarning({ code: 'credentialMaybeChanged', ref: entry.ref })
            } else if (!entry.hadPrevious) {
              const outcome = await host.removeCredential(entry.ref)
              if (outcome.kind !== 'ok') {
                pushWarning({
                  code: 'rollbackFailed',
                  ref: entry.ref,
                  ...(outcome.message === '' ? {} : { detail: redact(outcome.message) }),
                })
              }
            } else {
              const outcome = await host.setCredential(entry.ref, entry.previous ?? '')
              if (outcome.kind !== 'ok') {
                pushWarning({
                  code: 'credentialMaybeChanged',
                  ref: entry.ref,
                  ...(outcome.message === '' ? {} : { detail: redact(outcome.message) }),
                })
              }
            }
          }
        } else if (entry.kind === 'remove' && entry.ref !== undefined) {
          if (entry.environment === true || entry.unknown) {
            pushWarning({ code: 'credentialMaybeChanged', ref: entry.ref })
          } else if (entry.hadPrevious) {
            const current = await currentValue(entry.ref)
            if (!current.ok) {
              pushWarning({
                code: 'credentialMaybeChanged',
                ref: entry.ref,
                detail: redact(String(current.error instanceof Error ? current.error.message : current.error)),
              })
            } else if (current.value !== undefined) {
              pushWarning({ code: 'credentialMaybeChanged', ref: entry.ref })
            } else {
              const outcome = await host.setCredential(entry.ref, entry.previous ?? '')
              if (outcome.kind !== 'ok') {
                pushWarning({
                  code: 'credentialMaybeChanged',
                  ref: entry.ref,
                  ...(outcome.message === '' ? {} : { detail: redact(outcome.message) }),
                })
              }
            }
          }
        } else if (entry.kind === 'deleteRecord') {
          pushWarning({ code: 'credentialMaybeChanged', ...(entry.key === undefined ? {} : { key: entry.key }) })
        }
      }
      applied.length = 0
    }

    const applyWrite = async (
      op: Extract<ProviderCredentialOp, { op: 'ensure' | 'replace' }>,
    ): Promise<ProviderApplyOutcome | undefined> => {
      let hadPrevious = false
      let previous: string | undefined
      let unknown = false
      let environment = false
      try {
        const hit = await host.resolveCredential(op.ref)
        if (hit !== undefined) {
          hadPrevious = true
          previous = hit.value
          rememberSecret(previous)
          environment = isEnvironmentCredentialSource(hit.source)
        } else if (op.op === 'replace') {
          unknown = true
        }
      } catch (error) {
        unknown = true
        const detail = error instanceof Error ? error.message : String(error)
        pushWarning({ code: 'credentialReadFailed', ref: op.ref, detail: redact(detail) })
      }
      if (cancelled()) {
        await rollback()
        return cancelledOutcome()
      }
      const outcome = await host.setCredential(op.ref, op.value)
      if (outcome.kind !== 'ok') {
        const fault = faultKind(outcome)
        const detail = fault.detail === undefined ? undefined : redact(fault.detail)
        await rollback()
        return finish(fault.kind, fault.code, detail)
      }
      applied.push({
        kind: 'write',
        ref: op.ref,
        shared: op.shared,
        ...(previous === undefined ? {} : { previous }),
        written: op.value,
        hadPrevious,
        unknown,
        environment,
      })
      if (cancelled()) {
        await rollback()
        return cancelledOutcome()
      }
      return undefined
    }

    for (const op of beforeOps) {
      if (cancelled()) {
        await rollback()
        return cancelledOutcome()
      }
      didWork = true
      if (op.op === 'remove') {
        let hadPrevious = false
        let previous: string | undefined
        let unknown = false
        let environment = false
        try {
          const hit = await host.resolveCredential(op.ref)
          if (hit !== undefined) {
            hadPrevious = true
            previous = hit.value
            rememberSecret(previous)
            environment = isEnvironmentCredentialSource(hit.source)
          }
        } catch (error) {
          unknown = true
          const detail = error instanceof Error ? error.message : String(error)
          pushWarning({ code: 'credentialReadFailed', ref: op.ref, detail: redact(detail) })
        }
        if (cancelled()) {
          await rollback()
          return cancelledOutcome()
        }
        const outcome = await host.removeCredential(op.ref)
        if (outcome.kind !== 'ok') {
          const fault = faultKind(outcome)
          const detail = fault.detail === undefined ? undefined : redact(fault.detail)
          await rollback()
          return finish(fault.kind, fault.code, detail)
        }
        applied.push({
          kind: 'remove',
          ref: op.ref,
          shared: op.shared,
          ...(previous === undefined ? {} : { previous }),
          hadPrevious,
          unknown,
          environment,
        })
        if (cancelled()) {
          await rollback()
          return cancelledOutcome()
        }
        continue
      }
      if (op.op === 'deleteRecord') {
        const outcome = await host.deleteRecord(op.key)
        if (outcome.kind !== 'ok') {
          const fault = faultKind(outcome)
          const detail = fault.detail === undefined ? undefined : redact(fault.detail)
          await rollback()
          return finish(fault.kind, fault.code, detail)
        }
        applied.push({ kind: 'deleteRecord', key: op.key, shared: false, hadPrevious: false, unknown: false })
        if (cancelled()) {
          await rollback()
          return cancelledOutcome()
        }
        continue
      }
      const failed = await applyWrite(op)
      if (failed !== undefined) return failed
    }

    if (plan.settings !== undefined && plan.settings.ops.length > 0) {
      if (cancelled()) {
        await rollback()
        return cancelledOutcome()
      }
      didWork = true
      const written = await host.mutate(plan.settings.ns, plan.settings.ops, plan.settings.expectedRevision)
      if (written.kind !== 'written') {
        await rollback()
        if (cancelled()) return cancelledOutcome()
        const fault = faultKind(written)
        const detail = fault.detail === undefined ? undefined : redact(fault.detail)
        return finish(fault.kind, fault.code, detail)
      }
    }

    for (const op of afterOps) {
      if (cancelled()) break
      didWork = true
      if (op.op === 'deleteRecord') {
        const outcome = await host.deleteRecord(op.key)
        if (outcome.kind !== 'ok') {
          pushWarning({
            code: 'credentialCleanupFailed',
            key: op.key,
            ...(outcome.message === '' ? {} : { detail: redact(outcome.message) }),
          })
        }
        continue
      }
      if (op.op === 'remove') {
        const outcome = await host.removeCredential(op.ref)
        if (outcome.kind !== 'ok') {
          pushWarning({
            code: 'credentialCleanupFailed',
            ref: op.ref,
            ...(outcome.message === '' ? {} : { detail: redact(outcome.message) }),
          })
        }
        continue
      }
      const outcome = await host.setCredential(op.ref, op.value)
      if (outcome.kind !== 'ok') {
        pushWarning({
          code: 'credentialCleanupFailed',
          ref: op.ref,
          ...(outcome.message === '' ? {} : { detail: redact(outcome.message) }),
        })
      }
    }

    return finish(didWork ? 'applied' : 'noop')
  } finally {
    secrets.clear()
  }
}

/** Per-record logout helper mirroring the host's deleteCredentialRecords contract. */
export async function deleteCredentialRecordsWithFake(
  host: FakePlanHost,
  keys: readonly string[],
): Promise<readonly ProviderRecordDeleteResult[]> {
  const results: ProviderRecordDeleteResult[] = []
  for (const key of keys) {
    try {
      const outcome = await host.deleteRecord(key)
      if (outcome.kind === 'ok') results.push({ key, deleted: true })
      else results.push({ key, deleted: false, error: outcome.message })
    } catch (error) {
      results.push({ key, deleted: false, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return results
}

/** Disk-side reclaim outcome shared by the session host and platform adapter. */

export type ReclaimStatus = 'removed' | 'kept' | 'failed'

export interface ReclaimResult {
  readonly status: ReclaimStatus
  /** Why a reclaim failed or was declined; for the runtime's diagnostic line. */
  readonly reason?: string
}

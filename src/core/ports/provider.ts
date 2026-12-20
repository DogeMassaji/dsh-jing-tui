/** Narrow provider/preset ports consumed by controllers and app. */
import type { AgentPresetsLike, PermissionPresetsLike } from './services.js'
import type { ProviderGateway } from '../provider/plan.js'

export type {
  ProviderAuthorizationOutcome,
  ProviderCapabilities,
  ProviderCredentialOutcome,
  ProviderDeepSeekAccountView,
  ProviderDescribeContext,
  ProviderDiscoveryOutcome,
  ProviderDiscoveryRequest,
  ProviderFlowView,
  ProviderHostEvent,
  ProviderProtocol,
  ProviderRouteView,
  ProviderSnapshot,
  ProviderWriteOutcome,
} from '../provider/admin.js'
export type {
  ProviderApplyOptions,
  ProviderApplyOutcome,
  ProviderCredentialOp,
  ProviderGateway,
  ProviderPlan,
  ProviderPlanKind,
  ProviderPlanReviewRow,
  ProviderPlanSettings,
  ProviderPlanWarning,
  ProviderPlanWarningCode,
} from '../provider/plan.js'
export type ProviderAdminHost = ProviderGateway
export type {
  AgentPresetDiagnostic,
  AgentPresetSummary,
  AgentPresetsLike,
  AuthorizationFlowLike,
  AuthorizationInteractionLike,
  AuthorizationLike,
  AuthorizationNoticeLike,
  AuthorizationPromptLike,
  AuthorizationRequestLike,
  CredentialInfoLike,
  CredentialRecordInfoLike,
  CredentialsLike,
  DeepSeekAccountLike,
  DeepSeekClientMetadataLike,
  LlmConfigurableProviderLike,
  LlmDiscoveredModelLike,
  LlmLike,
  LlmModelDiscoveryRequestLike,
  LlmModelLike,
  LlmProviderLike,
  LlmReasoningEffortLike,
  LlmResolvedModelLike,
  PermissionCatalogLike,
  PermissionOption,
  PermissionPresetsLike,
  SettingsLike,
} from './services.js'

export type PresetGateway = AgentPresetsLike
export type PermissionGateway = PermissionPresetsLike

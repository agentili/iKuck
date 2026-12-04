// Unified sync module exports
// Types
export type {
  StoredSyncItem,
  MealPlanMigrationProjectionSnapshot,
  AppliedSyncMutation,
  SyncRepositoryLogger,
  SyncRepositoryOptions,
  SyncScope,
  SyncMutationScope,
  MealPlanImportReceipt,
  MealPlanMigrationConflict,
  MealPlanRecoveryEntry,
  MealPlanRecoveryResolution,
  MealPlanImportBinding,
  SyncRepository,
  AiConsentUpdate,
  AiConsentDispatchRequirement,
  PreparedMutation,
} from './types.js';

export type {
  StoredMealPlanMigrationConflict,
  StoredMealPlanMigrationQuarantine,
  MealPlanMigrationQuarantineView,
  StoredMealPlanReceipt,
  ResolvedSyncRepositoryOptions,
} from './internalTypes.js';

// Errors
export {
  SyncScopeInvalidError,
  SyncDiaryRecipeLimitError,
  AiConsentRequiredError,
  AiConsentRevisionRequiredError,
  AiConsentRevisionConflictError,
  SyncMembershipRequiredError,
  HouseMigrationPendingError,
  PlanMigrationQuarantinedError,
} from './errors.js';

// Repository implementations
export { createMemorySyncRepository } from './memoryRepository.js';
export { createDrizzleSyncRepository } from './repository.js';

// Shared utilities
export {
  isSharedEntityType,
  DEFAULT_MAX_CLIENT_CLOCK_SKEW_MS,
  canonicalJson,
} from './types.js';

export {
  resolveScopeForCurrentMembership,
  scopeKey,
  userScope,
  scopeLabel,
  entityScopeFor,
  entityIdFromKey,
  entityKey,
  dinnerEntryKey,
  consumptionProcessedMutationId,
  planReceiptKey,
  planImportProvenanceKey,
} from './scopeResolution.js';

export { planScopeType } from './mealPlanHelpers.js';

export {
  storedPantryLot,
  guestMarkerPrefixForItem,
  guestMarkerForItem,
  guestMarkerForLot,
  entityMatches,
  latestLotsById,
  sameLotGroup,
  removeLotContribution,
  userSourceLotMarkerPrefix,
  userSourceLotMarkerForLot,
  userSourceLotMarkerForItem,
  latestUserSourceLotRevision,
  rekeyCollidingLots,
  entityForMergedLot,
  entityForTombstone,
  entityForMergedStaple,
} from './pantryMerge.js';

export {
  applyAiConsentUpdate,
  currentConsentFromItem,
  consentRevisionFromItem,
  assertCurrentConsentRevision,
  nextConsentTimestamp,
  createKeyedLock,
} from './aiConsent.js';

export {
  createPlanState,
  planStateFromSyncItem,
  planCommandDigest,
  planRecoveryResolutionDigest,
  mealPlanMigrationConflictKey,
  manualPlanCommandFromMigration,
  mealPlanProjectionSnapshot,
  mealPlanMigrationQuarantineFingerprint,
  verifiedAutomaticMigrationCommand,
  createMealPlanImportBinding,
  planImportRequestDigest,
  mealPlanImportReceipt,
} from './mealPlanHelpers.js';

export {
  normalizeDiaryMutation,
  mergeStaleDinnerRecipeLinks,
  mergeDietProfiles,
  shouldPreserveLiveHouseDietProfile,
} from './diaryDietHelpers.js';

export {
  assertStoredSyncMutation,
  assertSyncMutation,
} from './validation.js';

export {
  createDispatchCapacityGate,
  DispatchAbortedError,
  DispatchCapacityError,
  type DispatchCapacityGate,
} from './dispatchCapacity.js';

// Shared constants
export { HOUSE_SYNC_ENTITY_TYPES } from '@ikuck/shared/contracts';
export { DIARY_MAX_RECIPES } from '@ikuck/shared/limits';

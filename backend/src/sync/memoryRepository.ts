import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { isDinnerEntry, type DinnerEntry } from '@ikuck/shared/dinnerDiary';
import { HOUSE_SYNC_ENTITY_TYPES } from '@ikuck/shared/contracts';
import type {
  AiConsent,
  CookEvent,
  DietProfile,
  PantryLot,
  PlanCommand,
  PlanResult,
  PlanState,
  SyncChange,
  SyncMutation,
  SyncMutationScope,
} from '@ikuck/shared/contracts';
import { planPantryConsumption, type DinnerConsumptionCommand } from '@ikuck/shared/pantryConsumption';
import { mergePantryLots, type PantryMergeSummary } from '@ikuck/shared/pantryMerge';
import { isAiConsent } from '../ai/validation.js';
import { isDietProfile } from '../diet/validation.js';
import { isPantryLot } from '../pantry/validation.js';
import {
  assertDinnerConsumptionRequest,
  DinnerConsumptionConflictError,
  type DinnerConsumptionReceipt,
  type DinnerConsumptionRequest,
  type DinnerConsumptionResult,
} from '../pantry/consumptionService.js';
import { assertStoredSyncMutation, assertSyncMutation } from '../sync/validation.js';
import {
  compareManualPlanOrders,
  decidePlanCommand,
  type ManualPlanOrder,
} from '../mealPlan/stateMachine.js';
import {
  PlanCommandRequiredError,
  PlanCommandValidationError,
  PlanOperationIdReusedError,
  PlanRecoveryNotFoundError,
  PlanRecoveryResolutionReusedError,
  PlanRecoveryRevisionConflictError,
  PlanScopeInvalidError,
  assertPlanCommand,
} from '../mealPlan/validation.js';
import { DispatchAbortedError } from './dispatchCapacity.js';

// Import extracted modules
import {
  type StoredSyncItem,
  type MealPlanMigrationProjectionSnapshot,
  type SyncRepositoryOptions,
  type SyncScope,
  type MealPlanImportReceipt,
  type MealPlanMigrationConflict,
  type MealPlanImportBinding,
  type SyncRepository,
  type AiConsentDispatchRequirement,
  type PreparedMutation,
  isSharedEntityType,
  DEFAULT_MAX_CLIENT_CLOCK_SKEW_MS,
  canonicalJson,
} from './types.js';
import {
  SyncScopeInvalidError,
  AiConsentRequiredError,
  SyncMembershipRequiredError,
  HouseMigrationPendingError,
  PlanMigrationQuarantinedError,
} from './errors.js';
import {
  type StoredMealPlanMigrationConflict,
  type StoredMealPlanMigrationQuarantine,
  type MealPlanMigrationQuarantineView,
  type StoredMealPlanReceipt,
  type ResolvedSyncRepositoryOptions,
} from './internalTypes.js';
import {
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
import {
  storedPantryLot,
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
import {
  applyAiConsentUpdate,
  currentConsentFromItem,
  consentRevisionFromItem,
  assertCurrentConsentRevision,
  nextConsentTimestamp,
  createKeyedLock,
} from './aiConsent.js';
import {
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
import {
  normalizeDiaryMutation,
  mergeStaleDinnerRecipeLinks,
  mergeDietProfiles,
  shouldPreserveLiveHouseDietProfile,
} from './diaryDietHelpers.js';

const pantryItemTypes = new Set<SyncMutation['entityType']>(['pantry_item', 'pantry_lot']);
const pantryTypes = new Set<SyncMutation['entityType']>(['pantry_item', 'pantry_lot', 'staple_preference']);

const AUTO_MIGRATED_ENTITY_TYPES: ReadonlySet<SyncMutation['entityType']> = new Set([
  ...HOUSE_SYNC_ENTITY_TYPES,
]);

interface AccountSourceLotRevision {
  deleted: boolean;
  clientUpdatedAt: string;
  serverUpdatedAt: string;
  deviceId: string;
  mutationId: string;
  lot: PantryLot | null;
}

const encodedMarkerPart = (part: string): string => Buffer.from(part, 'utf8').toString('hex');

const accountSourceLotMarkerPrefix = (
  userId: string,
  entityType: string,
  entityId: string,
): string => `account-source:${encodedMarkerPart(userId)}:${encodedMarkerPart(entityType)}:${encodedMarkerPart(entityId)}:`;

const accountSourceLotRevisionMarkerForItem = (
  userId: string,
  item: StoredSyncItem,
  previous: AccountSourceLotRevision | null,
): string | null => {
  if (!pantryItemTypes.has(item.entityType)) return null;
  const lot = item.deleted
    ? previous?.deleted === false ? previous.lot : null
    : storedPantryLot(item);
  return `${accountSourceLotMarkerPrefix(userId, item.entityType, item.entityId)}${JSON.stringify({
    deleted: item.deleted,
    clientUpdatedAt: item.clientUpdatedAt.toISOString(),
    serverUpdatedAt: item.serverUpdatedAt.toISOString(),
    deviceId: item.deviceId,
    mutationId: item.mutationId,
    lot,
  } satisfies AccountSourceLotRevision)}`;
};

const latestAccountSourceLotRevision = (
  markers: readonly string[],
  userId: string,
  entityType: SyncMutation['entityType'],
  entityId: string,
): AccountSourceLotRevision | null => {
  const prefix = accountSourceLotMarkerPrefix(userId, entityType, entityId);
  const revisions = markers.flatMap((marker) => {
    if (!marker.startsWith(prefix)) return [];
    try {
      const value = JSON.parse(marker.slice(prefix.length)) as Record<string, unknown>;
      if (typeof value.deleted !== 'boolean' || typeof value.clientUpdatedAt !== 'string'
        || !Number.isFinite(Date.parse(value.clientUpdatedAt)) || typeof value.serverUpdatedAt !== 'string'
        || !Number.isFinite(Date.parse(value.serverUpdatedAt)) || typeof value.deviceId !== 'string'
        || typeof value.mutationId !== 'string' || (value.lot !== null && !isPantryLot(value.lot))) return [];
      return [value as unknown as AccountSourceLotRevision];
    } catch {
      return [];
    }
  });
  return revisions.sort((left, right) => Date.parse(right.clientUpdatedAt) - Date.parse(left.clientUpdatedAt)
    || Date.parse(right.serverUpdatedAt) - Date.parse(left.serverUpdatedAt)
    || right.deviceId.localeCompare(left.deviceId) || right.mutationId.localeCompare(left.mutationId))[0] ?? null;
};

const accountSourceRevisionWins = (item: StoredSyncItem, existing: AccountSourceLotRevision): boolean => {
  const incomingClientTime = item.clientUpdatedAt.getTime();
  const existingClientTime = Date.parse(existing.clientUpdatedAt);
  if (incomingClientTime !== existingClientTime) return incomingClientTime > existingClientTime;
  const incomingServerTime = item.serverUpdatedAt.getTime();
  const existingServerTime = Date.parse(existing.serverUpdatedAt);
  if (incomingServerTime !== existingServerTime) return incomingServerTime > existingServerTime;
  if (item.deviceId !== existing.deviceId) return item.deviceId > existing.deviceId;
  return item.mutationId > existing.mutationId;
};

const lotRevisionTime = (value: string): number => Date.parse(value);

const dinnerConsumptionRequestDigest = (request: DinnerConsumptionRequest): string => {
  const { command, entry, cookEvent } = request;
  const normalized = {
    operationId: command.operationId,
    entryId: command.entryId,
    scope: command.scope,
    entry: {
      id: entry.id,
      date: entry.date,
      servings: entry.servings,
      text: entry.text,
      recipes: entry.recipes.map((r) => ({ recipeId: r.recipeId, title: r.title, source: r.source })).sort((a, b) => a.recipeId.localeCompare(b.recipeId)),
    },
    ...(cookEvent === undefined ? {} : { cookEvent: { id: cookEvent.id, cookedAt: cookEvent.cookedAt, recipeId: cookEvent.recipeId, servings: cookEvent.servings } }),
  };
  return createHash('sha256').update(canonicalJson(normalized)).digest('hex');
};

const pantrySnapshotFromStoredItems = (items: StoredSyncItem[]): DinnerConsumptionResult['pantrySnapshot'] => {
  const lots = items.map(storedPantryLot).filter((lot): lot is PantryLot => lot !== null)
    .sort((left, right) => left.id.localeCompare(right.id));
  const pantryItems = new Map<string, { id: string; label: string; known: boolean }>();
  for (const lot of lots) {
    if (!pantryItems.has(lot.ingredientId)) pantryItems.set(lot.ingredientId, {
      id: lot.ingredientId,
      label: lot.label,
      known: lot.known,
    });
  }
  const stapleIds = items.filter((item) => item.entityType === 'staple_preference' && !item.deleted
    && typeof item.payload === 'object' && item.payload !== null
    && (item.payload as { enabled?: unknown }).enabled === true)
    .map((item) => item.entityId).sort();
  return { pantryItems: [...pantryItems.values()], stapleIds, pantryLots: lots };
};

const prepareMutation = (mutation: SyncMutation, options: ResolvedSyncRepositoryOptions): { mutation: SyncMutation; serverUpdatedAt: Date } => {
  const validMutation = assertStoredSyncMutation(mutation);
  if (validMutation.entityType === 'ai_consent' && validMutation.operation === 'upsert'
    && isAiConsent(validMutation.payload) && (validMutation.payload.dinnerProvider !== undefined
      || validMutation.payload.chatProvider !== undefined)) {
    throw new AiConsentRequiredError();
  }
  const serverUpdatedAt = options.clock();
  const clientUpdatedAt = new Date(validMutation.clientUpdatedAt);
  const isFutureSkewed = clientUpdatedAt.getTime() > serverUpdatedAt.getTime() + options.maxClientClockSkewMs;
  if (isFutureSkewed) options.logger.warn('Sync client timestamp exceeded the configured clock skew tolerance');

  return {
    mutation: isFutureSkewed
      ? { ...validMutation, clientUpdatedAt: serverUpdatedAt.toISOString() }
      : validMutation,
    serverUpdatedAt,
  };
};

const wins = (incoming: { mutation: SyncMutation; serverUpdatedAt: Date }, existing: StoredSyncItem): boolean => {
  const incomingTime = new Date(incoming.mutation.clientUpdatedAt).getTime();
  const existingTime = existing.clientUpdatedAt.getTime();
  if (incomingTime !== existingTime) return incomingTime > existingTime;

  const incomingServerTime = incoming.serverUpdatedAt.getTime();
  const existingServerTime = existing.serverUpdatedAt.getTime();
  if (incomingServerTime !== existingServerTime) return incomingServerTime > existingServerTime;
  if (incoming.mutation.deviceId !== existing.deviceId) return incoming.mutation.deviceId > existing.deviceId;
  return incoming.mutation.mutationId > existing.mutationId;
};

const toChange = (item: StoredSyncItem): SyncChange => ({
  mutationId: item.mutationId,
  deviceId: item.deviceId,
  entityType: item.entityType,
  entityId: item.entityId,
  operation: item.deleted ? 'delete' : 'upsert',
  payload: item.deleted ? null : item.payload,
  clientUpdatedAt: item.clientUpdatedAt.toISOString(),
  syncScope: item.syncScope,
  serverSequence: item.serverSequence,
});

const resolveEntityScope = async (
  userId: string,
  entityType: SyncMutation['entityType'],
  options: ResolvedSyncRepositoryOptions,
  requestedScope?: SyncMutation['syncScope'],
): Promise<SyncScope | null> => {
  const currentScope = options.scopeResolverConfigured ? await options.scopeResolver(userId) : null;
  return resolveScopeForCurrentMembership(
    userId,
    entityType,
    currentScope?.kind === 'house' ? currentScope.id : null,
    requestedScope,
  );
};

const resolveReadScopes = async (
  userId: string,
  options: ResolvedSyncRepositoryOptions,
  requestedScope?: SyncMutationScope,
): Promise<{ scopes: SyncScope[]; mode: 'account' | 'house' | 'composite'; currentHouse: SyncScope | null }> => {
  const activeHouse = options.scopeResolverConfigured ? await options.scopeResolver(userId) : null;
  if (requestedScope === `account:${userId}`) {
    return { scopes: [userScope(userId)], mode: 'account', currentHouse: activeHouse };
  }
  if (requestedScope?.startsWith('account:')) throw new SyncMembershipRequiredError();
  if (requestedScope?.startsWith('house:')) {
    if (activeHouse === null || activeHouse.kind !== 'house' || requestedScope !== `house:${activeHouse.id}`) throw new SyncMembershipRequiredError();
    return { scopes: [activeHouse], mode: 'house', currentHouse: activeHouse };
  }
  if (activeHouse === null) {
    return { scopes: [userScope(userId)], mode: 'account', currentHouse: null };
  }
  return { scopes: [userScope(userId), activeHouse], mode: 'composite', currentHouse: activeHouse };
};

const publicMealPlanMigrationConflict = (conflict: StoredMealPlanMigrationConflict): MealPlanMigrationConflict => ({
  id: conflict.id,
  sourceAccountId: conflict.sourceAccountId,
  targetHouseId: conflict.targetHouseId,
  planDate: conflict.planDate,
  sourceRevision: conflict.sourceRevision,
  sourceProjectionMutationId: conflict.sourceProjectionMutationId,
  sourceDeviceId: conflict.sourceDeviceId,
  sourceClientUpdatedAt: conflict.sourceClientUpdatedAt,
  sourceServerUpdatedAt: conflict.sourceServerUpdatedAt,
  sourceState: conflict.sourceState === null ? null : structuredClone(conflict.sourceState),
  sourceProjection: conflict.sourceProjection === null ? null : structuredClone(conflict.sourceProjection),
  targetRevisionAtStaging: conflict.targetRevisionAtStaging,
  targetStateAtStaging: conflict.targetStateAtStaging,
  originalCommand: conflict.originalCommand,
  createdAt: conflict.createdAt,
});

const mapQuarantineToView = (quarantine: StoredMealPlanMigrationQuarantine): MealPlanMigrationQuarantineView => ({
  planDate: quarantine.planDate,
  reasonCode: quarantine.reasonCode,
  sourceSnapshot: {
    state: quarantine.rawSourceState as PlanState | null,
    projection: quarantine.rawSourceProjection as MealPlanMigrationProjectionSnapshot | null,
  },
  targetSnapshot: {
    state: quarantine.rawTargetState as PlanState | null,
    projection: quarantine.rawTargetProjection as MealPlanMigrationProjectionSnapshot | null,
  },
  observed: { manualTuple: null, command: null },
  createdAt: quarantine.createdAt,
});

const validatePendingAccountMutations = (
  userId: string,
  mutations: readonly SyncMutation[],
  isSharedEntityType: (entityType: SyncMutation['entityType']) => boolean,
): SyncMutation[] => mutations.map((mutation) => {
  if (mutation.entityType === 'meal_plan_entry') throw new PlanCommandRequiredError();
  const valid = assertSyncMutation(mutation);
  if (!isSharedEntityType(valid.entityType) || valid.syncScope !== `account:${userId}`) throw new SyncScopeInvalidError();
  return valid;
});

const validateGuestDietProfileMutation = (mutation: SyncMutation): SyncMutation => {
  const valid = assertSyncMutation(mutation);
  if (valid.entityType !== 'diet_profile' || valid.entityId !== 'profile' || valid.operation !== 'upsert'
    || valid.syncScope !== undefined || !isDietProfile(valid.payload)) throw new SyncScopeInvalidError();
  return valid;
};

const resolveOptions = (repositoryOptions: SyncRepositoryOptions): ResolvedSyncRepositoryOptions => ({
  clock: repositoryOptions.clock ?? (() => new Date()),
  logger: repositoryOptions.logger ?? { warn: () => {} },
  maxClientClockSkewMs: repositoryOptions.maxClientClockSkewMs ?? DEFAULT_MAX_CLIENT_CLOCK_SKEW_MS,
  mealPlanV2Enabled: repositoryOptions.mealPlanV2Enabled ?? true,
  scopeResolver: repositoryOptions.scopeResolver ?? (async () => null),
  scopeResolverConfigured: repositoryOptions.scopeResolver !== undefined,
});

export const createMemorySyncRepository = (repositoryOptions: SyncRepositoryOptions = {}): SyncRepository & {
  readEntity: SyncRepository['readEntity'];
} => {
  const options = resolveOptions(repositoryOptions);
  const entities = new Map<string, StoredSyncItem>();
  const processed = new Set<string>();
  const dinnerReceiptsByOperation = new Map<string, { receipt: DinnerConsumptionReceipt; requestDigest: string }>();
  const dinnerOperationByEntry = new Map<string, string>();
  const planReceipts = new Map<string, StoredMealPlanReceipt>();
  const planImportReceiptsByProvenance = new Map<string, StoredMealPlanReceipt>();
  const planManualOrders = new Map<string, ManualPlanOrder>();
  const mealPlanRecoveryConflicts = new Map<string, StoredMealPlanMigrationConflict>();
  const mealPlanRecoveryBySource = new Map<string, string>();
  const mealPlanRecoveryQuarantines = new Map<string, StoredMealPlanMigrationQuarantine>();
  const houseMigrationPending = new Map<string, { houseId: string; createdAt: Date }>();
  const withPantryLock = createKeyedLock();
  const withMealPlanLock = createKeyedLock();
  let sequence = 0;

  const mergeMemoryPantry = (
    userId: string,
    houseId: string,
    incomingLots: readonly PantryLot[],
    incomingStaples: readonly string[],
    sourceRows: readonly [string, StoredSyncItem][],
    markerIds: readonly string[],
    sourcePrefix: string,
  ): PantryMergeSummary => {
    const houseScope: SyncScope = { kind: 'house', id: houseId };
    const accountSourceUserId = sourcePrefix.startsWith('user:') ? userId : null;
    const sourceRowsAfterExactDedup: [string, StoredSyncItem][] = sourceRows.map(([key, item]: [string, StoredSyncItem]) => {
      const marker = userSourceLotMarkerForItem(userId, item);
      return marker !== null && processed.has(`${scopeKey(houseScope)}:${marker}`)
        ? [key, { ...item, deleted: true }]
        : [key, item];
    });
    const houseRows = [...entities.entries()].filter(([key]) => entityScopeFor(houseScope, key));
    const housePantryRows = houseRows.filter(([, item]) => pantryTypes.has(item.entityType));
    const existingLots = housePantryRows
      .filter(([, item]) => pantryItemTypes.has(item.entityType))
      .map(([, item]) => storedPantryLot(item))
      .filter((lot): lot is PantryLot => lot !== null);
    const existingStaples = housePantryRows
      .filter(([, item]) => item.entityType === 'staple_preference' && !item.deleted
        && typeof item.payload === 'object' && item.payload !== null
        && (item.payload as { enabled?: unknown }).enabled === true)
      .map(([, item]) => item.entityId);
    const supersededExistingIds = new Set<string>();
    const houseProcessedPrefix = `${scopeKey(houseScope)}:`;
    const houseProcessedMarkers = [...processed]
      .filter((processedKey) => processedKey.startsWith(houseProcessedPrefix))
      .map((processedKey) => processedKey.slice(houseProcessedPrefix.length));
    let existingLotsForMerge = existingLots;

    const processSourceRow = ([key, item]: [string, StoredSyncItem]): [string, StoredSyncItem] => {
      const sourceLot = storedPantryLot(item);
      const accountPriorRevision = accountSourceUserId === null ? null
        : latestAccountSourceLotRevision(houseProcessedMarkers, userId, item.entityType, item.entityId);
      if (accountPriorRevision !== null) {
        if (!accountSourceRevisionWins(item, accountPriorRevision)) {
          return [key, { ...item, deleted: true }];
        }
        if (!accountPriorRevision.deleted && accountPriorRevision.lot !== null) {
          const canonical = existingLotsForMerge.find((lot) => sameLotGroup(lot, accountPriorRevision.lot!));
          if (canonical !== undefined) {
            const remaining = removeLotContribution(canonical, accountPriorRevision.lot);
            existingLotsForMerge = remaining === null
              ? existingLotsForMerge.filter((lot) => lot.id !== canonical.id)
              : existingLotsForMerge.map((lot) => lot.id === canonical.id ? remaining : lot);
          }
        }
        return [key, item];
      }
      const priorRevision = latestUserSourceLotRevision(houseProcessedMarkers, userId, item.deviceId, item.entityType, item.entityId);
      if (priorRevision !== null) {
        if (sourceLot !== null && lotRevisionTime(sourceLot.updatedAt) <= lotRevisionTime(priorRevision.updatedAt)) {
          return [key, { ...item, deleted: true }];
        }
        const canonical = existingLotsForMerge.find((lot) => sameLotGroup(lot, priorRevision));
        if (canonical !== undefined) {
          const remaining = removeLotContribution(canonical, priorRevision);
          existingLotsForMerge = remaining === null
            ? existingLotsForMerge.filter((lot) => lot.id !== canonical.id)
            : existingLotsForMerge.map((lot) => lot.id === canonical.id ? remaining : lot);
        }
        return [key, item];
      }
      return [key, item];
    };

    const sourceRowsForMerge = sourceRowsAfterExactDedup.map(processSourceRow);
    existingLotsForMerge = existingLotsForMerge.filter((lot) => !supersededExistingIds.has(lot.id));
    const sourceLots = sourceRowsForMerge
      .filter(([, item]) => pantryItemTypes.has(item.entityType))
      .map(([, item]) => storedPantryLot(item))
      .filter((lot): lot is PantryLot => lot !== null);
    const sourceStaples = sourceRowsForMerge
      .filter(([, item]) => item.entityType === 'staple_preference' && !item.deleted
        && typeof item.payload === 'object' && item.payload !== null
        && (item.payload as { enabled?: unknown }).enabled === true)
      .map(([, item]) => item.entityId);
    const sourceDeviceId = sourcePrefix.startsWith('guest:') ? sourcePrefix.slice('guest:'.length) : null;
    const revisionAwareIncomingLots = latestLotsById(incomingLots).filter((lot) => {
      const previous = existingLots.find((candidate) => candidate.id === lot.id);
      const priorRevision = sourceDeviceId === null ? null
        : latestUserSourceLotRevision(houseProcessedMarkers, userId, sourceDeviceId, 'pantry_lot', lot.id);
      const hasPriorRevision = sourceDeviceId !== null && houseProcessedMarkers
        .some((processedMarker) => processedMarker.startsWith(userSourceLotMarkerPrefix(userId, sourceDeviceId, 'pantry_lot', lot.id)));
      if (!hasPriorRevision) return true;
      if (priorRevision !== null) {
        if (lotRevisionTime(lot.updatedAt) <= lotRevisionTime(priorRevision.updatedAt)) return false;
        const priorCandidate = existingLotsForMerge.find((candidate) => sameLotGroup(candidate, priorRevision));
        if (priorCandidate !== undefined) {
          const adjusted = removeLotContribution(priorCandidate, priorRevision);
          existingLotsForMerge = adjusted === null
            ? existingLotsForMerge.filter((candidate) => candidate.id !== priorCandidate.id)
            : existingLotsForMerge.map((candidate) => candidate.id === priorCandidate.id ? adjusted : candidate);
        } else if (previous !== undefined) {
          supersededExistingIds.add(previous.id);
          existingLotsForMerge = existingLotsForMerge.filter((candidate) => candidate.id !== previous.id);
        }
        return true;
      }
      if (previous === undefined) return true;
      if (lotRevisionTime(lot.updatedAt) <= lotRevisionTime(previous.updatedAt)) return false;
      supersededExistingIds.add(previous.id);
      existingLotsForMerge = existingLotsForMerge.filter((candidate) => candidate.id !== previous.id);
      return true;
    });
    const incomingForMerge = rekeyCollidingLots(existingLotsForMerge, [...sourceLots, ...revisionAwareIncomingLots], sourcePrefix);
    const mergedLots = mergePantryLots(existingLotsForMerge, incomingForMerge);
    const stapleIds = [...new Set([...existingStaples, ...sourceStaples, ...incomingStaples])];
    const now = options.clock();
    const currentLotsById = new Map(housePantryRows
      .filter(([, item]) => item.entityType === 'pantry_lot' && !item.deleted)
      .map(([key, item]) => [entityIdFromKey(key), item]));
    const currentStaples = housePantryRows.filter(([, item]) => item.entityType === 'staple_preference' && !item.deleted);
    const lotsUnchanged = currentLotsById.size === mergedLots.lots.length
      && mergedLots.lots.every((lot) => entityMatches(currentLotsById.get(lot.id), 'pantry_lot', lot.id, lot));
    const staplesUnchanged = currentStaples.length === stapleIds.length
      && stapleIds.every((id) => entityMatches(
        currentStaples.find(([key]) => entityIdFromKey(key) === id)?.[1],
        'staple_preference',
        id,
        { enabled: true },
      ));

    if (!lotsUnchanged || !staplesUnchanged) {
      for (const [key] of houseRows.filter(([, item]) => pantryTypes.has(item.entityType))) entities.delete(key);
      const finalKeys = new Set([
        ...mergedLots.lots.map((lot) => `pantry_lot:${lot.id}`),
        ...stapleIds.map((id) => `staple_preference:${id}`),
      ]);
      for (const [, previous] of housePantryRows) {
        const previousKey = `${previous.entityType}:${previous.entityId}`;
        if (finalKeys.has(previousKey)) continue;
        const item = entityForTombstone(previous.entityType, previous.entityId, now, houseId);
        item.serverSequence = ++sequence;
        entities.set(entityKey(houseScope, previous.entityType, previous.entityId), item);
      }
      for (const lot of mergedLots.lots) {
        const item = entityForMergedLot(lot, now, houseId);
        item.serverSequence = ++sequence;
        entities.set(entityKey(houseScope, 'pantry_lot', lot.id), item);
      }
      for (const stapleId of stapleIds) {
        const item = entityForMergedStaple(stapleId, now, houseId);
        item.serverSequence = ++sequence;
        entities.set(entityKey(houseScope, 'staple_preference', stapleId), item);
      }
    }

    for (const [key] of sourceRows) entities.delete(key);
    const accountRevisionMarkers = accountSourceUserId === null ? [] : sourceRows
      .map(([, item]) => accountSourceLotRevisionMarkerForItem(
        userId,
        item,
        latestAccountSourceLotRevision(houseProcessedMarkers, userId, item.entityType, item.entityId),
      ))
      .filter((marker): marker is string => marker !== null);
    const userSourceMarkers = [
      ...sourceRows.map(([, item]) => userSourceLotMarkerForItem(userId, item)),
      ...(sourceDeviceId === null ? [] : revisionAwareIncomingLots.map((lot) => userSourceLotMarkerForLot(
        userId, sourceDeviceId, 'pantry_lot', lot.id, lot,
      ))),
    ].filter((marker): marker is string => marker !== null);
    for (const markerId of [...markerIds, ...accountRevisionMarkers, ...userSourceMarkers]) {
      processed.add(`${scopeKey(houseScope)}:${markerId}`);
    }
    void userId;
    return {
      ...mergedLots.summary,
      importedStaples: incomingStaples.filter((id) => !existingStaples.includes(id)).length
        + sourceStaples.filter((id) => !existingStaples.includes(id)).length,
    };
  };

  const resolveMemoryPlanScope = async (userId: string, requestedScope: SyncMutationScope): Promise<SyncScope> => {
    const activeHouse = options.scopeResolverConfigured ? await options.scopeResolver(userId) : null;
    if (requestedScope === `account:${userId}`) {
      if (activeHouse !== null) throw new PlanScopeInvalidError();
      return userScope(userId);
    }
    if (requestedScope.startsWith('account:')) throw new PlanScopeInvalidError();
    if (activeHouse === null) throw new SyncMembershipRequiredError();
    if (activeHouse.kind !== 'house') throw new SyncMembershipRequiredError();
    const requestedHouseId = requestedScope.slice('house:'.length);
    if (activeHouse.id !== requestedHouseId) throw new PlanScopeInvalidError();
    return activeHouse;
  };

  const withConsentLock = createKeyedLock();

  const runMemoryMealPlanCommandInScope = async (
    userId: string,
    command: PlanCommand,
    scope: SyncScope,
    importBinding: MealPlanImportBinding | null = null,
  ): Promise<{ result: PlanResult; importReceipt?: MealPlanImportReceipt }> => {
    const scopeLabelValue = scopeLabel(scope);
    if (importBinding !== null && importBinding.targetScope !== scopeLabelValue) throw new PlanScopeInvalidError();
    const commandDigest = planCommandDigest(command);
    const binding = importBinding === null ? null : { ...importBinding, commandDigest };
    const requestDigest = binding === null ? commandDigest : planImportRequestDigest(binding);
    const receiptKey = planReceiptKey(scope, userId, command.operationId);
    const previousReceipt = planReceipts.get(receiptKey);
    if (previousReceipt !== undefined) {
      if (previousReceipt.requestDigest !== requestDigest) throw new PlanOperationIdReusedError();
      return binding === null
        ? { result: structuredClone(previousReceipt.result) }
        : { result: structuredClone(previousReceipt.result), importReceipt: mealPlanImportReceipt(previousReceipt) };
    }
    const provenanceKey = binding === null ? null : planImportProvenanceKey(scope, userId, binding);
    const previousImportReceipt = provenanceKey === null ? undefined : planImportReceiptsByProvenance.get(provenanceKey);
    if (previousImportReceipt !== undefined) {
      if (previousImportReceipt.requestDigest !== requestDigest) throw new PlanOperationIdReusedError();
      return { result: structuredClone(previousImportReceipt.result), importReceipt: mealPlanImportReceipt(previousImportReceipt) };
    }

    const planKey = `${scopeKey(scope)}:${command.date}`;
    const key = entityKey(scope, 'meal_plan_entry', command.date);
    const current = planStateFromSyncItem(entities.get(key) ?? null);
    const now = options.clock();
    const originalClientTime = Date.parse(command.clientUpdatedAt);
    const normalizedClientUpdatedAt = originalClientTime > now.getTime() + options.maxClientClockSkewMs
      ? now.toISOString()
      : new Date(originalClientTime).toISOString();
    if (normalizedClientUpdatedAt !== new Date(originalClientTime).toISOString()) {
      options.logger.warn('Meal-plan client timestamp exceeded the configured clock skew tolerance');
    }
    const serverUpdatedAt = now.toISOString();
    const decision = decidePlanCommand(
      current,
      planManualOrders.get(planKey) ?? null,
      command,
      normalizedClientUpdatedAt,
      serverUpdatedAt,
    );
    let resolvedState = current;
    if (decision.applies) {
      const nextState = createPlanState(command.date, randomUUID(), ++sequence, decision.kind ?? '', decision.recipeId);
      const item: StoredSyncItem = {
        entityType: 'meal_plan_entry',
        entityId: command.date,
        deviceId: command.deviceId,
        payload: nextState,
        deleted: false,
        clientUpdatedAt: new Date(normalizedClientUpdatedAt),
        serverUpdatedAt: now,
        mutationId: command.operationId,
        syncScope: scopeLabelValue,
        serverSequence: nextState.serverSequence,
      };
      entities.set(key, item);
      if (decision.nextManualOrder !== undefined) planManualOrders.set(planKey, decision.nextManualOrder);
      resolvedState = nextState;
    }
    const result: PlanResult = {
      version: 2,
      operationId: command.operationId,
      outcome: decision.applies ? 'applied' : 'conflict',
      current: resolvedState,
    };
    const storedReceipt: StoredMealPlanReceipt = {
      requestDigest,
      commandDigest,
      command: structuredClone(command),
      binding: binding === null ? null : structuredClone(binding),
      result: structuredClone(result),
    };
    planReceipts.set(receiptKey, storedReceipt);
    if (provenanceKey !== null) planImportReceiptsByProvenance.set(provenanceKey, storedReceipt);
    return binding === null
      ? { result }
      : { result, importReceipt: mealPlanImportReceipt(storedReceipt) };
  };

  const runMemoryMealPlanCommand = async (
    userId: string,
    command: PlanCommand,
    importBinding: MealPlanImportBinding | null = null,
  ): Promise<{ result: PlanResult; importReceipt?: MealPlanImportReceipt }> => {
    const initialScope = await resolveMemoryPlanScope(userId, command.scope);
    return withMealPlanLock(scopeKey(initialScope), async () => {
      const scope = await resolveMemoryPlanScope(userId, command.scope);
      if (scopeKey(scope) !== scopeKey(initialScope)) throw new PlanScopeInvalidError();
      return runMemoryMealPlanCommandInScope(userId, command, scope, importBinding);
    });
  };

  return {
    isMealPlanV2Enabled: async () => true,
    applyMealPlanCommand: async (userId, rawCommand) =>
      (await runMemoryMealPlanCommand(userId, assertPlanCommand(rawCommand))).result,
    importMealPlanCommand: async (userId, source, sourceId, localRevision, rawCommand) => {
      const command = assertPlanCommand(rawCommand);
      const binding = createMealPlanImportBinding(userId, source, sourceId, localRevision, command);
      const committed = await runMemoryMealPlanCommand(userId, command, binding);
      if (committed.importReceipt === undefined) throw new PlanOperationIdReusedError();
      return committed.importReceipt;
    },
    readMealPlanStates: async (userId, requestedScope, dates) => {
      const initialScope = await resolveMemoryPlanScope(userId, requestedScope);
      return withMealPlanLock(scopeKey(initialScope), async () => {
        const scope = await resolveMemoryPlanScope(userId, requestedScope);
        if (scopeKey(scope) !== scopeKey(initialScope)) throw new PlanScopeInvalidError();
        const pending = houseMigrationPending.get(userId);
        if (pending !== undefined) throw new HouseMigrationPendingError();
        if (scope.kind === 'house' && dates.length > 0) {
          const quarantined = [...mealPlanRecoveryQuarantines.values()].some((quarantine) =>
            quarantine.sourceAccountId === userId
              && quarantine.targetHouseId === scope.id
              && dates.includes(quarantine.planDate),
          );
          if (quarantined) throw new PlanMigrationQuarantinedError();
        }
        return {
          version: 2,
          states: dates.map((date) => ({
            date,
            state: planStateFromSyncItem(entities.get(entityKey(scope, 'meal_plan_entry', date)) ?? null),
          })),
        };
      });
    },
    readMealPlanRecovery: async (userId) => {
      const initialScope = options.scopeResolverConfigured ? await options.scopeResolver(userId) : null;
      if (initialScope?.kind !== 'house') throw new SyncMembershipRequiredError();
      return withMealPlanLock(scopeKey(initialScope), async () => {
        const currentScope = await options.scopeResolver(userId);
        if (currentScope?.kind !== 'house' || scopeKey(currentScope) !== scopeKey(initialScope)) {
          throw new SyncMembershipRequiredError();
        }
        const conflicts = [...mealPlanRecoveryConflicts.values()]
          .filter((conflict) => conflict.status === 'pending' && conflict.targetHouseId === currentScope.id)
          .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.planDate.localeCompare(right.planDate))
          .map((conflict) => structuredClone(publicMealPlanMigrationConflict(conflict)));
        const quarantines = [...mealPlanRecoveryQuarantines.values()]
          .filter((quarantine) => quarantine.sourceAccountId === userId && quarantine.targetHouseId === currentScope.id)
          .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.planDate.localeCompare(right.planDate))
          .map(mapQuarantineToView);
        return [...conflicts, ...quarantines].sort(
          (left, right) => left.createdAt.localeCompare(right.createdAt) || left.planDate.localeCompare(right.planDate),
        );
      });
    },
    resolveMealPlanRecovery: async (userId, conflictId, resolution) => {
      const command = assertPlanCommand(resolution.command);
      if (command.action !== 'manual_set' && command.action !== 'manual_delete') throw new PlanCommandValidationError();
      const initialScope = options.scopeResolverConfigured ? await options.scopeResolver(userId) : null;
      if (initialScope?.kind !== 'house') throw new SyncMembershipRequiredError();
      return withMealPlanLock(scopeKey(initialScope), async () => {
        const currentScope = await options.scopeResolver(userId);
        if (currentScope?.kind !== 'house' || scopeKey(currentScope) !== scopeKey(initialScope)) {
          throw new SyncMembershipRequiredError();
        }
        const conflict = mealPlanRecoveryConflicts.get(conflictId);
        if (conflict === undefined || conflict.targetHouseId !== currentScope.id) throw new PlanRecoveryNotFoundError();
        if (command.scope !== `house:${currentScope.id}` || command.date !== conflict.planDate) throw new PlanCommandValidationError();
        const digest = planRecoveryResolutionDigest({ ...resolution, command });
        if (conflict.status === 'resolved') {
          if (conflict.resolutionDigest !== digest || conflict.resolutionResult === null) {
            throw new PlanRecoveryResolutionReusedError();
          }
          return structuredClone(conflict.resolutionResult);
        }
        if (conflict.resolutionDigest !== undefined && conflict.resolutionDigest !== digest) {
          throw new PlanRecoveryResolutionReusedError();
        }
        const currentState = planStateFromSyncItem(entities.get(entityKey(currentScope, 'meal_plan_entry', conflict.planDate)) ?? null);
        if (currentState === null || currentState.revision !== resolution.expectedTargetRevision) {
          throw new PlanRecoveryRevisionConflictError();
        }
        const binding: MealPlanImportBinding = {
          sourceAccountId: conflict.sourceAccountId,
          source: 'account',
          sourceId: conflict.id,
          localRevision: conflict.sourceRevision,
          targetScope: scopeLabel(currentScope),
          commandDigest: planRecoveryResolutionDigest({ ...resolution, command }),
        };
        const { result } = await runMemoryMealPlanCommandInScope(userId, command, currentScope, binding);
        conflict.status = 'resolved';
        conflict.resolutionDigest = digest;
        conflict.resolutionCommand = structuredClone(command);
        conflict.resolutionResult = structuredClone(result);
        conflict.resolvedByUserId = userId;
        conflict.resolvedAt = options.clock().toISOString();
        return result;
      });
    },
    updateAiConsent: async (userId, update) => withConsentLock(userId, async () => {
      const scope = userScope(userId);
      const key = entityKey(scope, 'ai_consent', 'profile');
      const existing = entities.get(key) ?? null;
      const current = currentConsentFromItem(existing);
      const currentRevision = consentRevisionFromItem(existing, current);
      assertCurrentConsentRevision(update, currentRevision);
      const now = nextConsentTimestamp(options.clock, currentRevision);
      const consent = applyAiConsentUpdate(current, update, now.toISOString());
      const mutationId = randomUUID();
      const item: StoredSyncItem = {
        entityType: 'ai_consent',
        entityId: 'profile',
        deviceId: 'api-ai-recipes',
        payload: consent,
        deleted: false,
        clientUpdatedAt: now,
        serverUpdatedAt: now,
        mutationId,
        syncScope: `account:${userId}`,
        serverSequence: ++sequence,
      };
      processed.add(`${scopeKey(scope)}:${mutationId}`);
      entities.set(key, item);
      return consent;
    }),
    withAiConsentDispatch: async <T>(
      userId: string,
      requirement: AiConsentDispatchRequirement,
      dispatch: (consent: AiConsent) => Promise<T>,
      signal?: AbortSignal,
    ) => withConsentLock(userId, async () => {
      if (signal?.aborted) throw new DispatchAbortedError();
      const item = entities.get(entityKey(userScope(userId), 'ai_consent', 'profile')) ?? null;
      const current = currentConsentFromItem(item);
      if (current === null || !current.enabled
        || (requirement.kind === 'home' && current.homeProvider !== requirement.provider)
        || (requirement.kind === 'dinner' && current.dinnerProvider !== requirement.provider)
        || (requirement.kind === 'chat' && (current.chatProvider !== requirement.provider || current.chatPolicyVersion !== requirement.policyVersion))) {
        throw new AiConsentRequiredError();
      }
      return dispatch(current);
    }),
    consumeDinner: async (userId, request) => {
      assertDinnerConsumptionRequest(request);
      const requestedScope = request.command.scope as Exclude<DinnerConsumptionCommand['scope'], 'guest'>;
      const initialScope = await resolveEntityScope(userId, 'pantry_lot', options, requestedScope);
      if (initialScope === null) throw new SyncMembershipRequiredError();
      return withPantryLock(scopeKey(initialScope), async () => {
        const scope = await resolveEntityScope(userId, 'pantry_lot', options, requestedScope);
        if (scope === null || scopeKey(scope) !== scopeKey(initialScope)) throw new SyncMembershipRequiredError();
        const requestDigest = dinnerConsumptionRequestDigest(request);
        const priorOperationId = dinnerOperationByEntry.get(dinnerEntryKey(scope, request.command.entryId));
        const prior = dinnerReceiptsByOperation.get(request.command.operationId)
          ?? (priorOperationId === undefined ? undefined : dinnerReceiptsByOperation.get(priorOperationId));
        if (prior !== undefined) {
          if (prior.receipt.operationId !== request.command.operationId
            || prior.receipt.entryId !== request.command.entryId
            || prior.receipt.scope !== scopeLabel(scope)
            || prior.requestDigest !== requestDigest) throw new DinnerConsumptionConflictError();
          const entryItem = entities.get(entityKey(scope, 'dinner_entry', request.command.entryId));
          if (entryItem === undefined || entryItem.deleted || !isDinnerEntry(entryItem.payload)) throw new DinnerConsumptionConflictError();
          const eventItem = entities.get(entityKey(scope, 'cook_event', request.command.entryId));
          const cookEvent = eventItem !== undefined && !eventItem.deleted && eventItem.payload !== null
            ? eventItem.payload as CookEvent : undefined;
          const currentItems = [...entities.entries()].filter(([key]) => entityScopeFor(scope, key)).map(([, item]) => item);
          return {
            duplicate: true,
            entry: entryItem.payload,
            ...(cookEvent === undefined ? {} : { cookEvent }),
            pantrySnapshot: pantrySnapshotFromStoredItems(currentItems),
            receipt: prior.receipt,
            plan: prior.receipt.plan,
          };
        }

        const entryKey = entityKey(scope, 'dinner_entry', request.command.entryId);
        const cookEventKey = entityKey(scope, 'cook_event', request.command.entryId);
        if (entities.has(entryKey) || entities.has(cookEventKey)) throw new DinnerConsumptionConflictError();
        const scopeItems = [...entities.entries()].filter(([key]) => entityScopeFor(scope, key));
        const pantryItems = scopeItems.filter(([, item]) => pantryTypes.has(item.entityType)).map(([, item]) => item);
        const lots = pantryItems.map(storedPantryLot).filter((lot): lot is PantryLot => lot !== null);
        const now = options.clock();
        const committedAt = now.toISOString();
        const plan = planPantryConsumption({ lots, command: request.command, updatedAt: committedAt });
        const digest = requestDigest;
        const changedItems: StoredSyncItem[] = [];
        const addChange = (
          entityType: SyncMutation['entityType'], entityId: string, payload: unknown | null, deleted: boolean,
        ): void => {
          const item: StoredSyncItem = {
            entityType,
            entityId,
            deviceId: 'api-dinner-consumption',
            payload,
            deleted,
            clientUpdatedAt: now,
            serverUpdatedAt: now,
            mutationId: randomUUID(),
            syncScope: scopeLabel(scope),
            serverSequence: ++sequence,
          };
          changedItems.push(item);
        };
        for (const lotId of plan.deleteLotIds) {
          const source = pantryItems.find((item) => storedPantryLot(item)?.id === lotId);
          if (source !== undefined) addChange(source.entityType, source.entityId, null, true);
        }
        for (const lot of plan.upsertLots) addChange('pantry_lot', lot.id, lot, false);
        const savedEntry: DinnerEntry = { ...request.entry, authorId: userId };
        addChange('dinner_entry', savedEntry.id, savedEntry, false);
        if (request.cookEvent !== undefined) addChange('cook_event', request.cookEvent.id, request.cookEvent, false);
        const receipt: DinnerConsumptionReceipt = {
          operationId: request.command.operationId,
          entryId: request.command.entryId,
          scope: scopeLabel(scope),
          committedAt,
          plan,
        };
        for (const item of changedItems) entities.set(entityKey(scope, item.entityType, item.entityId), item);
        const processedId = consumptionProcessedMutationId(request.command.operationId);
        processed.add(`${scopeKey(scope)}:${processedId}`);
        dinnerReceiptsByOperation.set(request.command.operationId, { receipt, requestDigest: digest });
        dinnerOperationByEntry.set(dinnerEntryKey(scope, request.command.entryId), request.command.operationId);
        const currentItems = [...entities.entries()].filter(([key]) => entityScopeFor(scope, key)).map(([, item]) => item);
        return {
          duplicate: false,
          entry: savedEntry,
          ...(request.cookEvent === undefined ? {} : { cookEvent: request.cookEvent }),
          pantrySnapshot: pantrySnapshotFromStoredItems(currentItems),
          receipt,
          plan,
        };
      });
    },
    applyMutation: async (userId, mutation) => {
      if (mutation.entityType === 'meal_plan_entry') throw new PlanCommandRequiredError();
      const apply = async (resolvedScope?: SyncScope | null) => {
        const prepared = prepareMutation(mutation, options);
        const scope = resolvedScope ?? await resolveEntityScope(userId, prepared.mutation.entityType, options, prepared.mutation.syncScope);
        if (scope === null) throw new SyncMembershipRequiredError();
        const processedKey = `${scopeKey(scope)}:${prepared.mutation.mutationId}`;
        if (processed.has(processedKey)) return { applied: false, change: null };
        const key = entityKey(scope, prepared.mutation.entityType, prepared.mutation.entityId);
        const existing = entities.get(key);
        if (prepared.mutation.entityType === 'ai_consent') {
          processed.add(processedKey);
          if (prepared.mutation.operation === 'upsert' && isAiConsent(prepared.mutation.payload)
            && prepared.mutation.payload.enabled) return { applied: false, change: null };

          const current = currentConsentFromItem(existing ?? null);
          const revision = consentRevisionFromItem(existing ?? null, current);
          const now = nextConsentTimestamp(options.clock, revision);
          const consent = applyAiConsentUpdate(current, { enabled: false }, now.toISOString());
          const item: StoredSyncItem = {
            entityType: 'ai_consent',
            entityId: 'profile',
            deviceId: prepared.mutation.deviceId,
            payload: consent,
            deleted: false,
            clientUpdatedAt: now,
            serverUpdatedAt: now,
            mutationId: prepared.mutation.mutationId,
            syncScope: `account:${userId}`,
            serverSequence: ++sequence,
          };
          entities.set(key, item);
          return { applied: true, change: toChange(item) };
        }
        const normalizedMutation = normalizeDiaryMutation(userId, prepared.mutation, existing ?? null);
        const normalizedPrepared = { ...prepared, mutation: normalizedMutation };
        processed.add(processedKey);
        const winsExisting = existing === undefined || wins(normalizedPrepared, existing);
        const staleRecipeLinkMutation = existing !== undefined && !winsExisting
          ? mergeStaleDinnerRecipeLinks(normalizedMutation, existing)
          : null;
        if (!winsExisting && staleRecipeLinkMutation === null) return { applied: false, change: null };
        const mutationToApply = staleRecipeLinkMutation ?? normalizedMutation;
        const item: StoredSyncItem = {
          entityType: mutationToApply.entityType,
          entityId: mutationToApply.entityId,
          deviceId: mutationToApply.deviceId,
          payload: mutationToApply.payload,
          deleted: mutationToApply.operation === 'delete',
          clientUpdatedAt: new Date(mutationToApply.clientUpdatedAt),
          serverUpdatedAt: prepared.serverUpdatedAt,
          mutationId: mutationToApply.mutationId,
          syncScope: scope.kind === 'house' ? `house:${scope.id}` : `account:${scope.id}`,
          serverSequence: ++sequence,
        };
        entities.set(key, item);
        return { applied: true, change: toChange(item) };
      };
      if (pantryItemTypes.has(mutation.entityType)) {
        const requested = await resolveEntityScope(userId, mutation.entityType, options, mutation.syncScope);
        if (requested === null) throw new SyncMembershipRequiredError();
        return withPantryLock(scopeKey(requested), async () => {
          const current = await resolveEntityScope(userId, mutation.entityType, options, mutation.syncScope);
          if (current === null || scopeKey(current) !== scopeKey(requested)) throw new SyncMembershipRequiredError();
          return apply(current);
        });
      }
      return mutation.entityType === 'ai_consent' ? withConsentLock(userId, apply) : apply();
    },
    readChanges: async (userId, cursor, limit, requestedScope, supportedEntityTypes, validateSupportedTypesForScope = true) => {
      const resolved = await resolveReadScopes(userId, options, requestedScope);
      if (validateSupportedTypesForScope && resolved.mode === 'account' && resolved.currentHouse !== null
        && supportedEntityTypes?.some(isSharedEntityType) === true) throw new SyncScopeInvalidError();
      if (validateSupportedTypesForScope && resolved.mode === 'house' && supportedEntityTypes?.some((type) => !isSharedEntityType(type)) === true) {
        throw new SyncScopeInvalidError();
      }
      const pending = houseMigrationPending.get(userId);
      if (pending !== undefined) {
        if (requestedScope === `account:${userId}`) {
          if (supportedEntityTypes?.some(isSharedEntityType) === true) throw new HouseMigrationPendingError();
        } else {
          throw new HouseMigrationPendingError();
        }
      }
      if (resolved.currentHouse !== null && supportedEntityTypes?.includes('meal_plan_entry') === true) {
        const currentHouse = resolved.currentHouse;
        const quarantined = [...mealPlanRecoveryQuarantines.values()].some((quarantine) =>
          quarantine.sourceAccountId === userId && quarantine.targetHouseId === currentHouse.id,
        );
        if (quarantined) throw new PlanMigrationQuarantinedError();
      }
      const keys = new Set(resolved.scopes.map(scopeKey));
      const isolateHouseMealPlan = requestedScope?.startsWith('house:') === true
        && supportedEntityTypes?.includes('meal_plan_entry') === true;
      return [...entities.entries()]
        .filter(([key, item]) => [...keys].some((scope) => key.startsWith(`${scope}:`))
          && (resolved.currentHouse === null
            || (resolved.mode === 'account' && !isSharedEntityType(item.entityType))
            || (resolved.mode === 'house' && isSharedEntityType(item.entityType))
            || (resolved.mode === 'composite'
              && ((item.syncScope === `account:${userId}` && !isSharedEntityType(item.entityType))
                || (item.syncScope === `house:${resolved.currentHouse.id}` && isSharedEntityType(item.entityType)))))
          && item.serverSequence > cursor
          && (supportedEntityTypes === undefined || supportedEntityTypes.includes(item.entityType))
          && (item.entityType !== 'meal_plan_entry' || planStateFromSyncItem(item) !== null)
          && (!isolateHouseMealPlan || item.entityType !== 'meal_plan_entry' || item.syncScope === requestedScope))
        .map(([, item]) => item)
        .sort((left, right) => left.serverSequence - right.serverSequence)
        .slice(0, limit)
        .map(toChange);
    },
    readAll: async (userId: string, expectedSharedScope?: SyncMutationScope) => {
      const resolved = await resolveReadScopes(userId, options);
      resolveScopeForCurrentMembership(userId, 'generated_recipe', resolved.currentHouse?.id ?? null, expectedSharedScope);
      const pending = houseMigrationPending.get(userId);
      if (pending !== undefined) throw new HouseMigrationPendingError();
      const keys = new Set(resolved.scopes.map(scopeKey));
      return [...entities.entries()]
        .filter(([key, item]) => [...keys].some((scope) => key.startsWith(`${scope}:`))
          && (resolved.currentHouse === null
            || (resolved.mode === 'account' && !isSharedEntityType(item.entityType))
            || (item.syncScope === `house:${resolved.currentHouse.id}` && isSharedEntityType(item.entityType))))
        .map(([, item]) => item)
        .sort((left, right) => left.serverSequence - right.serverSequence)
        .map(toChange);
    },
    readEntity: async (userId, entityType, entityId) => {
      const scope = await resolveEntityScope(userId, entityType, options);
      if (scope === null) return null;
      if (entityType === 'meal_plan_entry') {
        const pending = houseMigrationPending.get(userId);
        if (pending !== undefined) throw new HouseMigrationPendingError();
      }
      return entities.get(entityKey(scope, entityType, entityId)) ?? null;
    },
    mergeUserPantryToHouse: async (userId, houseId) => {
      const sourceScope = userScope(userId);
      const sourceRows = [...entities.entries()].filter(([key, item]) => entityScopeFor(sourceScope, key) && pantryTypes.has(item.entityType));
      return mergeMemoryPantry(
        userId,
        houseId,
        [],
        [],
        sourceRows,
        sourceRows.flatMap(([, item]) => [
          item.mutationId,
          guestMarkerForItem(item),
        ].filter((marker): marker is string => marker !== null)),
        `user:${userId}`,
      );
    },
    mergeGuestPantryToHouse: async (userId, houseId, input) => {
      const houseScope: SyncScope = { kind: 'house', id: houseId };
      const lotMarkers = input.lots.map((lot) => guestMarkerForLot(input.deviceId, lot));
      const pendingLots = input.lots.filter((lot, index) => !processed.has(`${scopeKey(houseScope)}:${lotMarkers[index]}`));
      const stapleMarkers = input.stapleIds.map((id) => `guest:${input.deviceId}:staple_preference:${id}:{"enabled":true}`);
      const pendingStaples = input.stapleIds.filter((id, index) => !processed.has(`${scopeKey(houseScope)}:${stapleMarkers[index]}`));
      return mergeMemoryPantry(
        userId,
        houseId,
        pendingLots,
        pendingStaples,
        [],
        [
          ...lotMarkers.filter((marker, index) => pendingLots.some((lot) => lot.id === input.lots[index]?.id)),
          ...stapleMarkers.filter((marker, index) => pendingStaples.includes(input.stapleIds[index]!)),
        ],
        `guest:${input.deviceId}`,
      );
    },
    mergeGuestDietProfileToHouse: async (userId, houseId, mutation) => {
      const valid = validateGuestDietProfileMutation(mutation);
      if (options.scopeResolverConfigured) {
        const currentScope = await options.scopeResolver(userId);
        if (currentScope?.kind !== 'house' || currentScope.id !== houseId) throw new SyncMembershipRequiredError();
      }
      const prepared = prepareMutation(valid, options);
      const houseScope: SyncScope = { kind: 'house', id: houseId };
      const processedKey = `${scopeKey(houseScope)}:${valid.mutationId}`;
      if (processed.has(processedKey)) return false;
      const key = entityKey(houseScope, 'diet_profile', 'profile');
      const existing = entities.get(key);
      const guestProfile = valid.payload as DietProfile;
      const merged = existing !== undefined && !existing.deleted
        ? mergeDietProfiles(existing.payload, guestProfile) ?? guestProfile
        : guestProfile;
      processed.add(processedKey);
      entities.set(key, {
        entityType: 'diet_profile',
        entityId: 'profile',
        deviceId: valid.deviceId,
        payload: merged,
        deleted: false,
        clientUpdatedAt: new Date(prepared.mutation.clientUpdatedAt),
        serverUpdatedAt: prepared.serverUpdatedAt,
        mutationId: valid.mutationId,
        syncScope: `house:${houseId}`,
        serverSequence: ++sequence,
      });
      return true;
    },
    migrateUserSharedDataToHouse: async (userId, houseId, pendingAccountMutations = []) => {
      if (options.scopeResolverConfigured) {
        const activeScope = await options.scopeResolver(userId);
        if (activeScope?.kind !== 'house' || activeScope.id !== houseId) throw new SyncMembershipRequiredError();
      }
      const entitiesBefore = new Map(entities);
      const processedBefore = new Set(processed);
      const dinnerReceiptsBefore = new Map(dinnerReceiptsByOperation);
      const dinnerEntriesBefore = new Map(dinnerOperationByEntry);
      const planManualOrdersBefore = new Map(planManualOrders);
      const recoveryConflictsBefore = new Map(mealPlanRecoveryConflicts);
      const recoveryBySourceBefore = new Map(mealPlanRecoveryBySource);
      const recoveryQuarantinesBefore = new Map(mealPlanRecoveryQuarantines);
      const sequenceBefore = sequence;
      try {
        const sourceScope = userScope(userId);
        // Stage offline account mutations in their original namespace, then run
        // the existing semantic migration (pantry re-key, conservative diet).
        // Never replay them as ordinary house-scoped LWW upserts.
        for (const mutation of validatePendingAccountMutations(userId, pendingAccountMutations, isSharedEntityType)) {
        const prepared = prepareMutation(mutation, options);
        const processedKey = `${scopeKey(sourceScope)}:${mutation.mutationId}`;
        if (processed.has(processedKey)) continue;
        const key = entityKey(sourceScope, mutation.entityType, mutation.entityId);
        const existing = entities.get(key);
        const normalized = normalizeDiaryMutation(userId, prepared.mutation, existing ?? null);
        const normalizedPrepared = { ...prepared, mutation: normalized };
        processed.add(processedKey);
        if (existing !== undefined && !wins(normalizedPrepared, existing)) continue;
        entities.set(key, {
          entityType: normalized.entityType,
          entityId: normalized.entityId,
          deviceId: normalized.deviceId,
          payload: normalized.payload,
          deleted: normalized.operation === 'delete',
          clientUpdatedAt: new Date(normalized.clientUpdatedAt),
          serverUpdatedAt: prepared.serverUpdatedAt,
          mutationId: normalized.mutationId,
          syncScope: `account:${userId}`,
          serverSequence: ++sequence,
        });
      }
      const personalPrefix = `${scopeKey(sourceScope)}:`;
      const houseScope: SyncScope = { kind: 'house', id: houseId };
      const pantrySourceRows = [...entities.entries()].filter(([key, item]) => (
        entityScopeFor(sourceScope, key) && pantryTypes.has(item.entityType)
      ));
      mergeMemoryPantry(
        userId,
        houseId,
        [],
        [],
        pantrySourceRows,
        pantrySourceRows.flatMap(([, item]) => [
          item.mutationId,
          guestMarkerForItem(item),
        ].filter((marker): marker is string => marker !== null)),
        `user:${userId}`,
      );

      const migrateMealPlanData = async (): Promise<void> => {
        if (options.scopeResolverConfigured) {
          const activeScope = await options.scopeResolver(userId);
          if (activeScope?.kind !== 'house' || activeScope.id !== houseId) throw new SyncMembershipRequiredError();
        }
        const accountPlanPrefix = `${scopeKey(sourceScope)}:meal_plan_entry:`;
        const accountPlanRows = [...entities.entries()].filter(([key, item]) =>
          key.startsWith(accountPlanPrefix) && item.entityType === 'meal_plan_entry');
        for (const [sourceKey, sourceItem] of accountPlanRows) {
          const sourceState = planStateFromSyncItem(sourceItem);
          if (sourceState === null) continue;
          const sourcePlanKey = `${scopeKey(sourceScope)}:${sourceState.date}`;
          const sourceManualOrder = planManualOrders.get(sourcePlanKey) ?? null;
          if ((sourceState.kind === 'manual' || sourceState.kind === 'deleted') && sourceManualOrder === null) continue;

          const targetKey = entityKey(houseScope, 'meal_plan_entry', sourceState.date);
          const targetItem = entities.get(targetKey);
          const currentState = planStateFromSyncItem(targetItem ?? null);
          const targetPlanKey = `${scopeKey(houseScope)}:${sourceState.date}`;
          const targetManualOrder = planManualOrders.get(targetPlanKey) ?? null;
          const quarantineMigrationSource = (reasonCode: string): void => {
            const rawSourceState = structuredClone(sourceState);
            const rawSourceProjection = mealPlanProjectionSnapshot(sourceItem);
            const rawTargetState = currentState === null ? null : structuredClone(currentState);
            const rawTargetProjection = targetItem === undefined ? null : mealPlanProjectionSnapshot(targetItem);
            const evidence = {
              sourceAccountId: userId,
              targetHouseId: houseId,
              planDate: sourceState.date,
              reasonCode,
              rawSourceState,
              rawSourceProjection,
              rawTargetState,
              rawTargetProjection,
            };
            const fingerprint = mealPlanMigrationQuarantineFingerprint(evidence);
            if (!mealPlanRecoveryQuarantines.has(fingerprint)) {
              mealPlanRecoveryQuarantines.set(fingerprint, {
                id: randomUUID(),
                ...evidence,
                fingerprint,
                createdAt: options.clock().toISOString(),
              });
            }
            entities.delete(sourceKey);
            planManualOrders.delete(sourcePlanKey);
          };
          // A pending retry must complete the migration of this account's data:
          // quarantine only applies to fresh migrations, not to a retry already in flight.
          const isPendingRetry = houseMigrationPending.has(userId);
          if (sourceState.kind === 'automatic'
            && (sourceState.date !== sourceItem.entityId || sourceItem.syncScope !== `account:${userId}`)) {
            quarantineMigrationSource('source_projection_inconsistent');
            continue;
          }
          if (targetItem !== undefined && currentState === null) {
            if (sourceState.kind === 'automatic') quarantineMigrationSource('target_projection_inconsistent');
            continue;
          }
          if (currentState !== null && (currentState.kind === 'manual' || currentState.kind === 'deleted')
            && targetManualOrder === null && sourceState.kind !== 'automatic') continue;

          const sourceIsManual = sourceState.kind === 'manual' || sourceState.kind === 'deleted';
          // Non-automatic account data cannot be bound to a verified migration command:
          // quarantine the raw evidence and remove the account rows atomically.
          if (sourceIsManual && sourceManualOrder === null) {
            quarantineMigrationSource('manual_tuple_missing');
            continue;
          }
          if (sourceIsManual && !isPendingRetry) {
            if (currentState === null) {
              quarantineMigrationSource('source_projection_inconsistent');
              continue;
            }
            if (targetItem !== undefined && targetManualOrder !== null
              && compareManualPlanOrders(sourceManualOrder!, targetManualOrder) <= 0) {
              quarantineMigrationSource('target_projection_inconsistent');
              continue;
            }
          }

          const appliesState = currentState === null || (sourceIsManual && sourceManualOrder !== null
            && (targetManualOrder === null || compareManualPlanOrders(sourceManualOrder, targetManualOrder) > 0));
          const losingManualChoice = !appliesState && sourceIsManual && sourceManualOrder !== null
            && currentState !== null && targetManualOrder !== null
            && compareManualPlanOrders(sourceManualOrder, targetManualOrder) <= 0;
          const losingAutomaticProposal = !appliesState && currentState !== null && sourceState.kind === 'automatic';
          if (losingManualChoice || losingAutomaticProposal) {
            const sourceNow = entities.get(sourceKey);
            const sourceNowState = planStateFromSyncItem(sourceNow ?? null);
            if (sourceNow === undefined || sourceNowState?.revision !== sourceState.revision
              || sourceNow.mutationId !== sourceItem.mutationId || sourceNow.serverSequence !== sourceItem.serverSequence) {
              throw new PlanRecoveryRevisionConflictError();
            }
            const originalCommand = losingManualChoice
              ? manualPlanCommandFromMigration(
                `account:${userId}`,
                sourceState.date,
                sourceState.kind as 'manual' | 'deleted',
                sourceState.recipeId,
                sourceManualOrder!,
              )
              : verifiedAutomaticMigrationCommand(
                planReceipts.get(planReceiptKey(sourceScope, userId, sourceItem.mutationId)),
                userId,
                sourceState,
                sourceItem,
              );
            if (originalCommand === null) {
              quarantineMigrationSource('automatic_command_unverified');
              continue;
            }
            const recoveryKey = mealPlanMigrationConflictKey(houseId, userId, sourceState.date, sourceState.revision);
            const priorId = mealPlanRecoveryBySource.get(recoveryKey);
            const prior = priorId === undefined ? undefined : mealPlanRecoveryConflicts.get(priorId);
            if (prior !== undefined) {
              if (planCommandDigest(prior.originalCommand) !== planCommandDigest(originalCommand)) {
                throw new PlanRecoveryResolutionReusedError();
              }
            } else {
              const createdAt = options.clock().toISOString();
              const conflict: StoredMealPlanMigrationConflict = {
                id: randomUUID(),
                sourceAccountId: userId,
                targetHouseId: houseId,
                planDate: sourceState.date,
                sourceRevision: sourceState.revision,
                sourceProjectionMutationId: sourceItem.mutationId,
                sourceDeviceId: sourceItem.deviceId,
                sourceClientUpdatedAt: sourceItem.clientUpdatedAt.toISOString(),
                sourceServerUpdatedAt: sourceItem.serverUpdatedAt.toISOString(),
                sourceState: structuredClone(sourceState),
                sourceProjection: mealPlanProjectionSnapshot(sourceItem),
                targetRevisionAtStaging: currentState.revision,
                targetStateAtStaging: structuredClone(currentState),
                originalCommand,
                createdAt,
                status: 'pending',
                resolutionDigest: null,
                resolutionCommand: null,
                resolutionResult: null,
                resolvedByUserId: null,
                resolvedAt: null,
              };
              mealPlanRecoveryConflicts.set(conflict.id, conflict);
              mealPlanRecoveryBySource.set(recoveryKey, conflict.id);
            }
            entities.delete(sourceKey);
            planManualOrders.delete(sourcePlanKey);
            continue;
          }
          if (!appliesState) continue;

          const now = options.clock();
          const serverSequence = ++sequence;
          const nextState = createPlanState(sourceState.date, randomUUID(), serverSequence, sourceState.kind, sourceState.recipeId);
          const nextItem: StoredSyncItem = {
            ...sourceItem,
            entityType: 'meal_plan_entry',
            entityId: sourceState.date,
            payload: nextState,
            deleted: false,
            serverUpdatedAt: now,
            syncScope: `house:${houseId}`,
            serverSequence,
          };
          entities.set(targetKey, nextItem);
          if (sourceManualOrder !== null) planManualOrders.set(targetPlanKey, sourceManualOrder);
          entities.delete(sourceKey);
          planManualOrders.delete(sourcePlanKey);
        }
      }

      await withMealPlanLock(scopeKey(sourceScope), async () => {
        await withMealPlanLock(scopeKey(houseScope), migrateMealPlanData);
      });

      for (const [key, personalItem] of [...entities.entries()]) {
        if (!key.startsWith(personalPrefix)
          || pantryTypes.has(personalItem.entityType)
          || personalItem.entityType === 'meal_plan_entry'
          || !AUTO_MIGRATED_ENTITY_TYPES.has(personalItem.entityType)) continue;
        const targetKey = entityKey(houseScope, personalItem.entityType, personalItem.entityId);
        const existing = entities.get(targetKey);
        const incoming: PreparedMutation = {
          mutation: {
            mutationId: personalItem.mutationId,
            deviceId: personalItem.deviceId,
            entityType: personalItem.entityType,
            entityId: personalItem.entityId,
            operation: personalItem.deleted ? 'delete' : 'upsert',
            payload: personalItem.payload,
            clientUpdatedAt: personalItem.clientUpdatedAt.toISOString(),
          },
          serverUpdatedAt: personalItem.serverUpdatedAt,
        };
        const mergedDietProfile = personalItem.entityType === 'diet_profile'
          && existing !== undefined
          && !personalItem.deleted
          && !existing.deleted
          ? mergeDietProfiles(existing.payload, personalItem.payload)
          : null;
        if (mergedDietProfile !== null) {
          const winner: StoredSyncItem = wins(incoming, existing!) ? personalItem : existing!;
          entities.set(targetKey, {
            ...winner,
            payload: mergedDietProfile,
            deleted: false,
            syncScope: `house:${houseId}`,
            serverSequence: ++sequence,
          });
        } else if ((existing === undefined || wins(incoming, existing))
          && !shouldPreserveLiveHouseDietProfile(personalItem.entityType, personalItem.deleted, existing ?? null)) {
          entities.set(targetKey, {
            ...personalItem,
            syncScope: `house:${houseId}`,
            serverSequence: ++sequence,
          });
        }
        entities.delete(key);
      }
      const accountScope = scopeLabel(sourceScope);
      const houseLabel = scopeLabel(houseScope);
      for (const [operationId, stored] of dinnerReceiptsByOperation) {
        if (stored.receipt.scope !== accountScope) continue;
        const moved: DinnerConsumptionReceipt = { ...stored.receipt, scope: houseLabel };
        dinnerReceiptsByOperation.set(operationId, { ...stored, receipt: moved });
        dinnerOperationByEntry.delete(dinnerEntryKey(sourceScope, stored.receipt.entryId));
        dinnerOperationByEntry.set(dinnerEntryKey(houseScope, stored.receipt.entryId), operationId);
        const processedId = consumptionProcessedMutationId(operationId);
        processed.delete(`${scopeKey(sourceScope)}:${processedId}`);
        processed.add(`${scopeKey(houseScope)}:${processedId}`);
      }
      } catch (error) {
        entities.clear();
        for (const [key, item] of entitiesBefore) entities.set(key, item);
        processed.clear();
        for (const marker of processedBefore) processed.add(marker);
        dinnerReceiptsByOperation.clear();
        for (const [operationId, receipt] of dinnerReceiptsBefore) dinnerReceiptsByOperation.set(operationId, receipt);
        dinnerOperationByEntry.clear();
        for (const [entryId, operationId] of dinnerEntriesBefore) dinnerOperationByEntry.set(entryId, operationId);
        planManualOrders.clear();
        for (const [key, order] of planManualOrdersBefore) planManualOrders.set(key, order);
        mealPlanRecoveryConflicts.clear();
        for (const [key, conflict] of recoveryConflictsBefore) mealPlanRecoveryConflicts.set(key, conflict);
        mealPlanRecoveryBySource.clear();
        for (const [key, conflictId] of recoveryBySourceBefore) mealPlanRecoveryBySource.set(key, conflictId);
        mealPlanRecoveryQuarantines.clear();
        for (const [key, quarantine] of recoveryQuarantinesBefore) mealPlanRecoveryQuarantines.set(key, quarantine);
        sequence = sequenceBefore;
        throw error;
      }
    },
    copyHouseSharedDataToUser: async (userId, houseId) => {
      // Mirror of the database copy-back (#98): snapshot shared house
      // entities into the departing member's personal scope, house rows
      // untouched, LWW guard for newer personal rows, idempotent re-runs.
      const houseScope: SyncScope = { kind: 'house', id: houseId };
      const targetScope = userScope(userId);
      const houseRows = [...entities.entries()].filter(([key, item]) => (
        entityScopeFor(houseScope, key) && AUTO_MIGRATED_ENTITY_TYPES.has(item.entityType)
      ));
      for (const [, houseItem] of houseRows) {
        const key = entityKey(targetScope, houseItem.entityType, houseItem.entityId);
        const existing = entities.get(key);
        if (existing !== undefined && existing.mutationId !== houseItem.mutationId) {
          const incoming = {
            mutation: {
              mutationId: houseItem.mutationId,
              deviceId: houseItem.deviceId,
              entityType: houseItem.entityType,
              entityId: houseItem.entityId,
              operation: houseItem.deleted ? 'delete' as const : 'upsert' as const,
              payload: houseItem.payload,
              clientUpdatedAt: houseItem.clientUpdatedAt.toISOString(),
            },
            serverUpdatedAt: houseItem.serverUpdatedAt,
          };
          if (!wins(incoming, existing)) continue;
        }
        entities.set(key, {
          ...structuredClone(houseItem),
          syncScope: `account:${userId}`,
          serverSequence: ++sequence,
        });
        if (pantryItemTypes.has(houseItem.entityType)) {
          for (const marker of [
            houseItem.mutationId,
            userSourceLotMarkerForItem(userId, houseItem),
            accountSourceLotRevisionMarkerForItem(userId, houseItem, null),
          ]) {
            if (marker !== null) processed.add(`${scopeKey(houseScope)}:${marker}`);
          }
        }
        if (houseItem.entityType === 'meal_plan_entry') {
          const houseOrder = planManualOrders.get(`${scopeKey(houseScope)}:${houseItem.entityId}`);
          if (houseOrder !== undefined) {
            planManualOrders.set(`${scopeKey(targetScope)}:${houseItem.entityId}`, structuredClone(houseOrder));
          }
        }
      }
    },
    readHouseMigrationPending: async (userId) => {
      const pending = houseMigrationPending.get(userId);
      return pending === undefined ? null : { houseId: pending.houseId };
    },
    setHouseMigrationPending: async (userId, houseId) => {
      houseMigrationPending.set(userId, { houseId, createdAt: options.clock() });
    },
    clearHouseMigrationPending: async (userId) => {
      houseMigrationPending.delete(userId);
    },
  };
};

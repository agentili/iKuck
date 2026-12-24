import { HOUSE_SYNC_ENTITY_TYPES } from '@ikuck/shared/contracts';
import type { SyncMutation, SyncMutationScope } from '@ikuck/shared/contracts';
export type { SyncMutationScope };
import type { PlanCommand, PlanResult, PlanState, SyncChange } from '@ikuck/shared/contracts';
import type { AiConsent, AiRecipeProvider, PantryLot } from '@ikuck/shared/contracts';

export interface StoredSyncItem {
  entityType: SyncMutation['entityType'];
  entityId: string;
  deviceId: string;
  payload: unknown | null;
  deleted: boolean;
  clientUpdatedAt: Date;
  serverUpdatedAt: Date;
  mutationId: string;
  syncScope?: SyncMutation['syncScope'];
  serverSequence: number;
}

export interface MealPlanMigrationProjectionSnapshot {
  [key: string]: unknown;
  entityType: 'meal_plan_entry';
  entityId: string;
  deviceId: string;
  payload: unknown | null;
  deleted: boolean;
  clientUpdatedAt: string;
  serverUpdatedAt: string;
  mutationId: string;
  syncScope?: SyncMutation['syncScope'];
  serverSequence: number;
}

export interface AppliedSyncMutation {
  applied: boolean;
  change: SyncChange | null;
}

export interface SyncRepositoryLogger {
  warn: (message: string) => void;
}

export interface SyncRepositoryOptions {
  clock?: () => Date;
  logger?: SyncRepositoryLogger;
  maxClientClockSkewMs?: number;
  mealPlanV2Enabled?: boolean;
  scopeResolver?: (userId: string) => Promise<SyncScope | null>;
}

export type SyncScope =
  | { kind: 'user'; id: string }
  | { kind: 'house'; id: string };

export interface MealPlanImportReceipt extends PlanResult {
  sourceAccountId: string;
  source: 'guest' | 'account';
  sourceId: string;
  localRevision: string;
  targetScope: SyncMutationScope;
  commandDigest: string;
}

export interface MealPlanMigrationConflict {
  id: string;
  sourceAccountId: string;
  targetHouseId: string;
  planDate: string;
  sourceRevision: string;
  sourceProjectionMutationId: string;
  sourceDeviceId: string;
  sourceClientUpdatedAt: string;
  sourceServerUpdatedAt: string;
  sourceState: PlanState | null;
  sourceProjection: MealPlanMigrationProjectionSnapshot | null;
  targetRevisionAtStaging: string;
  targetStateAtStaging: PlanState;
  originalCommand: PlanCommand;
  createdAt: string;
}

import type { MealPlanMigrationQuarantineView } from './internalTypes.js';

export type MealPlanRecoveryEntry = MealPlanMigrationConflict | MealPlanMigrationQuarantineView;

export type MealPlanRecoveryResolution = {
  expectedSourceRevision: string;
  expectedTargetRevision: string;
  command: PlanCommand;
};

export type MealPlanImportBinding = Omit<MealPlanImportReceipt, keyof PlanResult>;

import { type ManualPlanOrder } from '../mealPlan/stateMachine.js';

export { type ManualPlanOrder };

export const canonicalJson = (value: unknown): string => {
  const normalize = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(normalize);
    if (typeof item !== 'object' || item === null) return item;
    return Object.fromEntries(Object.entries(item).sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => [key, normalize(nested)]));
  };
  return JSON.stringify(normalize(value));
};

export interface PreparedMutation {
  mutation: SyncMutation;
  serverUpdatedAt: Date;
}

export interface SyncRepository extends DinnerConsumptionRepository {
  applyMutation: (userId: string, mutation: SyncMutation) => Promise<AppliedSyncMutation>;
  applyMealPlanCommand: (userId: string, command: PlanCommand) => Promise<PlanResult>;
  importMealPlanCommand: (
    userId: string,
    source: 'guest' | 'account',
    sourceId: string,
    localRevision: string,
    command: PlanCommand,
  ) => Promise<MealPlanImportReceipt>;
  readMealPlanStates: (userId: string, scope: SyncMutationScope, dates: readonly string[]) => Promise<{
    version: 2;
    states: Array<{ date: string; state: PlanState | null }>;
  }>;
  readMealPlanRecovery: (userId: string) => Promise<MealPlanRecoveryEntry[]>;
  resolveMealPlanRecovery: (userId: string, conflictId: string, resolution: MealPlanRecoveryResolution) => Promise<PlanResult>;
  isMealPlanV2Enabled: () => Promise<boolean>;
  updateAiConsent: (userId: string, update: AiConsentUpdate) => Promise<AiConsent>;
  withAiConsentDispatch: <T>(
    userId: string,
    requirement: AiConsentDispatchRequirement,
    dispatch: (consent: AiConsent) => Promise<T>,
    signal?: AbortSignal,
  ) => Promise<T>;
  readChanges: (
    userId: string,
    cursor: number,
    limit: number,
    requestedScope?: SyncMutation['syncScope'],
    supportedEntityTypes?: readonly SyncMutation['entityType'][],
    validateSupportedTypesForScope?: boolean,
  ) => Promise<SyncChange[]>;
  readAll: (userId: string, expectedSharedScope?: SyncMutationScope) => Promise<SyncChange[]>;
  readEntity: (userId: string, entityType: SyncMutation['entityType'], entityId: string) => Promise<StoredSyncItem | null>;
  migrateUserSharedDataToHouse: (userId: string, houseId: string, pendingAccountMutations?: readonly SyncMutation[]) => Promise<void>;
  copyHouseSharedDataToUser: (userId: string, houseId: string) => Promise<void>;
  readHouseMigrationPending: (userId: string) => Promise<{ houseId: string } | null>;
  setHouseMigrationPending: (userId: string, houseId: string) => Promise<void>;
  clearHouseMigrationPending: (userId: string) => Promise<void>;
  mergeUserPantryToHouse: (userId: string, houseId: string) => Promise<PantryMergeSummary>;
  mergeGuestPantryToHouse: (userId: string, houseId: string, input: {
    deviceId: string;
    lots: PantryLot[];
    stapleIds: string[];
  }) => Promise<PantryMergeSummary>;
  mergeGuestDietProfileToHouse: (userId: string, houseId: string, mutation: SyncMutation) => Promise<boolean>;
}

import type { DinnerConsumptionRepository } from '../pantry/consumptionService.js';
import type { PantryMergeSummary } from '@ikuck/shared/pantryMerge';

export interface AiConsentUpdate {
  enabled?: boolean;
  homeProvider?: AiRecipeProvider | null;
  dinnerProvider?: AiRecipeProvider | null;
  chatProvider?: AiRecipeProvider | null;
  chatPolicyVersion?: 'chef-chat-v1';
  imagePolicyVersion?: 'recipe-images-v1' | 'recipe-images-v2';
  imageProvider?: AiRecipeProvider;
  expectedRevision?: string;
}

export type AiConsentDispatchRequirement =
  | { kind: 'home'; provider: AiRecipeProvider }
  | { kind: 'dinner'; provider: AiRecipeProvider }
  | { kind: 'chat'; provider: AiRecipeProvider; policyVersion: 'chef-chat-v1' };

const HOUSE_SYNC_ENTITY_TYPES_SET: ReadonlySet<SyncMutation['entityType']> = new Set(HOUSE_SYNC_ENTITY_TYPES);

export const isSharedEntityType = (entityType: SyncMutation['entityType']): boolean =>
  HOUSE_SYNC_ENTITY_TYPES_SET.has(entityType);

export const DEFAULT_MAX_CLIENT_CLOCK_SKEW_MS = 5 * 60 * 1000;
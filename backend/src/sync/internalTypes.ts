import type { SyncRepositoryOptions } from './types.js';
import type { MealPlanImportBinding } from './types.js';
import type { PlanCommand, PlanResult, PlanState } from '@ikuck/shared/contracts';
import type { MealPlanMigrationProjectionSnapshot } from './types.js';
import { type ManualPlanOrder } from '../mealPlan/stateMachine.js';

/**
 * Internal types used only by the sync repository implementation.
 * These are not part of the public SyncRepository interface.
 */

export interface MealPlanStateRow {
  planDate: string;
  revision: string;
  kind: 'automatic' | 'manual' | 'deleted';
  recipeId: string | null;
  serverSequence: number;
  manualClientAt: Date | null;
  manualServerAt: Date | null;
  manualDeviceId: string | null;
  manualOperationId: string | null;
}

export interface StoredMealPlanMigrationConflict {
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
  status: 'pending' | 'resolved';
  resolutionDigest: string | null;
  resolutionCommand: PlanCommand | null;
  resolutionResult: PlanResult | null;
  resolvedByUserId: string | null;
  resolvedAt: string | null;
}

export interface StoredMealPlanMigrationQuarantine {
  id: string;
  sourceAccountId: string;
  targetHouseId: string;
  planDate: string;
  reasonCode: string;
  fingerprint: string;
  rawSourceState: unknown | null;
  rawSourceProjection: unknown | null;
  rawTargetState: unknown | null;
  rawTargetProjection: unknown | null;
  createdAt: string;
}

export interface MealPlanMigrationQuarantineView {
  planDate: string;
  reasonCode: string;
  sourceSnapshot: { state: PlanState | null; projection: MealPlanMigrationProjectionSnapshot | null };
  targetSnapshot: { state: PlanState | null; projection: MealPlanMigrationProjectionSnapshot | null };
  observed: { manualTuple: ManualPlanOrder | null; command: PlanCommand | null };
  createdAt: string;
}

export type StoredMealPlanReceipt = {
  requestDigest: string;
  commandDigest: string;
  command: PlanCommand;
  binding: MealPlanImportBinding | null;
  result: PlanResult;
};

export type ResolvedSyncRepositoryOptions = Required<SyncRepositoryOptions> & {
  scopeResolverConfigured: boolean;
};
import type { PlanCommand, PlanState, SyncMutationScope } from '@ikuck/shared/contracts';
import type { SyncScope } from './types.js';
import { assertPlanCommand, PlanCommandValidationError, PlanOperationIdReusedError } from '../mealPlan/validation.js';
import { createHash } from 'node:crypto';
import { canonicalJson, type ManualPlanOrder } from './types.js';
import type { MealPlanStateRow } from './internalTypes.js';

export const isPlanStatePayload = (payload: unknown): payload is PlanState => {
  if (typeof payload !== 'object' || payload === null) return false;
  const candidate = payload as Record<string, unknown>;
  return typeof candidate.date === 'string'
    && typeof candidate.revision === 'string'
    && typeof candidate.serverSequence === 'number'
    && Number.isSafeInteger(candidate.serverSequence)
    && (candidate.kind === 'automatic' || candidate.kind === 'manual' || candidate.kind === 'deleted')
    && (candidate.kind === 'deleted' ? candidate.recipeId === null : typeof candidate.recipeId === 'string');
};

export const createPlanState = (
  date: string,
  revision: string,
  serverSequence: number,
  kind: string,
  recipeId: string | null | undefined,
): PlanState => {
  if (kind === 'deleted' && recipeId === null) return { date, revision, serverSequence, kind: 'deleted', recipeId: null };
  if ((kind === 'automatic' || kind === 'manual') && typeof recipeId === 'string') {
    return { date, revision, serverSequence, kind, recipeId };
  }
  throw new Error('Meal-plan state is inconsistent');
};

export const planStateFromSyncItem = (item: import('./types.js').StoredSyncItem | null): PlanState | null => {
  if (item === null || item.deleted || item.entityType !== 'meal_plan_entry' || !isPlanStatePayload(item.payload)) return null;
  return { ...item.payload, serverSequence: item.serverSequence };
};

export const manualPlanOrderFromStateRow = (
  row: MealPlanStateRow | null | undefined,
): ManualPlanOrder | null => row === null || row === undefined
  || row.manualClientAt === null || row.manualServerAt === null
  || row.manualDeviceId === null || row.manualOperationId === null
  ? null
  : {
    clientUpdatedAt: row.manualClientAt.toISOString(),
    serverUpdatedAt: row.manualServerAt.toISOString(),
    deviceId: row.manualDeviceId,
    operationId: row.manualOperationId,
  };

export const planStateFromDatabaseRow = (
  row: MealPlanStateRow,
  serverSequence: number,
): PlanState => createPlanState(row.planDate, row.revision, serverSequence, row.kind, row.recipeId);

export const planCommandDigest = (command: PlanCommand): string => createHash('sha256')
  .update(canonicalJson(command))
  .digest('hex');

export const planRecoveryResolutionDigest = (resolution: import('./types.js').MealPlanRecoveryResolution): string => createHash('sha256')
  .update(canonicalJson(resolution))
  .digest('hex');

export const mealPlanMigrationConflictKey = (houseId: string, userId: string, date: string, revision: string): string =>
  JSON.stringify([houseId, userId, date, revision]);

export const manualPlanCommandFromMigration = (
  scope: SyncMutationScope,
  date: string,
  kind: 'manual' | 'deleted',
  recipeId: string | null,
  order: ManualPlanOrder,
): PlanCommand => assertPlanCommand(kind === 'deleted' ? {
  version: 2,
  scope,
  date,
  operationId: order.operationId,
  deviceId: order.deviceId,
  clientUpdatedAt: order.clientUpdatedAt,
  action: 'manual_delete',
} : {
  version: 2,
  scope,
  date,
  operationId: order.operationId,
  deviceId: order.deviceId,
  clientUpdatedAt: order.clientUpdatedAt,
  action: 'manual_set',
  recipeId,
});

export const planScopeType = (scope: SyncScope): 'user' | 'house' => scope.kind === 'house' ? 'house' : 'user';

export const mealPlanProjectionSnapshot = (item: import('./types.js').StoredSyncItem): import('./types.js').MealPlanMigrationProjectionSnapshot => ({
  entityType: 'meal_plan_entry',
  entityId: item.entityId,
  deviceId: item.deviceId,
  payload: structuredClone(item.payload),
  deleted: item.deleted,
  clientUpdatedAt: item.clientUpdatedAt.toISOString(),
  serverUpdatedAt: item.serverUpdatedAt.toISOString(),
  mutationId: item.mutationId,
  ...(item.syncScope === undefined ? {} : { syncScope: item.syncScope }),
  serverSequence: item.serverSequence,
});

export const jsonSnapshot = (value: unknown): unknown => value === null
  ? null
  : JSON.parse(JSON.stringify(value)) as unknown;

export const mealPlanMigrationQuarantineFingerprint = (value: {
  sourceAccountId: string;
  targetHouseId: string;
  planDate: string;
  reasonCode: string;
  rawSourceState: unknown | null;
  rawSourceProjection: unknown | null;
  rawTargetState: unknown | null;
  rawTargetProjection: unknown | null;
}): string => createHash('sha256').update(canonicalJson(value)).digest('hex');

export const createMealPlanImportBinding = (
  sourceAccountId: string,
  source: 'guest' | 'account',
  sourceId: string,
  localRevision: string,
  command: PlanCommand,
): import('./types.js').MealPlanImportBinding => {
  if ((source !== 'guest' && source !== 'account')
    || typeof sourceId !== 'string' || sourceId.length < 1 || sourceId.length > 128
    || typeof localRevision !== 'string' || localRevision.length < 1 || localRevision.length > 128) {
    throw new PlanCommandValidationError();
  }
  return {
    sourceAccountId,
    source,
    sourceId,
    localRevision,
    targetScope: command.scope,
    commandDigest: planCommandDigest(command),
  };
};

export const planImportRequestDigest = (binding: import('./types.js').MealPlanImportBinding): string => createHash('sha256')
  .update(canonicalJson(binding))
  .digest('hex');

export const verifiedAutomaticMigrationCommand = (
  receipt: import('./internalTypes.js').StoredMealPlanReceipt | undefined,
  userId: string,
  sourceState: PlanState,
  sourceProjection: import('./types.js').StoredSyncItem,
): PlanCommand | null => {
  if (receipt === undefined || sourceState.kind !== 'automatic') return null;
  let command: PlanCommand;
  try {
    command = assertPlanCommand(receipt.command);
  } catch {
    return null;
  }
  const digest = planCommandDigest(command);
  const provesReceipt = receipt.binding === null
    ? receipt.requestDigest === digest && receipt.commandDigest === digest
    : receipt.binding.sourceAccountId === userId
      && receipt.binding.targetScope === `account:${userId}`
      && receipt.binding.commandDigest === digest
      && receipt.requestDigest === planImportRequestDigest(receipt.binding)
      && receipt.commandDigest === digest;
  const resultState = receipt.result.current;
  if (!provesReceipt
    || command.scope !== `account:${userId}`
    || command.date !== sourceState.date
    || command.operationId !== sourceProjection.mutationId
    || command.deviceId !== sourceProjection.deviceId
    || (command.action !== 'auto_create' && command.action !== 'explicit_regenerate')
    || receipt.result.outcome !== 'applied'
    || receipt.result.operationId !== command.operationId
    || resultState === null
    || canonicalJson(resultState) !== canonicalJson(sourceState)
    || sourceProjection.entityType !== 'meal_plan_entry'
    || sourceProjection.entityId !== sourceState.date
    || sourceProjection.deleted
    || sourceProjection.syncScope !== `account:${userId}`) return null;
  return structuredClone(command);
};

export const planReceiptKey = (scope: import('./types.js').SyncScope, actorId: string, operationId: string): string =>
  JSON.stringify([scope.kind, scope.id, actorId, operationId]);

export const planImportProvenanceKey = (
  scope: import('./types.js').SyncScope,
  actorId: string,
  binding: import('./types.js').MealPlanImportBinding,
): string =>
  JSON.stringify([scope.kind, scope.id, actorId, binding.source, binding.sourceId, binding.localRevision]);

export const mealPlanImportReceipt = (stored: import('./internalTypes.js').StoredMealPlanReceipt): import('./types.js').MealPlanImportReceipt => {
  if (stored.binding === null) throw new PlanOperationIdReusedError();
  return { ...structuredClone(stored.result), ...structuredClone(stored.binding) };
};
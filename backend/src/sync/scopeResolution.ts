import type { SyncMutation, SyncMutationScope } from '@ikuck/shared/contracts';
import type { SyncScope } from './types.js';
import { isSharedEntityType } from './types.js';
import { SyncScopeInvalidError, SyncMembershipRequiredError } from './errors.js';

/**
 * Scope resolution helpers
 * Centralizes all scope-related logic for sync operations
 */

export const scopeKey = (scope: SyncScope): string => `${scope.kind}:${scope.id}`;

export const userScope = (userId: string): SyncScope => ({ kind: 'user', id: userId });

export const scopeLabel = (scope: SyncScope): SyncMutationScope =>
  `${scope.kind === 'house' ? 'house' : 'account'}:${scope.id}`;

export const entityScopeFor = (scope: SyncScope, key: string): boolean =>
  key.startsWith(`${scopeKey(scope)}:`);

export const entityIdFromKey = (key: string): string =>
  key.slice(key.lastIndexOf(':') + 1);

export const entityKey = (
  scope: SyncScope,
  entityType: SyncMutation['entityType'],
  entityId: string,
): string => `${scopeKey(scope)}:${entityType}:${entityId}`;

export const dinnerEntryKey = (scope: SyncScope, entryId: string): string =>
  `${scopeKey(scope)}:${entryId}`;

export const pantryScopeLockKey = (scope: SyncScope): string =>
  `ikuck:pantry:${scopeKey(scope)}`;

export const consumptionProcessedMutationId = (operationId: string): string =>
  `dinner-consumption:${operationId}`;

export const planReceiptKey = (scope: SyncScope, actorId: string, operationId: string): string =>
  JSON.stringify([scope.kind, scope.id, actorId, operationId]);

export const planImportProvenanceKey = (
  scope: SyncScope,
  actorId: string,
  binding: import('./types.js').MealPlanImportBinding,
): string =>
  JSON.stringify([scope.kind, scope.id, actorId, binding.source, binding.sourceId, binding.localRevision]);

export const resolveScopeForCurrentMembership = (
  userId: string,
  entityType: SyncMutation['entityType'],
  currentHouseId: string | null,
  requestedScope?: SyncMutation['syncScope'],
): SyncScope => {
  const isShared = isSharedEntityType(entityType);
  if (requestedScope === undefined) {
    return isShared && currentHouseId !== null ? { kind: 'house', id: currentHouseId } : userScope(userId);
  }
  if (requestedScope === `account:${userId}`) {
    if (isShared && currentHouseId !== null) throw new SyncScopeInvalidError();
    return userScope(userId);
  }
  if (requestedScope.startsWith('house:')) {
    if (!isShared) throw new SyncScopeInvalidError();
    if (currentHouseId === null || requestedScope !== `house:${currentHouseId}`) {
      throw new SyncMembershipRequiredError();
    }
    return { kind: 'house', id: currentHouseId };
  }
  throw new SyncMembershipRequiredError();
};
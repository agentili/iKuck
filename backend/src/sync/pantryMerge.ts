import { Buffer } from 'node:buffer';
import type { PantryLot, SyncMutation } from '@ikuck/shared/contracts';
import type { StoredSyncItem } from './types.js';
import { isPantryLot, createPresencePantryLot } from '../storage/pantryStorage.js';

const pantryItemTypes = new Set<SyncMutation['entityType']>(['pantry_item', 'pantry_lot']);
const pantryTypes = new Set<SyncMutation['entityType']>(['pantry_item', 'pantry_lot', 'staple_preference']);

const pantryItemPayload = (value: unknown): value is { id: string; label: string; known: boolean } => {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.id === 'string'
    && typeof candidate.label === 'string'
    && typeof candidate.known === 'boolean';
};

export const storedPantryLot = (item: StoredSyncItem): PantryLot | null => {
  if (item.deleted) return null;
  if (item.entityType === 'pantry_lot' && typeof item.payload === 'object' && item.payload !== null) {
    const candidate = item.payload as PantryLot;
    if (typeof candidate.id === 'string' && typeof candidate.ingredientId === 'string'
      && typeof candidate.label === 'string' && typeof candidate.known === 'boolean'
      && (candidate.quantity === null || typeof candidate.quantity === 'number')
      && (candidate.unit === null || typeof candidate.unit === 'string')
      && (candidate.expiresAt === null || typeof candidate.expiresAt === 'string')
      && typeof candidate.createdAt === 'string' && typeof candidate.updatedAt === 'string') {
      return candidate;
    }
  }
  if (item.entityType !== 'pantry_item' || !pantryItemPayload(item.payload)) return null;
  const timestamp = item.clientUpdatedAt.toISOString();
  return {
    id: `legacy:${item.entityId}`,
    ingredientId: item.payload.id,
    label: item.payload.label,
    known: item.payload.known,
    quantity: null,
    unit: null,
    expiresAt: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
};

const lotFingerprint = (lot: PantryLot): string => JSON.stringify({
  ingredientId: lot.ingredientId,
  label: lot.label,
  known: lot.known,
  quantity: lot.quantity,
  unit: lot.unit,
  expiresAt: lot.expiresAt,
  createdAt: lot.createdAt,
  updatedAt: lot.updatedAt,
});

export const guestMarkerPrefixForItem = (
  item: Pick<StoredSyncItem, 'entityType' | 'entityId' | 'deviceId'>,
): string | null => {
  if (item.entityType === 'pantry_lot' || item.entityType === 'pantry_item') return `guest:${item.deviceId}:pantry_lot:${item.entityId}:`;
  if (item.entityType === 'staple_preference') return `guest:${item.deviceId}:staple_preference:${item.entityId}:`;
  return null;
};

export const guestMarkerForItem = (item: StoredSyncItem): string | null => {
  const prefix = guestMarkerPrefixForItem(item);
  if (prefix === null) return null;
  if (item.entityType === 'pantry_lot' || item.entityType === 'pantry_item') {
    const lot = storedPantryLot(item);
    return lot === null ? null : `${prefix}${lotFingerprint(lot)}`;
  }
  return `${prefix}${JSON.stringify(item.payload)}`;
};

export const guestMarkerForLot = (deviceId: string, lot: PantryLot): string =>
  `guest:${deviceId}:pantry_lot:${lot.id}:${lotFingerprint(lot)}`;

const entityPayloadEqual = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

export const entityMatches = (
  row: StoredSyncItem | undefined,
  entityType: SyncMutation['entityType'],
  entityId: string,
  payload: unknown,
): boolean => row !== undefined
  && !row.deleted
  && row.entityType === entityType
  && row.entityId === entityId
  && entityPayloadEqual(row.payload, payload);

const lotRevisionTime = (value: string): number => Date.parse(value);

export const latestLotsById = (lots: readonly PantryLot[]): PantryLot[] => {
  const distinct = new Map<string, PantryLot>();
  for (const lot of lots) {
    const current = distinct.get(lot.id);
    const nextTime = lotRevisionTime(lot.updatedAt);
    const currentTime = current === undefined ? Number.NEGATIVE_INFINITY : lotRevisionTime(current.updatedAt);
    if (current === undefined || nextTime > currentTime || (nextTime === currentTime && lot.updatedAt >= current.updatedAt)) {
      distinct.set(lot.id, lot);
    }
  }
  return [...distinct.values()];
};

const normalizeLabel = (label: string): string => label
  .normalize('NFD')
  .replace(/\p{Diacritic}/gu, '')
  .replace(/[’']/g, ' ')
  .replace(/[^a-zA-Z0-9]+/g, ' ')
  .trim()
  .replace(/\s+/g, ' ')
  .toLowerCase();

const lotGroupKey = (lot: PantryLot): string => {
  const ingredient = lot.known
    ? `known:${lot.ingredientId}`
    : `custom:${normalizeLabel(lot.label)}`;
  return `${ingredient}|${lot.expiresAt ?? 'none'}`;
};

const unitFamily = (unit: PantryLot['unit']): 'mass' | 'volume' | 'piece' | 'pack' | null => {
  if (unit === 'g' || unit === 'kg') return 'mass';
  if (unit === 'ml' || unit === 'l') return 'volume';
  if (unit === 'piece') return 'piece';
  if (unit === 'pack') return 'pack';
  return null;
};

const unitFactor = (unit: PantryLot['unit']): number => {
  if (unit === 'kg' || unit === 'l') return 1000;
  return 1;
};

export const sameLotGroup = (left: PantryLot, right: PantryLot): boolean =>
  lotGroupKey(left) === lotGroupKey(right)
  && (left.quantity === null || left.unit === null || right.quantity === null || right.unit === null
    || unitFamily(left.unit) === unitFamily(right.unit));

export const removeLotContribution = (existing: PantryLot, contribution: PantryLot): PantryLot | null => {
  if (existing.quantity === null || existing.unit === null || contribution.quantity === null || contribution.unit === null) return existing;
  if (unitFamily(existing.unit) !== unitFamily(contribution.unit)) return existing;
  const remaining = existing.quantity * unitFactor(existing.unit) - contribution.quantity * unitFactor(contribution.unit);
  if (remaining <= 0) return null;
  return { ...existing, quantity: remaining / unitFactor(existing.unit) };
};

const encodedMarkerPart = (value: string): string => Buffer.from(value, 'utf8').toString('hex');

export const userSourceLotMarkerPrefix = (
  userId: string,
  deviceId: string,
  entityType: string,
  entityId: string,
): string => `user-source:${encodedMarkerPart(userId)}:${encodedMarkerPart(deviceId)}:${encodedMarkerPart(entityType)}:${encodedMarkerPart(entityId)}:`;

export const userSourceLotMarkerForLot = (
  userId: string,
  deviceId: string,
  entityType: string,
  entityId: string,
  lot: PantryLot,
): string => `${userSourceLotMarkerPrefix(userId, deviceId, entityType, entityId)}${lotFingerprint(lot)}`;

export const userSourceLotMarkerForItem = (userId: string, item: import('./types.js').StoredSyncItem): string | null => {
  const pantryItemTypes = new Set<string>(['pantry_item', 'pantry_lot']);
  if (!new Set(['pantry_item', 'pantry_lot']).has(item.entityType)) return null;
  const lot = storedPantryLot(item);
  return lot === null ? null : userSourceLotMarkerForLot(userId, item.deviceId, item.entityType, item.entityId, lot);
};

export const latestUserSourceLotRevision = (
  markers: readonly string[],
  userId: string,
  deviceId: string,
  entityType: string,
  entityId: string,
): PantryLot | null => {
  const prefix = userSourceLotMarkerPrefix(userId, deviceId, entityType, entityId);
  const lotId = entityType === 'pantry_item' ? `legacy:${entityId}` : entityId;
  const revisions = markers.flatMap((marker) => {
    if (!marker.startsWith(prefix)) return [];
    try {
      const value = JSON.parse(marker.slice(prefix.length)) as Record<string, unknown>;
      const candidate = { ...value, id: lotId };
      return isPantryLot(candidate) ? [candidate] : [];
    } catch {
      return [];
    }
  });
  return latestLotsById(revisions)[0] ?? null;
};

export const lotFingerprint = (lot: PantryLot): string => JSON.stringify({
  ingredientId: lot.ingredientId,
  label: lot.label,
  known: lot.known,
  quantity: lot.quantity,
  unit: lot.unit,
  expiresAt: lot.expiresAt,
  createdAt: lot.createdAt,
  updatedAt: lot.updatedAt,
});

const userSourceLotMarkerPrefix = (
  userId: string,
  deviceId: string,
  entityType: string,
  entityId: string,
): string => `user-source:${Buffer.from(userId, 'utf8').toString('hex')}:${Buffer.from(deviceId, 'utf8').toString('hex')}:${Buffer.from(entityType, 'utf8').toString('hex')}:${Buffer.from(entityId, 'utf8').toString('hex')}:`;

export const userSourceLotMarkerForLot = (
  userId: string,
  deviceId: string,
  entityType: string,
  entityId: string,
  lot: PantryLot,
): string => `${userSourceLotMarkerPrefix(userId, deviceId, entityType, entityId)}${lotFingerprint(lot)}`;

export const userSourceLotMarkerForItem = (userId: string, item: import('./types.js').StoredSyncItem): string | null => {
  if (!new Set(['pantry_item', 'pantry_lot']).has(item.entityType)) return null;
  const lot = storedPantryLot(item);
  return lot === null ? null : userSourceLotMarkerForLot(userId, item.deviceId, item.entityType, item.entityId, lot);
};

export const latestUserSourceLotRevision = (
  markers: readonly string[],
  userId: string,
  deviceId: string,
  entityType: string,
  entityId: string,
): PantryLot | null => {
  const prefix = userSourceLotMarkerPrefix(userId, deviceId, entityType, entityId);
  const lotId = entityType === 'pantry_item' ? `legacy:${entityId}` : entityId;
  const revisions = markers.flatMap((marker) => {
    if (!marker.startsWith(prefix)) return [];
    try {
      const value = JSON.parse(marker.slice(prefix.length)) as Record<string, unknown>;
      const candidate = { ...value, id: lotId };
      return isPantryLot(candidate) ? [candidate] : [];
    } catch {
      return [];
    }
  });
  return latestLotsById(revisions)[0] ?? null;
};

export const rekeyCollidingLots = (
  existingLots: readonly PantryLot[],
  incomingLots: readonly PantryLot[],
  sourcePrefix: string,
): PantryLot[] => {
  const usedIds = new Set(existingLots.map((lot) => lot.id));
  const distinctIncoming = latestLotsById(incomingLots);
  return distinctIncoming.map((lot) => {
    let id = lot.id;
    if (usedIds.has(id)) {
      id = `${sourcePrefix}:${lot.id}`;
      let suffix = 2;
      while (usedIds.has(id)) id = `${sourcePrefix}:${lot.id}:${suffix++}`;
    }
    usedIds.add(id);
    return id === lot.id ? lot : { ...lot, id };
  });
};

export const entityForMergedLot = (
  lot: PantryLot,
  now: Date,
  houseId: string,
): import('./types.js').StoredSyncItem => ({
  entityType: 'pantry_lot',
  entityId: lot.id,
  deviceId: 'house-pantry-merge',
  payload: lot,
  deleted: false,
  clientUpdatedAt: new Date(lot.updatedAt),
  serverUpdatedAt: now,
  mutationId: `house-pantry-merge:pantry_lot:${lot.id}`,
  syncScope: `house:${houseId}`,
  serverSequence: 0,
});

export const entityForTombstone = (
  entityType: import('@ikuck/shared/contracts').SyncMutation['entityType'],
  entityId: string,
  now: Date,
  houseId: string,
): import('./types.js').StoredSyncItem => ({
  entityType,
  entityId,
  deviceId: 'house-pantry-merge',
  payload: null,
  deleted: true,
  clientUpdatedAt: now,
  serverUpdatedAt: now,
  mutationId: `house-pantry-merge:delete:${entityType}:${entityId}`,
  syncScope: `house:${houseId}`,
  serverSequence: 0,
});

export const entityForMergedStaple = (stapleId: string, now: Date, houseId: string): import('./types.js').StoredSyncItem => ({
  entityType: 'staple_preference',
  entityId: stapleId,
  deviceId: 'house-pantry-merge',
  payload: { enabled: true },
  deleted: false,
  clientUpdatedAt: now,
  serverUpdatedAt: now,
  mutationId: `house-pantry-merge:staple_preference:${stapleId}`,
  syncScope: `house:${houseId}`,
  serverSequence: 0,
});
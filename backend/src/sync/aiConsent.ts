import {
  AiConsentRequiredError,
  AiConsentRevisionRequiredError,
  AiConsentRevisionConflictError,
} from './errors.js';
import { isAiConsent } from '../ai/validation.js';

/**
 * AI Consent helpers
 * Centralizes AI consent logic for sync operations
 */

export const DEFAULT_AI_CONSENT_REVISION = '1970-01-01T00:00:00.000Z';

/**
 * Applies an AI consent update to the current consent state.
 */
export const applyAiConsentUpdate = (
  current: import('@ikuck/shared/contracts').AiConsent | null,
  update: import('./types.js').AiConsentUpdate,
  updatedAt: string,
): import('@ikuck/shared/contracts').AiConsent => {
  const requestsHomeGrant = update.homeProvider !== undefined && update.homeProvider !== null;
  const requestsDinnerGrant = update.dinnerProvider !== undefined && update.dinnerProvider !== null;
  const requestsChatGrant = update.chatProvider !== undefined && update.chatProvider !== null;

  if (requestsHomeGrant && update.enabled !== true && !current?.enabled) {
    throw new AiConsentRequiredError();
  }
  if (requestsDinnerGrant && (update.enabled === false || !current?.enabled)) {
    throw new AiConsentRequiredError();
  }
  if (requestsChatGrant && (update.enabled === false || (update.enabled !== true && !current?.enabled) || update.chatPolicyVersion !== 'chef-chat-v1')) {
    throw new AiConsentRequiredError();
  }

  const enabled = update.enabled ?? current?.enabled ?? false;
  const homeProvider = !enabled || update.homeProvider === null
    ? undefined
    : update.homeProvider ?? (current?.enabled ? current.homeProvider : undefined);
  const dinnerProvider = !enabled || update.dinnerProvider === null
    ? undefined
    : update.dinnerProvider ?? (current?.enabled ? current.dinnerProvider : undefined);
  const chatProvider = !enabled || update.chatProvider === null
    ? undefined
    : update.chatProvider ?? (current?.enabled ? current.chatProvider : undefined);
  const chatPolicyVersion = chatProvider === undefined ? undefined
    : requestsChatGrant ? update.chatPolicyVersion : current?.chatPolicyVersion;

  return {
    enabled,
    updatedAt,
    ...(homeProvider === undefined ? {} : { homeProvider }),
    ...(dinnerProvider === undefined ? {} : { dinnerProvider }),
    ...(chatProvider === undefined ? {} : { chatProvider }),
    ...(chatPolicyVersion === undefined ? {} : { chatPolicyVersion }),
    ...(enabled && (update.imageProvider ?? current?.imageProvider) ? { imageProvider: update.imageProvider ?? current?.imageProvider } : {}),
    ...(enabled && (update.imagePolicyVersion ?? current?.imagePolicyVersion) ? { imagePolicyVersion: update.imagePolicyVersion ?? current?.imagePolicyVersion } : {}),
  };
};

/**
 * Checks if an update requests an image consent grant.
 */
export const hasImageConsentGrant = (update: import('./types.js').AiConsentUpdate): boolean => (
  update.imagePolicyVersion === 'recipe-images-v2'
  && (update.imageProvider === 'openai' || update.imageProvider === 'gemini')
);

/**
 * Checks if an update is an AI consent grant (any kind).
 */
export const isAiConsentGrant = (update: import('./types.js').AiConsentUpdate): boolean => update.enabled === true
  || (update.homeProvider !== undefined && update.homeProvider !== null)
  || (update.dinnerProvider !== undefined && update.dinnerProvider !== null)
  || (update.chatProvider !== undefined && update.chatProvider !== null)
  || update.imageProvider !== undefined
  || update.imagePolicyVersion !== undefined;

/**
 * Extracts the current AI consent from a stored sync item.
 */
export const currentConsentFromItem = (item: import('./types.js').StoredSyncItem | null): import('@ikuck/shared/contracts').AiConsent | null => (
  item !== null && !item.deleted && isAiConsent(item.payload) ? item.payload : null
);

/**
 * Gets the consent revision from a stored item or current consent.
 */
export const consentRevisionFromItem = (item: import('./types.js').StoredSyncItem | null, current: import('@ikuck/shared/contracts').AiConsent | null): string => (
  current?.updatedAt ?? item?.serverUpdatedAt.toISOString() ?? DEFAULT_AI_CONSENT_REVISION
);

/**
 * Validates that the expected consent revision matches the current one.
 */
export const assertCurrentConsentRevision = (update: import('./types.js').AiConsentUpdate, currentRevision: string): void => {
  const requestsImageConsent = update.imageProvider !== undefined || update.imagePolicyVersion !== undefined;
  if (requestsImageConsent && update.enabled !== false && !hasImageConsentGrant(update)) {
    throw new AiConsentRevisionRequiredError();
  }
  if (update.enabled === true && (update.homeProvider === undefined || update.homeProvider === null)
    && (update.chatProvider === undefined || update.chatProvider === null) && !hasImageConsentGrant(update)) {
    throw new AiConsentRevisionRequiredError();
  }
  if (!isAiConsentGrant(update)) return;
  if (update.expectedRevision === undefined) throw new AiConsentRevisionRequiredError();
  if (update.expectedRevision !== currentRevision) throw new AiConsentRevisionConflictError();
};

/**
 * Computes the next consent timestamp.
 */
export const nextConsentTimestamp = (clock: () => Date, currentRevision: string): Date => new Date(Math.max(
  clock().getTime(),
  Date.parse(currentRevision) + 1,
));

/**
 * Creates a keyed lock for AI consent dispatch.
 */
export const createKeyedLock = () => {
  const tails = new Map<string, Promise<void>>();
  return async (key: string, operation: () => Promise<unknown>): Promise<unknown> => {
    const previous = tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => held);
    tails.set(key, tail);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (tails.get(key) === tail) tails.delete(key);
    }
  };
};


export class SyncScopeInvalidError extends Error {
  readonly code = 'sync_scope_invalid';
  readonly status = 409;

  constructor() {
    super('The requested sync scope is not valid for this entity');
    this.name = 'SyncScopeInvalidError';
  }
}

export class SyncDiaryRecipeLimitError extends Error {
  readonly code = 'sync_recipe_limit';
  readonly status = 409;

  constructor() {
    super('Dinner entry already has the maximum number of linked recipes');
    this.name = 'SyncDiaryRecipeLimitError';
  }
}

export class AiConsentRequiredError extends Error {
  readonly code = 'ai_consent_required';
  readonly status = 403;

  constructor() {
    super('Global AI consent must be enabled before granting Dinner consent');
    this.name = 'AiConsentRequiredError';
  }
}

export class AiConsentRevisionRequiredError extends Error {
  readonly code = 'ai_consent_revision_required';
  readonly status = 428;

  constructor() {
    super('A current AI consent revision is required for grants');
    this.name = 'AiConsentRevisionRequiredError';
  }
}

export class AiConsentRevisionConflictError extends Error {
  readonly code = 'ai_consent_revision_conflict';
  readonly status = 409;

  constructor() {
    super('AI consent changed; refresh the current consent before granting');
    this.name = 'AiConsentRevisionConflictError';
  }
}

export class SyncMembershipRequiredError extends Error {
  readonly code = 'house_membership_required';
  readonly status = 403;

  constructor() {
    super('House membership is required for shared data');
    this.name = 'SyncMembershipRequiredError';
  }
}

export class HouseMigrationPendingError extends Error {
  readonly code = 'house_migration_pending';
  readonly status = 503;
  readonly retryAfterSeconds = 1;

  constructor() {
    super('House data migration is pending; retry via GET /v1/house');
    this.name = 'HouseMigrationPendingError';
  }
}

export class PlanMigrationQuarantinedError extends Error {
  readonly code = 'plan_migration_quarantined';
  readonly status = 409;

  constructor() {
    super('The meal-plan date is quarantined by a migration decision pending product disposition');
    this.name = 'PlanMigrationQuarantinedError';
  }
}

export const DEFAULT_AI_CONSENT_REVISION = '1970-01-01T00:00:00.000Z';
import type { HouseInvite, HouseMember, HouseRole, HouseState, HouseTimeZoneState, IncomingHouseInvite, PantryLot, SyncMutation } from '@ikuck/shared/contracts';
import type { PantryMergeSummary } from '@ikuck/shared/pantryMerge';
import { AuthServiceError } from '../auth/service.js';
import { HouseMigrationPendingError } from '../sync/repository.js';
import type { SyncRepository } from '../sync/repository.js';
import { HouseMembershipExistsError, toHouseInvite, toIncomingHouseInvite, type HouseRepository } from './repository.js';
import { houseNameSchema, houseRoleSchema, memberEmailSchema } from './validation.js';

export const HOUSE_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface HouseService {
  createHouse: (userId: string, rawName: string) => Promise<{ state: HouseState; membership: { role: HouseRole; joinedAt: string } }>;
  getState: (userId: string) => Promise<HouseState | null>;
  getTimeZone: (userId: string) => Promise<HouseTimeZoneState>;
  addMember: (adminUserId: string, rawEmail: string) => Promise<HouseMember>;
  createInvite: (adminUserId: string, rawEmail: string) => Promise<HouseInvite>;
  listOutgoingInvites: (userId: string) => Promise<HouseInvite[]>;
  listIncomingInvites: (userId: string) => Promise<IncomingHouseInvite[]>;
  respondToInvite: (userId: string, inviteId: string, action: 'accept' | 'decline') => Promise<HouseInvite>;
  revokeInvite: (adminUserId: string, inviteId: string) => Promise<void>;
  changeRole: (adminUserId: string, userId: string, role: HouseRole) => Promise<void>;
  removeMember: (adminUserId: string, userId: string) => Promise<void>;
  leaveHouse: (userId: string) => Promise<void>;
  importPersonalData: (userId: string) => Promise<void>;
  importPendingAccountQueue: (userId: string, mutations: readonly SyncMutation[]) => Promise<void>;
  importGuestDietProfile: (userId: string, mutation: SyncMutation) => Promise<boolean>;
  mergeGuestPantry: (userId: string, input: { deviceId: string; lots: PantryLot[]; stapleIds: string[] }) => Promise<PantryMergeSummary>;
}

interface HouseServiceOptions {
  repository: HouseRepository;
  syncRepository?: SyncRepository;
  clock?: () => Date;
}

const invalidPayload = (message: string): AuthServiceError => new AuthServiceError('invalid_payload', 400, message);

const requireState = async (repository: HouseRepository, userId: string): Promise<HouseState> => {
  const state = await repository.getStateForUser(userId);
  if (state === null) throw new AuthServiceError('house_membership_required', 403, 'House membership is required');
  return state;
};

const mapAddMemberResult = (result: Awaited<ReturnType<HouseRepository['addExistingMember']>>): HouseMember => {
  if (result.kind === 'added') return result.member;
  if (result.kind === 'admin_required') throw new AuthServiceError('house_admin_required', 403, 'House admin permission is required');
  if (result.kind === 'not_registered') throw new AuthServiceError('house_email_not_registered', 404, 'The email is not registered in iKuck');
  if (result.kind === 'already_member') throw new AuthServiceError('house_user_already_member', 409, 'The account is already a member of this house');
  throw new AuthServiceError('house_user_already_in_house', 409, 'The account already belongs to another house');
};

const migrateUserHouseData = async (syncRepository: SyncRepository | undefined, userId: string, houseId: string): Promise<void> => {
  if (syncRepository === undefined) return;
  if (syncRepository.migrateUserSharedDataToHouse !== undefined) {
    // Mark the durable retryable pending state before migrating, so reads are
    // fail-closed and GET /v1/house can resume the idempotent migration. The
    // mark survives a migration failure; it is cleared only after a full commit.
    if (syncRepository.setHouseMigrationPending !== undefined) {
      await syncRepository.setHouseMigrationPending(userId, houseId);
    }
    try {
      await syncRepository.migrateUserSharedDataToHouse(userId, houseId);
      if (syncRepository.clearHouseMigrationPending !== undefined) {
        await syncRepository.clearHouseMigrationPending(userId);
      }
      return;
    } catch {
      throw new HouseMigrationPendingError();
    }
  }
  if (syncRepository.mergeUserPantryToHouse !== undefined) {
    await syncRepository.mergeUserPantryToHouse(userId, houseId);
  }
};

const copyBackHouseData = async (syncRepository: SyncRepository | undefined, userId: string, houseId: string): Promise<void> => {
  // Copy-back (#98) runs while membership still exists; the house keeps its
  // data and the departing member leaves with a personal snapshot.
  if (syncRepository?.copyHouseSharedDataToUser === undefined) return;
  await syncRepository.copyHouseSharedDataToUser(userId, houseId);
};

export const createHouseService = ({ repository, syncRepository, clock = () => new Date() }: HouseServiceOptions): HouseService => ({
  createHouse: async (userId, rawName) => {
    const nameResult = houseNameSchema.safeParse(rawName);
    if (!nameResult.success) throw invalidPayload('House name is invalid');
    if (await repository.getMembershipForUser(userId) !== null) {
      throw new AuthServiceError('house_membership_exists', 409, 'The account already belongs to a house');
    }
    let created: Awaited<ReturnType<HouseRepository['createHouse']>>;
    try {
      created = await repository.createHouse({ name: nameResult.data, userId, now: clock() });
    } catch (error) {
      if (error instanceof HouseMembershipExistsError) {
        throw new AuthServiceError('house_membership_exists', 409, 'The account already belongs to a house');
      }
      throw error;
    }
    await migrateUserHouseData(syncRepository, userId, created.house.id);
    const state = await repository.getStateForUser(userId);
    if (state === null) throw new AuthServiceError('house_not_found', 500, 'Created house could not be loaded');
    return { state, membership: { role: created.membership.role, joinedAt: created.membership.joinedAt.toISOString() } };
  },

  getState: async (userId) => {
    const state = await repository.getStateForUser(userId);
    if (state?.house !== null && state?.house !== undefined) {
      await migrateUserHouseData(syncRepository, userId, state.house.id);
      return repository.getStateForUser(userId);
    }
    return state;
  },

  getTimeZone: async (userId) => {
    const result = await repository.getTimeZoneForUser(userId);
    if (result.kind === 'membership_required') {
      throw new AuthServiceError('house_membership_required', 403, 'House membership is required');
    }
    return result.state;
  },

  addMember: async (adminUserId, rawEmail) => {
    const emailResult = memberEmailSchema.safeParse(rawEmail);
    if (!emailResult.success) throw invalidPayload('Member email is invalid');
    const state = await requireState(repository, adminUserId);
    // Coherent ordering: admin check and already-member checks must not be
    // masked by the phase-1 invite block below.
    if (state.membership?.role !== 'admin') {
      throw new AuthServiceError('house_admin_required', 403, 'House admin permission is required');
    }
    // Security block (phase 1): direct addition of an existing registered user is not allowed.
    // An invitation/acceptance flow will be implemented in phase 2.
    const targetUser = await repository.findUserByEmail(emailResult.data);
    if (targetUser !== null) {
      if (state.members.some((member) => member.userId === targetUser.id)) {
        throw new AuthServiceError('house_user_already_member', 409, 'The account is already a member of this house');
      }
      if (await repository.getMembershipForUser(targetUser.id) !== null) {
        throw new AuthServiceError('house_user_already_in_house', 409, 'The account already belongs to another house');
      }
      throw new AuthServiceError('house_invite_required', 409, 'Direct addition is disabled; use the invitation flow when available');
    }
    const member = mapAddMemberResult(await repository.addExistingMember({ adminUserId, email: emailResult.data, now: clock() }));
    await migrateUserHouseData(syncRepository, member.userId, state.house?.id ?? '');
    return member;
  },

  createInvite: async (adminUserId, rawEmail) => {
    const emailResult = memberEmailSchema.safeParse(rawEmail);
    if (!emailResult.success) throw invalidPayload('Invite email is invalid');
    const state = await requireState(repository, adminUserId);
    if (state.membership?.role !== 'admin') {
      throw new AuthServiceError('house_admin_required', 403, 'House admin permission is required');
    }
    if (state.house === null) throw new AuthServiceError('house_not_found', 404, 'House not found');
    // Coherent ordering with phase 1: membership conflicts are reported before
    // any invite is created, and never masked by invite-state errors.
    const targetUser = await repository.findUserByEmail(emailResult.data);
    if (targetUser !== null) {
      if (state.members.some((member) => member.userId === targetUser.id)) {
        throw new AuthServiceError('house_user_already_member', 409, 'The account is already a member of this house');
      }
      if (await repository.getMembershipForUser(targetUser.id) !== null) {
        throw new AuthServiceError('house_user_already_in_house', 409, 'The account already belongs to another house');
      }
    }
    const now = clock();
    const result = await repository.createInvite({
      houseId: state.house.id,
      email: emailResult.data,
      invitedByUserId: adminUserId,
      now,
      expiresAt: new Date(now.getTime() + HOUSE_INVITE_TTL_MS),
    });
    if (result.kind === 'created') return toHouseInvite(result.invite);
    if (result.kind === 'admin_required') throw new AuthServiceError('house_admin_required', 403, 'House admin permission is required');
    if (result.kind === 'already_member') throw new AuthServiceError('house_user_already_member', 409, 'The account is already a member of this house');
    if (result.kind === 'already_in_house') throw new AuthServiceError('house_user_already_in_house', 409, 'The account already belongs to another house');
    throw new AuthServiceError('house_not_found', 404, 'House not found');
  },

  listOutgoingInvites: async (userId) => {
    const state = await repository.getStateForUser(userId);
    if (state?.house === null || state?.house === undefined || state.membership?.role !== 'admin') return [];
    const invites = await repository.listPendingInvitesForHouse(state.house.id, clock());
    return invites.map(toHouseInvite);
  },

  listIncomingInvites: async (userId) => {
    const user = await repository.findUserById(userId);
    if (user === null) return [];
    const invites = await repository.listIncomingInvites(user.email, clock());
    return invites.map(toIncomingHouseInvite);
  },

  respondToInvite: async (userId, inviteId, action) => {
    if (action !== 'accept' && action !== 'decline') throw invalidPayload('Invite action is invalid');
    const result = await repository.respondToInvite({ inviteId, userId, action, now: clock() });
    if (result.kind === 'accepted' || result.kind === 'already_accepted') {
      // Membership was created only now, after explicit acceptance; migrate
      // personal shared data exactly like createHouse does. On failure the
      // pending marker keeps GET /v1/house retrying the idempotent migration.
      await migrateUserHouseData(syncRepository, userId, result.invite.houseId);
      return toHouseInvite(result.invite);
    }
    if (result.kind === 'declined') return toHouseInvite(result.invite);
    if (result.kind === 'not_found') throw new AuthServiceError('house_invite_not_found', 404, 'House invitation was not found');
    if (result.kind === 'expired') throw new AuthServiceError('house_invite_expired', 409, 'House invitation has expired');
    if (result.kind === 'email_not_verified') throw new AuthServiceError('house_email_not_verified', 409, 'A verified email is required to accept a house invitation');
    if (result.kind === 'already_member') throw new AuthServiceError('house_user_already_member', 409, 'The account is already a member of this house');
    if (result.kind === 'already_in_house') throw new AuthServiceError('house_user_already_in_house', 409, 'The account already belongs to another house');
    throw new AuthServiceError('house_invite_not_pending', 409, 'House invitation is no longer pending');
  },

  revokeInvite: async (adminUserId, inviteId) => {
    const result = await repository.revokeInvite({ adminUserId, inviteId, now: clock() });
    if (result === 'revoked') return;
    if (result === 'admin_required') throw new AuthServiceError('house_admin_required', 403, 'House admin permission is required');
    if (result === 'not_found') throw new AuthServiceError('house_invite_not_found', 404, 'House invitation was not found');
    if (result === 'expired') throw new AuthServiceError('house_invite_expired', 409, 'House invitation has expired');
    throw new AuthServiceError('house_invite_not_pending', 409, 'House invitation is no longer pending');
  },

  changeRole: async (adminUserId, userId, rawRole) => {
    const roleResult = houseRoleSchema.safeParse(rawRole);
    if (!roleResult.success) throw invalidPayload('House role is invalid');
    const state = await requireState(repository, adminUserId);
    const target = state.members.find((member) => member.userId === userId);
    if (target === undefined) throw new AuthServiceError('house_membership_required', 404, 'House member was not found');
    if (target.role === 'admin' && roleResult.data === 'member' && state.members.filter((member) => member.role === 'admin').length <= 1) {
      throw new AuthServiceError('house_last_admin_required', 409, 'The house must keep at least one admin');
    }
    const result = await repository.updateMemberRole({ adminUserId, userId, role: roleResult.data, now: clock() });
    if (result === 'admin_required') throw new AuthServiceError('house_admin_required', 403, 'House admin permission is required');
    if (result === 'last_admin_required') throw new AuthServiceError('house_last_admin_required', 409, 'The house must keep at least one admin');
    if (result === 'not_found') throw new AuthServiceError('house_membership_required', 404, 'House member was not found');
  },

  removeMember: async (adminUserId, userId) => {
    const state = await requireState(repository, adminUserId);
    const target = state.members.find((member) => member.userId === userId);
    if (target === undefined) throw new AuthServiceError('house_membership_required', 404, 'House member was not found');
    if (target.role === 'admin' && state.members.filter((member) => member.role === 'admin').length <= 1) {
      throw new AuthServiceError('house_last_admin_required', 409, 'The house must keep at least one admin');
    }
    if (state.house !== null) await copyBackHouseData(syncRepository, userId, state.house.id);
    const result = await repository.removeMember({ adminUserId, userId });
    if (result === 'admin_required') throw new AuthServiceError('house_admin_required', 403, 'House admin permission is required');
    if (result === 'last_admin_required') throw new AuthServiceError('house_last_admin_required', 409, 'The house must keep at least one admin');
    if (result === 'not_found') throw new AuthServiceError('house_membership_required', 404, 'House member was not found');
  },

  leaveHouse: async (userId) => {
    const state = await repository.getStateForUser(userId);
    if (state?.house != null && state.membership !== null) {
      const isLastAdmin = state.membership.role === 'admin'
        && state.members.length > 1
        && state.members.filter((member) => member.role === 'admin').length <= 1;
      if (!isLastAdmin) await copyBackHouseData(syncRepository, userId, state.house.id);
    }
    const result = await repository.leaveHouse({ userId });
    if (result === 'last_admin_required') {
      throw new AuthServiceError('house_last_admin_required', 409, 'The house must keep at least one admin');
    }
    if (result === 'not_found') {
      throw new AuthServiceError('house_membership_required', 404, 'House membership was not found');
    }
  },

  importPersonalData: async (userId) => {
    if (syncRepository === undefined) {
      throw new AuthServiceError('house_not_found', 500, 'House data import is unavailable');
    }
    const state = await requireState(repository, userId);
    if (state.house === null) throw new AuthServiceError('house_not_found', 404, 'House not found');
    await migrateUserHouseData(syncRepository, userId, state.house.id);
  },

  importPendingAccountQueue: async (userId, mutations) => {
    if (syncRepository === undefined) throw new AuthServiceError('house_not_found', 500, 'House data import is unavailable');
    const state = await requireState(repository, userId);
    if (state.house === null) throw new AuthServiceError('house_not_found', 404, 'House not found');
    await syncRepository.migrateUserSharedDataToHouse(userId, state.house.id, mutations);
  },
  importGuestDietProfile: async (userId, mutation) => {
    if (syncRepository?.mergeGuestDietProfileToHouse === undefined) {
      throw new AuthServiceError('house_not_found', 500, 'House data import is unavailable');
    }
    const state = await requireState(repository, userId);
    if (state.house === null) throw new AuthServiceError('house_not_found', 404, 'House not found');
    return syncRepository.mergeGuestDietProfileToHouse(userId, state.house.id, mutation);
  },
  mergeGuestPantry: async (userId, input) => {
    if (syncRepository?.mergeGuestPantryToHouse === undefined) {
      throw new AuthServiceError('house_not_found', 500, 'House data import is unavailable');
    }
    const state = await requireState(repository, userId);
    if (state.house === null) throw new AuthServiceError('house_not_found', 404, 'House not found');
    return syncRepository.mergeGuestPantryToHouse(userId, state.house.id, input);
  },
});

import { randomUUID } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import { APP_TIME_ZONE } from '@ikuck/shared/contracts';
import type { HouseInvite, HouseInviteStatus, HouseMember, HouseRole, HouseState, HouseSummary, HouseTimeZoneState, IncomingHouseInvite } from '@ikuck/shared/contracts';
import type { ApplicationDatabase } from '../db/client.js';
import { dinnerConsumptionReceipts, houseInvites, houseMemberships, houses, processedSyncMutations, s2sServiceCredentials, s2sServiceGrants, syncItems, userProfiles, users } from '../db/schema.js';
import type { HouseRole as ValidatedHouseRole } from './validation.js';

export interface HouseUserRecord {
  id: string;
  email: string;
  displayName: string | null;
  emailVerifiedAt: Date | null;
}

export interface HouseRecord {
  id: string;
  name: string;
  createdByUserId: string | null;
  timeZone: string | null;
  timeZoneRevision: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface HouseMembershipRecord {
  id: string;
  houseId: string;
  userId: string;
  role: ValidatedHouseRole;
  joinedAt: Date;
  updatedAt: Date;
}

export interface HouseInviteRecord {
  id: string;
  houseId: string;
  email: string;
  invitedByUserId: string | null;
  status: HouseInviteStatus;
  expiresAt: Date;
  respondedAt: Date | null;
  respondedByUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type RespondToInviteResult =
  | { kind: 'accepted'; invite: HouseInviteRecord }
  | { kind: 'already_accepted'; invite: HouseInviteRecord }
  | { kind: 'declined'; invite: HouseInviteRecord }
  | { kind: 'not_found' }
  | { kind: 'expired' }
  | { kind: 'not_pending' }
  | { kind: 'email_not_verified' }
  | { kind: 'already_member' }
  | { kind: 'already_in_house' };

export interface HouseRepository {
  createHouse: (input: { name: string; userId: string; now: Date }) => Promise<{ house: HouseRecord; membership: HouseMembershipRecord }>;
  getStateForUser: (userId: string) => Promise<HouseState | null>;
  getMembershipForUser: (userId: string) => Promise<HouseMembershipRecord | null>;
  getTimeZoneForUser: (userId: string) => Promise<{ kind: 'ok'; state: HouseTimeZoneState } | { kind: 'membership_required' }>;
  findUserByEmail: (email: string) => Promise<HouseUserRecord | null>;
  findUserById: (userId: string) => Promise<HouseUserRecord | null>;
  createInvite: (input: { houseId: string; email: string; invitedByUserId: string; now: Date; expiresAt: Date }) => Promise<
    | { kind: 'created'; invite: HouseInviteRecord }
    | { kind: 'admin_required' }
    | { kind: 'already_member' }
    | { kind: 'already_in_house' }
    | { kind: 'house_not_found' }
  >;
  listPendingInvitesForHouse: (houseId: string, now: Date) => Promise<HouseInviteRecord[]>;
  listIncomingInvites: (email: string, now: Date) => Promise<Array<HouseInviteRecord & { houseName: string }>>;
  respondToInvite: (input: { inviteId: string; userId: string; action: 'accept' | 'decline'; now: Date }) => Promise<RespondToInviteResult>;
  revokeInvite: (input: { adminUserId: string; inviteId: string; now: Date }) => Promise<'revoked' | 'not_found' | 'not_pending' | 'expired' | 'admin_required'>;
  addExistingMember: (input: { adminUserId: string; email: string; now: Date }) => Promise<
    | { kind: 'added'; member: HouseMember }
    | { kind: 'admin_required' }
    | { kind: 'not_registered' }
    | { kind: 'already_member' }
    | { kind: 'already_in_house' }
  >;
  updateMemberRole: (input: { adminUserId: string; userId: string; role: HouseRole; now: Date }) => Promise<'updated' | 'admin_required' | 'not_found' | 'last_admin_required'>;
  removeMember: (input: { adminUserId: string; userId: string }) => Promise<'removed' | 'admin_required' | 'not_found' | 'last_admin_required'>;
  leaveHouse: (input: { userId: string }) => Promise<'left' | 'not_found' | 'last_admin_required'>;
  countAdmins: (houseId: string) => Promise<number>;
}

export class HouseMembershipExistsError extends Error {
  readonly code = 'house_membership_exists';

  constructor() {
    super('The account already belongs to a house');
    this.name = 'HouseMembershipExistsError';
  }
}

export type SeedHouseUser = HouseUserRecord;

const toHouseRecord = (house: typeof houses.$inferSelect): HouseRecord => ({
  id: house.id,
  name: house.name,
  createdByUserId: house.createdByUserId,
  timeZone: house.timeZone,
  timeZoneRevision: house.timeZoneRevision,
  createdAt: house.createdAt,
  updatedAt: house.updatedAt,
});

const toMembershipRecord = (membership: typeof houseMemberships.$inferSelect): HouseMembershipRecord => ({
  id: membership.id,
  houseId: membership.houseId,
  userId: membership.userId,
  role: membership.role as ValidatedHouseRole,
  joinedAt: membership.joinedAt,
  updatedAt: membership.updatedAt,
});

const toHouseSummary = (house: HouseRecord): HouseSummary => ({
  id: house.id,
  name: house.name,
  createdAt: house.createdAt.toISOString(),
});

const toHouseMember = (user: HouseUserRecord, membership: HouseMembershipRecord): HouseMember => ({
  userId: user.id,
  email: user.email,
  displayName: user.displayName,
  role: membership.role,
  joinedAt: membership.joinedAt.toISOString(),
});

const toState = (house: HouseRecord, membership: HouseMembershipRecord, members: HouseMember[]): HouseState => ({
  house: toHouseSummary(house),
  membership: { role: membership.role, joinedAt: membership.joinedAt.toISOString() },
  members,
});

const toInviteRecord = (invite: typeof houseInvites.$inferSelect): HouseInviteRecord => ({
  id: invite.id,
  houseId: invite.houseId,
  email: invite.email,
  invitedByUserId: invite.invitedByUserId,
  status: invite.status as HouseInviteStatus,
  expiresAt: invite.expiresAt,
  respondedAt: invite.respondedAt,
  respondedByUserId: invite.respondedByUserId,
  createdAt: invite.createdAt,
  updatedAt: invite.updatedAt,
});

export const toHouseInvite = (invite: HouseInviteRecord): HouseInvite => ({
  id: invite.id,
  houseId: invite.houseId,
  email: invite.email,
  invitedByUserId: invite.invitedByUserId,
  status: invite.status,
  createdAt: invite.createdAt.toISOString(),
  expiresAt: invite.expiresAt.toISOString(),
  respondedAt: invite.respondedAt?.toISOString() ?? null,
});

export const toIncomingHouseInvite = (invite: HouseInviteRecord & { houseName: string }): IncomingHouseInvite => ({
  ...toHouseInvite(invite),
  houseName: invite.houseName,
});

const createKeyedLock = () => {
  const tails = new Map<string, Promise<void>>();
  return async <T>(key: string, operation: () => Promise<T>): Promise<T> => {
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

export const createMemoryHouseRepository = (seedUsers: readonly SeedHouseUser[] = []): HouseRepository & {
  seedUser: (user: SeedHouseUser) => void;
} => {
  const usersById = new Map(seedUsers.map((user) => [user.id, user]));
  const usersByEmail = new Map(seedUsers.map((user) => [user.email.toLowerCase(), user]));
  const housesById = new Map<string, HouseRecord>();
  const membershipsByUser = new Map<string, HouseMembershipRecord>();
  const membershipsByHouse = new Map<string, HouseMembershipRecord[]>();
  const invitesById = new Map<string, HouseInviteRecord>();
  let inviteCounter = 0;
  const withHouseLock = createKeyedLock();

  const expireInviteIfNeeded = (invite: HouseInviteRecord, now: Date): boolean => {
    if (invite.status === 'pending' && invite.expiresAt.getTime() <= now.getTime()) {
      invite.status = 'expired';
      invite.updatedAt = now;
      return true;
    }
    return false;
  };

  const seedUser = (user: SeedHouseUser): void => {
    usersById.set(user.id, user);
    usersByEmail.set(user.email.toLowerCase(), user);
  };

  const getMembershipForUser = async (userId: string): Promise<HouseMembershipRecord | null> => membershipsByUser.get(userId) ?? null;
  const listMembers = (houseId: string): HouseMember[] => (membershipsByHouse.get(houseId) ?? [])
    .slice()
    .sort((left, right) => left.joinedAt.getTime() - right.joinedAt.getTime())
    .map((membership) => {
      const user = usersById.get(membership.userId);
      if (user === undefined) throw new Error('Seed user missing for membership');
      return toHouseMember(user, membership);
    });

  return {
    seedUser,
    createHouse: async ({ name, userId, now }) => {
      if (membershipsByUser.has(userId)) throw new HouseMembershipExistsError();
      const id = `house-${housesById.size + 1}`;
      const house: HouseRecord = {
        id, name, createdByUserId: userId, timeZone: APP_TIME_ZONE, timeZoneRevision: randomUUID(), createdAt: now, updatedAt: now,
      };
      const membership: HouseMembershipRecord = {
        id: `membership-${membershipsByUser.size + 1}`,
        houseId: id,
        userId,
        role: 'admin',
        joinedAt: now,
        updatedAt: now,
      };
      housesById.set(id, house);
      membershipsByUser.set(userId, membership);
      membershipsByHouse.set(id, [membership]);
      return { house, membership };
    },
    getStateForUser: async (userId) => {
      const membership = membershipsByUser.get(userId);
      if (membership === undefined) return null;
      const house = housesById.get(membership.houseId);
      if (house === undefined) return null;
      return toState(house, membership, listMembers(house.id));
    },
    getMembershipForUser,
    getTimeZoneForUser: async (userId) => {
      const initial = membershipsByUser.get(userId);
      if (initial === undefined) return { kind: 'membership_required' };
      return withHouseLock(initial.houseId, async () => {
        const current = membershipsByUser.get(userId);
        const house = housesById.get(initial.houseId);
        if (current?.houseId !== initial.houseId || house === undefined) return { kind: 'membership_required' };
        return { kind: 'ok', state: { timeZone: house.timeZone, revision: house.timeZoneRevision } };
      });
    },
    findUserByEmail: async (email) => usersByEmail.get(email.trim().toLowerCase()) ?? null,
    findUserById: async (userId) => usersById.get(userId) ?? null,

    createInvite: async ({ houseId, email, invitedByUserId, now, expiresAt }) => {
      if (!housesById.has(houseId)) return { kind: 'house_not_found' as const };
      const adminMembership = membershipsByUser.get(invitedByUserId);
      if (adminMembership?.houseId !== houseId || adminMembership.role !== 'admin') return { kind: 'admin_required' as const };
      const normalizedEmail = email.trim().toLowerCase();
      const target = usersByEmail.get(normalizedEmail);
      if (target !== undefined) {
        const existingMembership = membershipsByUser.get(target.id);
        if (existingMembership !== undefined) {
          return existingMembership.houseId === houseId
            ? { kind: 'already_member' as const }
            : { kind: 'already_in_house' as const };
        }
      }
      for (const invite of invitesById.values()) {
        if (invite.houseId === houseId && invite.email === normalizedEmail && invite.status === 'pending') {
          if (!expireInviteIfNeeded(invite, now)) return { kind: 'created' as const, invite };
        }
      }
      inviteCounter += 1;
      const invite: HouseInviteRecord = {
        id: `invite-${inviteCounter}`,
        houseId,
        email: normalizedEmail,
        invitedByUserId,
        status: 'pending',
        expiresAt,
        respondedAt: null,
        respondedByUserId: null,
        createdAt: now,
        updatedAt: now,
      };
      invitesById.set(invite.id, invite);
      return { kind: 'created' as const, invite };
    },

    listPendingInvitesForHouse: async (houseId, now) => [...invitesById.values()]
      .filter((invite) => invite.houseId === houseId && invite.status === 'pending' && !expireInviteIfNeeded(invite, now))
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime()),

    listIncomingInvites: async (email, now) => {
      const normalizedEmail = email.trim().toLowerCase();
      return [...invitesById.values()]
        .filter((invite) => invite.email === normalizedEmail && invite.status === 'pending' && !expireInviteIfNeeded(invite, now))
        .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
        .map((invite) => ({ ...invite, houseName: housesById.get(invite.houseId)?.name ?? '' }))
        .filter((invite) => housesById.has(invite.houseId));
    },

    respondToInvite: async ({ inviteId, userId, action, now }) => {
      const invite = invitesById.get(inviteId);
      if (invite === undefined) return { kind: 'not_found' as const };
      const user = usersById.get(userId);
      if (user === undefined || user.email.trim().toLowerCase() !== invite.email) return { kind: 'not_found' as const };
      if (expireInviteIfNeeded(invite, now)) return { kind: 'expired' as const };
      if (invite.status === 'accepted' && action === 'accept' && invite.respondedByUserId === userId) {
        const membership = membershipsByUser.get(userId);
        if (membership?.houseId === invite.houseId) return { kind: 'already_accepted' as const, invite };
        return { kind: 'not_pending' as const };
      }
      if (invite.status !== 'pending') return { kind: 'not_pending' as const };
      if (action === 'decline') {
        invite.status = 'declined';
        invite.respondedAt = now;
        invite.respondedByUserId = userId;
        invite.updatedAt = now;
        return { kind: 'declined' as const, invite };
      }
      if (user.emailVerifiedAt === null) return { kind: 'email_not_verified' as const };
      const existingMembership = membershipsByUser.get(userId);
      if (existingMembership !== undefined) {
        return existingMembership.houseId === invite.houseId
          ? { kind: 'already_member' as const }
          : { kind: 'already_in_house' as const };
      }
      if (!housesById.has(invite.houseId)) return { kind: 'not_found' as const };
      const membership: HouseMembershipRecord = {
        id: `membership-${membershipsByUser.size + 1}`,
        houseId: invite.houseId,
        userId,
        role: 'member',
        joinedAt: now,
        updatedAt: now,
      };
      membershipsByUser.set(userId, membership);
      membershipsByHouse.set(invite.houseId, [...(membershipsByHouse.get(invite.houseId) ?? []), membership]);
      invite.status = 'accepted';
      invite.respondedAt = now;
      invite.respondedByUserId = userId;
      invite.updatedAt = now;
      return { kind: 'accepted' as const, invite };
    },

    revokeInvite: async ({ adminUserId, inviteId, now }) => {
      const invite = invitesById.get(inviteId);
      if (invite === undefined) return 'not_found' as const;
      const adminMembership = membershipsByUser.get(adminUserId);
      if (adminMembership?.houseId !== invite.houseId || adminMembership.role !== 'admin') return 'admin_required' as const;
      if (expireInviteIfNeeded(invite, now)) return 'expired' as const;
      if (invite.status === 'revoked') return 'revoked' as const;
      if (invite.status !== 'pending') return 'not_pending' as const;
      invite.status = 'revoked';
      invite.respondedAt = now;
      invite.respondedByUserId = adminUserId;
      invite.updatedAt = now;
      return 'revoked' as const;
    },

    addExistingMember: async ({ adminUserId, email, now }) => {
      const adminMembership = membershipsByUser.get(adminUserId);
      if (adminMembership?.role !== 'admin') return { kind: 'admin_required' };
      const target = usersByEmail.get(email.trim().toLowerCase());
      if (target === undefined) return { kind: 'not_registered' };
      const existing = membershipsByUser.get(target.id);
      if (existing !== undefined) {
        return existing.houseId === adminMembership.houseId ? { kind: 'already_member' } : { kind: 'already_in_house' };
      }
      const membership: HouseMembershipRecord = {
        id: `membership-${membershipsByUser.size + 1}`,
        houseId: adminMembership.houseId,
        userId: target.id,
        role: 'member',
        joinedAt: now,
        updatedAt: now,
      };
      membershipsByUser.set(target.id, membership);
      membershipsByHouse.set(membership.houseId, [...(membershipsByHouse.get(membership.houseId) ?? []), membership]);
      return { kind: 'added', member: toHouseMember(target, membership) };
    },
    updateMemberRole: async ({ adminUserId, userId, role, now }) => {
      const adminMembership = membershipsByUser.get(adminUserId);
      const target = membershipsByUser.get(userId);
      if (adminMembership?.role !== 'admin') return 'admin_required';
      if (target === undefined || target.houseId !== adminMembership.houseId) return 'not_found';
      if (target.role === 'admin' && role === 'member'
        && (membershipsByHouse.get(target.houseId) ?? []).filter((membership) => membership.role === 'admin').length <= 1) {
        return 'last_admin_required';
      }
      target.role = role;
      target.updatedAt = now;
      return 'updated';
    },
    removeMember: async ({ adminUserId, userId }) => {
      const adminMembership = membershipsByUser.get(adminUserId);
      const target = membershipsByUser.get(userId);
      if (adminMembership?.role !== 'admin') return 'admin_required';
      if (target === undefined || target.houseId !== adminMembership.houseId) return 'not_found';
      if (target.role === 'admin'
        && (membershipsByHouse.get(target.houseId) ?? []).filter((membership) => membership.role === 'admin').length <= 1) {
        return 'last_admin_required';
      }
      membershipsByUser.delete(userId);
      membershipsByHouse.set(target.houseId, (membershipsByHouse.get(target.houseId) ?? []).filter((item) => item.userId !== userId));
      return 'removed';
    },
    leaveHouse: async ({ userId }) => {
      const membership = membershipsByUser.get(userId);
      if (membership === undefined) return 'not_found';
      const members = membershipsByHouse.get(membership.houseId) ?? [];
      const adminCount = members.filter((item) => item.role === 'admin').length;
      if (membership.role === 'admin' && adminCount <= 1 && members.length > 1) return 'last_admin_required';
      membershipsByUser.delete(userId);
      const remaining = members.filter((item) => item.userId !== userId);
      membershipsByHouse.set(membership.houseId, remaining);
      if (remaining.length === 0) {
        housesById.delete(membership.houseId);
        membershipsByHouse.delete(membership.houseId);
      }
      return 'left';
    },
    countAdmins: async (houseId) => (membershipsByHouse.get(houseId) ?? []).filter((membership) => membership.role === 'admin').length,
  };
};

export const createDrizzleHouseRepository = (database: ApplicationDatabase['db']): HouseRepository => {
  return {
    createHouse: async ({ name, userId, now }) => database.transaction(async (transaction) => {
      await transaction.execute(sql`SELECT id FROM ${users} WHERE id = ${userId} FOR UPDATE`);
      const [existingMembership] = await transaction.select({ id: houseMemberships.id })
        .from(houseMemberships)
        .where(eq(houseMemberships.userId, userId))
        .limit(1);
      if (existingMembership !== undefined) throw new HouseMembershipExistsError();
      const [house] = await transaction.insert(houses).values({ name, createdByUserId: userId, createdAt: now, updatedAt: now }).returning();
      const [membership] = await transaction.insert(houseMemberships).values({
        houseId: house.id,
        userId,
        role: 'admin',
        joinedAt: now,
        updatedAt: now,
      }).returning();
      return { house: toHouseRecord(house), membership: toMembershipRecord(membership) };
    }),
    getStateForUser: async (userId) => {
      const [row] = await database.select({ house: houses, membership: houseMemberships })
        .from(houseMemberships)
        .innerJoin(houses, eq(houses.id, houseMemberships.houseId))
        .where(eq(houseMemberships.userId, userId))
        .limit(1);
      if (row === undefined) return null;
      const members = await database.select({ user: users, profile: userProfiles, membership: houseMemberships })
        .from(houseMemberships)
        .innerJoin(users, eq(users.id, houseMemberships.userId))
        .leftJoin(userProfiles, eq(userProfiles.userId, users.id))
        .where(eq(houseMemberships.houseId, row.house.id))
        .orderBy(asc(houseMemberships.joinedAt));
      return toState(
        toHouseRecord(row.house),
        toMembershipRecord(row.membership),
        members.map((member) => toHouseMember({
          id: member.user.id,
          email: member.user.email,
          displayName: member.profile?.displayName ?? null,
          emailVerifiedAt: member.user.emailVerifiedAt,
        }, toMembershipRecord(member.membership))),
      );
    },
    getMembershipForUser: async (userId) => {
      const [membership] = await database.select().from(houseMemberships).where(eq(houseMemberships.userId, userId)).limit(1);
      return membership === undefined ? null : toMembershipRecord(membership);
    },
    findUserByEmail: async (email) => {
      const normalizedEmail = email.trim().toLowerCase();
      const [target] = await database.select({ user: users, profile: userProfiles })
        .from(users)
        .leftJoin(userProfiles, eq(userProfiles.userId, users.id))
        .where(sql`lower(${users.email}) = ${normalizedEmail}`)
        .limit(1);
      if (target === undefined) return null;
      return {
        id: target.user.id,
        email: target.user.email,
        displayName: target.profile?.displayName ?? null,
        emailVerifiedAt: target.user.emailVerifiedAt,
      };
    },
    findUserById: async (userId) => {
      const [target] = await database.select({ user: users, profile: userProfiles })
        .from(users)
        .leftJoin(userProfiles, eq(userProfiles.userId, users.id))
        .where(eq(users.id, userId))
        .limit(1);
      if (target === undefined) return null;
      return {
        id: target.user.id,
        email: target.user.email,
        displayName: target.profile?.displayName ?? null,
        emailVerifiedAt: target.user.emailVerifiedAt,
      };
    },
    createInvite: async ({ houseId, email, invitedByUserId, now, expiresAt }) => database.transaction(async (transaction) => {
      const houseRows = await transaction.execute(sql`SELECT id FROM ${houses} WHERE id = ${houseId} FOR UPDATE`);
      if (houseRows.length === 0) return { kind: 'house_not_found' as const };
      const [admin] = await transaction.select().from(houseMemberships)
        .where(and(eq(houseMemberships.userId, invitedByUserId), eq(houseMemberships.houseId, houseId)))
        .limit(1);
      if (admin?.role !== 'admin') return { kind: 'admin_required' as const };
      const normalizedEmail = email.trim().toLowerCase();
      const [target] = await transaction.select({ id: users.id }).from(users)
        .where(sql`lower(${users.email}) = ${normalizedEmail}`)
        .limit(1);
      if (target !== undefined) {
        const [existing] = await transaction.select().from(houseMemberships).where(eq(houseMemberships.userId, target.id)).limit(1);
        if (existing !== undefined) {
          return existing.houseId === houseId
            ? { kind: 'already_member' as const }
            : { kind: 'already_in_house' as const };
        }
      }
      const [pending] = await transaction.select().from(houseInvites)
        .where(and(eq(houseInvites.houseId, houseId), eq(houseInvites.email, normalizedEmail), eq(houseInvites.status, 'pending')))
        .orderBy(asc(houseInvites.createdAt))
        .limit(1);
      if (pending !== undefined) {
        if (pending.expiresAt.getTime() > now.getTime()) return { kind: 'created' as const, invite: toInviteRecord(pending) };
        await transaction.update(houseInvites).set({ status: 'expired', updatedAt: now }).where(eq(houseInvites.id, pending.id));
      }
      const [invite] = await transaction.insert(houseInvites).values({
        houseId,
        email: normalizedEmail,
        invitedByUserId,
        status: 'pending',
        expiresAt,
        createdAt: now,
        updatedAt: now,
      }).returning();
      return { kind: 'created' as const, invite: toInviteRecord(invite) };
    }),
    listPendingInvitesForHouse: async (houseId, now) => {
      const rows = await database.select().from(houseInvites)
        .where(and(eq(houseInvites.houseId, houseId), eq(houseInvites.status, 'pending')))
        .orderBy(asc(houseInvites.createdAt));
      return rows.map(toInviteRecord).filter((invite) => invite.expiresAt.getTime() > now.getTime());
    },
    listIncomingInvites: async (email, now) => {
      const normalizedEmail = email.trim().toLowerCase();
      const rows = await database.select({ invite: houseInvites, house: houses })
        .from(houseInvites)
        .innerJoin(houses, eq(houses.id, houseInvites.houseId))
        .where(and(eq(houseInvites.email, normalizedEmail), eq(houseInvites.status, 'pending')))
        .orderBy(asc(houseInvites.createdAt));
      return rows
        .map((row) => ({ ...toInviteRecord(row.invite), houseName: row.house.name }))
        .filter((invite) => invite.expiresAt.getTime() > now.getTime());
    },
    respondToInvite: async ({ inviteId, userId, action, now }) => database.transaction(async (transaction) => {
      const [initial] = await transaction.select({ houseId: houseInvites.houseId }).from(houseInvites)
        .where(eq(houseInvites.id, inviteId)).limit(1);
      if (initial === undefined) return { kind: 'not_found' as const };
      const houseRows = await transaction.execute(sql`SELECT id FROM ${houses} WHERE id = ${initial.houseId} FOR UPDATE`);
      if (houseRows.length === 0) return { kind: 'not_found' as const };
      const [locked] = await transaction.select().from(houseInvites)
        .where(eq(houseInvites.id, inviteId)).for('update').limit(1);
      if (locked === undefined) return { kind: 'not_found' as const };
      const invite = toInviteRecord(locked);
      const [user] = await transaction.select().from(users).where(eq(users.id, userId)).limit(1);
      if (user === undefined || user.email.trim().toLowerCase() !== invite.email) return { kind: 'not_found' as const };
      if (invite.status === 'pending' && invite.expiresAt.getTime() <= now.getTime()) {
        await transaction.update(houseInvites).set({ status: 'expired', updatedAt: now }).where(eq(houseInvites.id, invite.id));
        return { kind: 'expired' as const };
      }
      if (invite.status === 'accepted' && action === 'accept' && invite.respondedByUserId === userId) {
        const [membership] = await transaction.select().from(houseMemberships).where(eq(houseMemberships.userId, userId)).limit(1);
        return membership?.houseId === invite.houseId
          ? { kind: 'already_accepted' as const, invite }
          : { kind: 'not_pending' as const };
      }
      if (invite.status !== 'pending') return { kind: 'not_pending' as const };
      if (action === 'decline') {
        const [updated] = await transaction.update(houseInvites)
          .set({ status: 'declined', respondedAt: now, respondedByUserId: userId, updatedAt: now })
          .where(eq(houseInvites.id, invite.id)).returning();
        return { kind: 'declined' as const, invite: toInviteRecord(updated) };
      }
      if (user.emailVerifiedAt === null) return { kind: 'email_not_verified' as const };
      const [existing] = await transaction.select().from(houseMemberships).where(eq(houseMemberships.userId, userId)).limit(1);
      if (existing !== undefined) {
        return existing.houseId === invite.houseId
          ? { kind: 'already_member' as const }
          : { kind: 'already_in_house' as const };
      }
      await transaction.insert(houseMemberships).values({
        houseId: invite.houseId,
        userId,
        role: 'member',
        joinedAt: now,
        updatedAt: now,
      });
      const [updated] = await transaction.update(houseInvites)
        .set({ status: 'accepted', respondedAt: now, respondedByUserId: userId, updatedAt: now })
        .where(eq(houseInvites.id, invite.id)).returning();
      return { kind: 'accepted' as const, invite: toInviteRecord(updated) };
    }),
    revokeInvite: async ({ adminUserId, inviteId, now }) => database.transaction(async (transaction) => {
      const [initial] = await transaction.select({ houseId: houseInvites.houseId }).from(houseInvites)
        .where(eq(houseInvites.id, inviteId)).limit(1);
      if (initial === undefined) return 'not_found' as const;
      const houseRows = await transaction.execute(sql`SELECT id FROM ${houses} WHERE id = ${initial.houseId} FOR UPDATE`);
      if (houseRows.length === 0) return 'not_found' as const;
      const [admin] = await transaction.select().from(houseMemberships)
        .where(and(eq(houseMemberships.userId, adminUserId), eq(houseMemberships.houseId, initial.houseId)))
        .limit(1);
      if (admin?.role !== 'admin') return 'admin_required' as const;
      const [locked] = await transaction.select().from(houseInvites)
        .where(eq(houseInvites.id, inviteId)).for('update').limit(1);
      if (locked === undefined) return 'not_found' as const;
      const invite = toInviteRecord(locked);
      if (invite.status === 'pending' && invite.expiresAt.getTime() <= now.getTime()) {
        await transaction.update(houseInvites).set({ status: 'expired', updatedAt: now }).where(eq(houseInvites.id, invite.id));
        return 'expired' as const;
      }
      if (invite.status === 'revoked') return 'revoked' as const;
      if (invite.status !== 'pending') return 'not_pending' as const;
      await transaction.update(houseInvites)
        .set({ status: 'revoked', respondedAt: now, respondedByUserId: adminUserId, updatedAt: now })
        .where(eq(houseInvites.id, invite.id));
      return 'revoked' as const;
    }),
    getTimeZoneForUser: async (userId) => database.transaction(async (transaction) => {
      await transaction.execute(sql`SELECT id FROM ${users} WHERE id = ${userId} FOR SHARE`);
      const [membership] = await transaction.select({ houseId: houseMemberships.houseId })
        .from(houseMemberships).where(eq(houseMemberships.userId, userId)).limit(1);
      if (membership === undefined) return { kind: 'membership_required' as const };
      const rows = await transaction.execute(sql`SELECT id FROM ${houses} WHERE id = ${membership.houseId} FOR SHARE`);
      if (rows.length === 0) return { kind: 'membership_required' as const };
      const [currentMembership] = await transaction.select({ houseId: houseMemberships.houseId })
        .from(houseMemberships).where(and(
          eq(houseMemberships.userId, userId), eq(houseMemberships.houseId, membership.houseId),
        )).limit(1);
      if (currentMembership === undefined) return { kind: 'membership_required' as const };
      const [house] = await transaction.select({ timeZone: houses.timeZone, revision: houses.timeZoneRevision })
        .from(houses).where(eq(houses.id, membership.houseId)).limit(1);
      if (house === undefined) return { kind: 'membership_required' as const };
      return { kind: 'ok' as const, state: { timeZone: house.timeZone, revision: house.revision } };
    }),

    addExistingMember: async ({ adminUserId, email, now }) => database.transaction(async (transaction) => {
      const [adminMembership] = await transaction.select().from(houseMemberships).where(eq(houseMemberships.userId, adminUserId)).limit(1);
      if (adminMembership?.role !== 'admin') return { kind: 'admin_required' as const };
      const [target] = await transaction.select({ user: users, profile: userProfiles })
        .from(users)
        .leftJoin(userProfiles, eq(userProfiles.userId, users.id))
        .where(sql`lower(${users.email}) = ${email.trim().toLowerCase()}`)
        .limit(1);
      if (target === undefined) return { kind: 'not_registered' as const };
      await transaction.execute(sql`SELECT id FROM ${users} WHERE id = ${target.user.id} FOR UPDATE`);
      await transaction.execute(sql`SELECT id FROM ${houses} WHERE id = ${adminMembership.houseId} FOR UPDATE`);
      const [currentAdmin] = await transaction.select({ role: houseMemberships.role })
        .from(houseMemberships)
        .where(and(
          eq(houseMemberships.userId, adminUserId),
          eq(houseMemberships.houseId, adminMembership.houseId),
        ))
        .limit(1);
      if (currentAdmin?.role !== 'admin') return { kind: 'admin_required' as const };
      const [existing] = await transaction.select().from(houseMemberships).where(eq(houseMemberships.userId, target.user.id)).limit(1);
      if (existing !== undefined) {
        return existing.houseId === adminMembership.houseId ? { kind: 'already_member' as const } : { kind: 'already_in_house' as const };
      }
      const [membership] = await transaction.insert(houseMemberships).values({
        houseId: adminMembership.houseId,
        userId: target.user.id,
        role: 'member',
        joinedAt: now,
        updatedAt: now,
      }).returning();
      return {
        kind: 'added' as const,
        member: toHouseMember({
          id: target.user.id,
          email: target.user.email,
          displayName: target.profile?.displayName ?? null,
          emailVerifiedAt: target.user.emailVerifiedAt,
        }, toMembershipRecord(membership)),
      };
    }),
    updateMemberRole: async ({ adminUserId, userId, role, now }) => database.transaction(async (transaction) => {
      const [admin] = await transaction.select().from(houseMemberships).where(eq(houseMemberships.userId, adminUserId)).limit(1);
      if (admin?.role !== 'admin') return 'admin_required' as const;
      await transaction.execute(sql`SELECT id FROM ${houses} WHERE id = ${admin.houseId} FOR UPDATE`);
      const [currentAdmin] = await transaction.select({ id: houseMemberships.id, role: houseMemberships.role })
        .from(houseMemberships)
        .where(and(eq(houseMemberships.userId, adminUserId), eq(houseMemberships.houseId, admin.houseId)))
        .limit(1);
      if (currentAdmin?.role !== 'admin') return 'admin_required' as const;
      const [target] = await transaction.select().from(houseMemberships).where(and(eq(houseMemberships.userId, userId), eq(houseMemberships.houseId, admin.houseId))).limit(1);
      if (target === undefined) return 'not_found' as const;
      if (target.role === 'admin' && role === 'member') {
        const admins = await transaction.select({ id: houseMemberships.id }).from(houseMemberships).where(and(
          eq(houseMemberships.houseId, admin.houseId),
          eq(houseMemberships.role, 'admin'),
        ));
        if (admins.length <= 1) return 'last_admin_required' as const;
      }
      if (target.role === 'admin' && role === 'member') {
        await transaction.update(s2sServiceGrants).set({ revokedAt: now }).where(and(eq(s2sServiceGrants.sponsorMembershipId, target.id), sql`${s2sServiceGrants.revokedAt} IS NULL`));
        await transaction.update(s2sServiceCredentials).set({ revokedAt: now }).where(and(sql`${s2sServiceCredentials.grantId} IN (SELECT id FROM s2s_service_grants WHERE sponsor_membership_id = ${target.id})` , sql`${s2sServiceCredentials.revokedAt} IS NULL`));
      }
      await transaction.update(houseMemberships).set({ role, updatedAt: now }).where(eq(houseMemberships.id, target.id));
      return 'updated' as const;
    }),
    removeMember: async ({ adminUserId, userId }) => database.transaction(async (transaction) => {
      const [admin] = await transaction.select().from(houseMemberships).where(eq(houseMemberships.userId, adminUserId)).limit(1);
      if (admin?.role !== 'admin') return 'admin_required' as const;
      await transaction.execute(sql`SELECT id FROM ${houses} WHERE id = ${admin.houseId} FOR UPDATE`);
      const [currentAdmin] = await transaction.select({ role: houseMemberships.role })
        .from(houseMemberships)
        .where(and(eq(houseMemberships.userId, adminUserId), eq(houseMemberships.houseId, admin.houseId)))
        .limit(1);
      if (currentAdmin?.role !== 'admin') return 'admin_required' as const;
      const [target] = await transaction.select().from(houseMemberships).where(and(eq(houseMemberships.userId, userId), eq(houseMemberships.houseId, admin.houseId))).limit(1);
      if (target === undefined) return 'not_found' as const;
      if (target.role === 'admin') {
        const admins = await transaction.select({ id: houseMemberships.id }).from(houseMemberships).where(and(
          eq(houseMemberships.houseId, admin.houseId),
          eq(houseMemberships.role, 'admin'),
        ));
        if (admins.length <= 1) return 'last_admin_required' as const;
      }
      await transaction.delete(houseMemberships).where(eq(houseMemberships.id, target.id));
      return 'removed' as const;
    }),
    leaveHouse: async ({ userId }) => database.transaction(async (transaction) => {
      const [membership] = await transaction.select().from(houseMemberships).where(eq(houseMemberships.userId, userId)).limit(1);
      if (membership === undefined) return 'not_found' as const;
      await transaction.execute(sql`SELECT id FROM ${houses} WHERE id = ${membership.houseId} FOR UPDATE`);
      const [currentMembership] = await transaction.select().from(houseMemberships).where(and(
        eq(houseMemberships.userId, userId),
        eq(houseMemberships.houseId, membership.houseId),
      )).limit(1);
      if (currentMembership === undefined) return 'not_found' as const;
      const members = await transaction.select({ id: houseMemberships.id, role: houseMemberships.role })
        .from(houseMemberships)
        .where(eq(houseMemberships.houseId, currentMembership.houseId));
      const adminCount = members.filter((member) => member.role === 'admin').length;
      if (currentMembership.role === 'admin' && adminCount <= 1 && members.length > 1) return 'last_admin_required' as const;
      await transaction.delete(houseMemberships).where(eq(houseMemberships.id, currentMembership.id));
      if (members.length === 1) {
        await transaction.delete(dinnerConsumptionReceipts).where(and(
          eq(dinnerConsumptionReceipts.scopeType, 'house'),
          eq(dinnerConsumptionReceipts.scopeId, currentMembership.houseId),
        ));
        await transaction.delete(syncItems).where(and(eq(syncItems.scopeType, 'house'), eq(syncItems.scopeId, currentMembership.houseId)));
        await transaction.delete(processedSyncMutations).where(and(
          eq(processedSyncMutations.scopeType, 'house'),
          eq(processedSyncMutations.scopeId, currentMembership.houseId),
        ));
        await transaction.delete(houses).where(eq(houses.id, currentMembership.houseId));
      }
      return 'left' as const;
    }),
    countAdmins: async (houseId) => {
      const rows = await database.select({ role: houseMemberships.role }).from(houseMemberships).where(eq(houseMemberships.houseId, houseId));
      return rows.filter((row) => row.role === 'admin').length;
    },
  };
};

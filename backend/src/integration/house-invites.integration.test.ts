import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { eq } from 'drizzle-orm';
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { createDrizzleAuthRepository } from '../auth/repository.js';
import { createDatabase } from '../db/client.js';
import { houseInvites, houseMemberships } from '../db/schema.js';
import { createDrizzleHouseRepository } from '../house/repository.js';
import { createHouseService } from '../house/service.js';
import { createDrizzleSyncRepository } from '../sync/repository.js';

const databaseUrl = process.env.INTEGRATION_DATABASE_URL;
const runIntegration = databaseUrl !== undefined ? describe : describe.skip;

runIntegration('PostgreSQL house invitations (phase 2)', () => {
  const database = databaseUrl === undefined ? null : createDatabase(databaseUrl);

  beforeAll(async () => {
    if (database === null) throw new Error('Integration database is not configured');
    await migrate(database.db, {
      migrationsFolder: join(dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations'),
    });
    await migrate(database.db, {
      migrationsFolder: join(dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations'),
    });
    await database.ping();
  });

  afterAll(async () => {
    await database?.close();
  });

  const setup = async () => {
    if (database === null) throw new Error('Integration database is not configured');
    const authRepository = createDrizzleAuthRepository(database.db);
    const houseRepository = createDrizzleHouseRepository(database.db);
    const syncRepository = createDrizzleSyncRepository(database.db, {
      scopeResolver: async (userId) => {
        const membership = await houseRepository.getMembershipForUser(userId);
        return membership === null ? null : { kind: 'house', id: membership.houseId };
      },
    });
    const service = createHouseService({ repository: houseRepository, syncRepository });
    const suffix = randomUUID();
    const verifiedAt = new Date();
    const admin = await authRepository.createUser({ email: `invite-admin-${suffix}@example.com`, passwordHash: null, emailVerifiedAt: verifiedAt });
    const member = await authRepository.createUser({ email: `invite-member-${suffix}@example.com`, passwordHash: null, emailVerifiedAt: verifiedAt });
    const outsider = await authRepository.createUser({ email: `invite-outsider-${suffix}@example.com`, passwordHash: null, emailVerifiedAt: verifiedAt });
    const unverified = await authRepository.createUser({ email: `invite-unverified-${suffix}@example.com`, passwordHash: null, emailVerifiedAt: null });
    return { authRepository, houseRepository, syncRepository, service, admin, member, outsider, unverified };
  };

  it('creates no membership or migration before acceptance, then migrates after explicit acceptance', async () => {
    if (database === null) throw new Error('Integration database is not configured');
    const { syncRepository, service, admin, member } = await setup();
    const suffix = randomUUID();
    const itemId = `invite-entry-${suffix}`;
    const timestamp = new Date().toISOString();
    await syncRepository.applyMutation(member.id, {
      mutationId: randomUUID(), deviceId: `invite-device-${suffix}`, entityType: 'dinner_entry', entityId: itemId,
      operation: 'upsert',
      payload: {
        id: itemId, date: timestamp.slice(0, 10), text: 'Diario prima della casa', servings: null,
        note: null, recipes: [], authorId: 'forged-author', createdAt: timestamp, updatedAt: timestamp,
      },
      clientUpdatedAt: timestamp, syncScope: `account:${member.id}`,
    });

    const houseId = (await service.createHouse(admin.id, 'Casa inviti')).state.house!.id;
    const invite = await service.createInvite(admin.id, ` ${member.email.toUpperCase()} `);
    expect(invite).toMatchObject({ status: 'pending', email: member.email, houseId });

    // No membership, no migration yet: the admin cannot read the personal item.
    expect(await service.listIncomingInvites(member.id)).toMatchObject([{ id: invite.id, houseName: 'Casa inviti' }]);
    const membershipsBefore = await database.db.select().from(houseMemberships).where(eq(houseMemberships.userId, member.id));
    expect(membershipsBefore).toEqual([]);
    await expect(syncRepository.readEntity(admin.id, 'dinner_entry', itemId)).resolves.toBeNull();
    const [pendingRow] = await database.db.select().from(houseInvites).where(eq(houseInvites.id, invite.id));
    expect(pendingRow.status).toBe('pending');

    const accepted = await service.respondToInvite(member.id, invite.id, 'accept');
    expect(accepted.status).toBe('accepted');

    const [membership] = await database.db.select().from(houseMemberships).where(eq(houseMemberships.userId, member.id));
    expect(membership).toMatchObject({ houseId, role: 'member' });
    const [acceptedRow] = await database.db.select().from(houseInvites).where(eq(houseInvites.id, invite.id));
    expect(acceptedRow).toMatchObject({ status: 'accepted', respondedByUserId: member.id });
    expect(acceptedRow.respondedAt).not.toBeNull();
    // Personal shared data migrated to the house scope on acceptance.
    await expect(syncRepository.readEntity(admin.id, 'dinner_entry', itemId)).resolves.toMatchObject({
      syncScope: `house:${houseId}`,
      payload: expect.objectContaining({ id: itemId, text: 'Diario prima della casa', authorId: member.id }),
    });

    // Double acceptance stays idempotent while still a member.
    await service.respondToInvite(member.id, invite.id, 'accept');
    const membershipsAfter = await database.db.select().from(houseMemberships).where(eq(houseMemberships.userId, member.id));
    expect(membershipsAfter).toHaveLength(1);
  }, 30_000);

  it('enforces owner-only responses, revoke, and expiry in PostgreSQL transactions', async () => {
    if (database === null) throw new Error('Integration database is not configured');
    const { houseRepository, service, admin, member, outsider, unverified } = await setup();
    const houseId = (await service.createHouse(admin.id, 'Casa inviti 2')).state.house!.id;

    const invite = await service.createInvite(admin.id, member.email);
    await expect(service.respondToInvite(outsider.id, invite.id, 'accept')).rejects.toMatchObject({ code: 'house_invite_not_found', status: 404 });

    await service.revokeInvite(admin.id, invite.id);
    await expect(service.respondToInvite(member.id, invite.id, 'accept')).rejects.toMatchObject({ code: 'house_invite_not_pending', status: 409 });
    const [revokedRow] = await database.db.select().from(houseInvites).where(eq(houseInvites.id, invite.id));
    expect(revokedRow).toMatchObject({ status: 'revoked', respondedByUserId: admin.id });

    // Expired pending invite (inserted already past expiry) cannot be accepted.
    const now = new Date();
    const expiredResult = await houseRepository.createInvite({
      houseId,
      email: unverified.email,
      invitedByUserId: admin.id,
      now,
      expiresAt: new Date(now.getTime() - 1000),
    });
    expect(expiredResult.kind).toBe('created');
    if (expiredResult.kind !== 'created') throw new Error('Expected invite creation');
    await expect(service.respondToInvite(unverified.id, expiredResult.invite.id, 'accept')).rejects.toMatchObject({ code: 'house_invite_expired', status: 409 });
    const memberships = await database.db.select().from(houseMemberships).where(eq(houseMemberships.userId, unverified.id));
    expect(memberships).toEqual([]);
  }, 30_000);
});

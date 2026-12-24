import { describe, expect, it, vi } from 'vitest';
import { AuthServiceError } from '../auth/service.js';
import type { SyncRepository } from '../sync/repository.js';
import { createHouseService } from './service.js';
import { createMemoryHouseRepository, HouseMembershipExistsError } from './repository.js';

describe('house service', () => {
  it('maps a membership conflict detected inside the create transaction to a typed conflict', async () => {
    const repository = {
      ...createMemoryHouseRepository([
        { id: 'admin-1', email: 'admin@example.com', displayName: 'Admin', emailVerifiedAt: new Date() },
      ]),
      getMembershipForUser: async () => null,
      createHouse: async () => { throw new HouseMembershipExistsError(); },
    };
    const service = createHouseService({ repository });

    await expect(service.createHouse('admin-1', 'Casa')).rejects.toMatchObject({
      code: 'house_membership_exists',
      status: 409,
    });
  });

  it('rejects direct addition of an existing user without invitation (security block)', async () => {
    const repository = createMemoryHouseRepository([
      { id: 'admin-1', email: 'admin@example.com', displayName: 'Admin', emailVerifiedAt: new Date() },
      { id: 'member-1', email: 'member@example.com', displayName: 'Member', emailVerifiedAt: new Date() },
    ]);
    const migrateUserSharedDataToHouse = vi.fn<SyncRepository['migrateUserSharedDataToHouse']>().mockResolvedValue(undefined);
    const syncRepository = { migrateUserSharedDataToHouse } as unknown as SyncRepository;
    const service = createHouseService({ repository, syncRepository });
    await service.createHouse('admin-1', 'Casa');

    await expect(service.addMember('admin-1', 'member@example.com')).rejects.toMatchObject({
      code: 'house_invite_required',
      status: 409,
    });
    // No membership created for the target
    await expect(repository.getMembershipForUser('member-1')).resolves.toBeNull();
    // No data migration attempted for the target (creator migration on createHouse is expected)
    expect(migrateUserSharedDataToHouse).toHaveBeenCalledTimes(1);
    expect(migrateUserSharedDataToHouse).toHaveBeenCalledWith('admin-1', 'house-1');
  });

  it('rejects direct addition even when target email is unverified', async () => {
    const repository = createMemoryHouseRepository([
      { id: 'admin-1', email: 'admin@example.com', displayName: 'Admin', emailVerifiedAt: new Date() },
      { id: 'member-1', email: 'unverified@example.com', displayName: 'Unverified', emailVerifiedAt: null },
    ]);
    const migrateUserSharedDataToHouse = vi.fn<SyncRepository['migrateUserSharedDataToHouse']>().mockResolvedValue(undefined);
    const syncRepository = { migrateUserSharedDataToHouse } as unknown as SyncRepository;
    const service = createHouseService({ repository, syncRepository });
    await service.createHouse('admin-1', 'Casa');

    await expect(service.addMember('admin-1', 'unverified@example.com')).rejects.toMatchObject({
      code: 'house_invite_required',
      status: 409,
    });
    await expect(repository.getMembershipForUser('member-1')).resolves.toBeNull();
    expect(migrateUserSharedDataToHouse).toHaveBeenCalledTimes(1);
    expect(migrateUserSharedDataToHouse).toHaveBeenCalledWith('admin-1', 'house-1');
  });

  it('rejects direct addition when the existing target email is given in mixed case', async () => {
    const repository = createMemoryHouseRepository([
      { id: 'admin-1', email: 'admin@example.com', displayName: 'Admin', emailVerifiedAt: new Date() },
      { id: 'member-1', email: 'Member@Example.com', displayName: 'Member', emailVerifiedAt: new Date() },
    ]);
    const migrateUserSharedDataToHouse = vi.fn<SyncRepository['migrateUserSharedDataToHouse']>().mockResolvedValue(undefined);
    const syncRepository = { migrateUserSharedDataToHouse } as unknown as SyncRepository;
    const service = createHouseService({ repository, syncRepository });
    await service.createHouse('admin-1', 'Casa');

    await expect(service.addMember('admin-1', ' MEMBER@EXAMPLE.COM ')).rejects.toMatchObject({
      code: 'house_invite_required',
      status: 409,
    });
    await expect(repository.getMembershipForUser('member-1')).resolves.toBeNull();
    expect(migrateUserSharedDataToHouse).toHaveBeenCalledTimes(1);
    expect(migrateUserSharedDataToHouse).toHaveBeenCalledWith('admin-1', 'house-1');
  });

  it('rejects direct addition by admin for existing users; non-admin gets admin_required regardless of target', async () => {
    const repository = createMemoryHouseRepository([
      { id: 'admin-1', email: 'admin@example.com', displayName: 'Admin', emailVerifiedAt: new Date() },
      { id: 'member-1', email: 'member@example.com', displayName: 'Member', emailVerifiedAt: new Date() },
      { id: 'member-2', email: 'member2@example.com', displayName: 'Member2', emailVerifiedAt: new Date() },
    ]);
    const service = createHouseService({ repository });
    await service.createHouse('admin-1', 'Casa');
    // Setup: add member-1 via repository directly (bypasses service block for test setup)
    await repository.addExistingMember({ adminUserId: 'admin-1', email: 'member@example.com', now: new Date() });

    // Admin tries to add another existing user (member-2) - should be rejected with invite_required
    await expect(service.addMember('admin-1', 'member2@example.com')).rejects.toMatchObject({
      code: 'house_invite_required',
      status: 409,
    });
    await expect(repository.getMembershipForUser('member-2')).resolves.toBeNull();

    // Non-admin trying to add an existing user gets admin_required first (not masked by invite_required)
    await expect(service.addMember('member-1', 'member2@example.com')).rejects.toMatchObject({
      code: 'house_admin_required',
      status: 403,
    });

    // Non-admin trying to add a non-existing user gets admin_required (existing check preserved)
    await expect(service.addMember('member-1', 'missing@example.com')).rejects.toMatchObject({
      code: 'house_admin_required',
      status: 403,
    });
  });

  it('still migrates creator data on createHouse (legitimate migration)', async () => {
    const repository = createMemoryHouseRepository([
      { id: 'admin-1', email: 'admin@example.com', displayName: 'Admin', emailVerifiedAt: new Date() },
    ]);
    const migrateUserSharedDataToHouse = vi.fn<SyncRepository['migrateUserSharedDataToHouse']>().mockResolvedValue(undefined);
    const syncRepository = { migrateUserSharedDataToHouse } as unknown as SyncRepository;
    const service = createHouseService({ repository, syncRepository });

    await service.createHouse('admin-1', 'Casa');

    expect(migrateUserSharedDataToHouse).toHaveBeenCalledTimes(1);
    expect(migrateUserSharedDataToHouse).toHaveBeenCalledWith('admin-1', 'house-1');
  });

  it('keeps a created membership retryable when the first pantry merge fails', async () => {
    const repository = createMemoryHouseRepository([
      { id: 'admin-1', email: 'admin@example.com', displayName: 'Admin', emailVerifiedAt: new Date() },
    ]);
    const mergeUserPantryToHouse = vi.fn<SyncRepository['mergeUserPantryToHouse']>()
      .mockRejectedValueOnce(new Error('temporary merge failure'))
      .mockResolvedValueOnce({ addedLots: 0, mergedLots: 0, mergedGroups: 0, importedStaples: 0 });
    const service = createHouseService({ repository, syncRepository: { mergeUserPantryToHouse } as unknown as SyncRepository });

    await expect(service.createHouse('admin-1', 'Casa')).rejects.toThrow('temporary merge failure');
    await expect(repository.getMembershipForUser('admin-1')).resolves.toMatchObject({ houseId: 'house-1' });
    await expect(service.getState('admin-1')).resolves.toMatchObject({ house: { id: 'house-1' } });
    expect(mergeUserPantryToHouse).toHaveBeenCalledTimes(2);
  });

  it('triggers member migration on getState and retries on failure', async () => {
    const repository = createMemoryHouseRepository([
      { id: 'admin-1', email: 'admin@example.com', displayName: 'Admin', emailVerifiedAt: new Date() },
      { id: 'member-1', email: 'member@example.com', displayName: 'Member', emailVerifiedAt: new Date() },
    ]);
    const mergeUserPantryToHouse = vi.fn<SyncRepository['mergeUserPantryToHouse']>()
      .mockResolvedValueOnce({ addedLots: 0, mergedLots: 0, mergedGroups: 0, importedStaples: 0 }) // creator migration
      .mockRejectedValueOnce(new Error('temporary member merge failure')) // member migration fails
      .mockResolvedValueOnce({ addedLots: 0, mergedLots: 0, mergedGroups: 0, importedStaples: 0 }); // retry succeeds
    const service = createHouseService({ repository, syncRepository: { mergeUserPantryToHouse } as unknown as SyncRepository });
    await service.createHouse('admin-1', 'Casa');
    // Setup: add member-1 via repository directly (bypasses service block for test setup)
    await repository.addExistingMember({ adminUserId: 'admin-1', email: 'member@example.com', now: new Date() });

    // First getState triggers migration which fails (legacy path throws raw error)
    await expect(service.getState('member-1')).rejects.toThrow('temporary member merge failure');
    // Second getState retries and succeeds
    await expect(service.getState('member-1')).resolves.toMatchObject({ house: { id: 'house-1' } });
    expect(mergeUserPantryToHouse).toHaveBeenCalledTimes(3);
  });

  it('automatically merges guest pantry data into the member house', async () => {
    const repository = createMemoryHouseRepository([
      { id: 'admin-1', email: 'admin@example.com', displayName: 'Admin', emailVerifiedAt: new Date() },
    ]);
    const mergeGuestPantryToHouse = vi.fn<SyncRepository['mergeGuestPantryToHouse']>().mockResolvedValue({
      addedLots: 1,
      mergedLots: 0,
      mergedGroups: 0,
      importedStaples: 1,
    });
    const syncRepository = { mergeGuestPantryToHouse } as unknown as SyncRepository;
    const service = createHouseService({ repository, syncRepository });
    await service.createHouse('admin-1', 'Casa');

    await service.mergeGuestPantry('admin-1', {
      deviceId: 'device-1',
      lots: [],
      stapleIds: ['salt'],
    });

    expect(mergeGuestPantryToHouse).toHaveBeenCalledWith('admin-1', 'house-1', {
      deviceId: 'device-1',
      lots: [],
      stapleIds: ['salt'],
    });
  });

  it('returns a typed error without changing membership when the email is not registered', async () => {
    const repository = createMemoryHouseRepository([
      { id: 'admin-1', email: 'admin@example.com', displayName: 'Admin', emailVerifiedAt: new Date() },
    ]);
    const service = createHouseService({ repository });
    await service.createHouse('admin-1', 'Casa');

    await expect(service.addMember('admin-1', 'missing@example.com')).rejects.toMatchObject({
      code: 'house_email_not_registered',
      status: 404,
    });
    await expect(service.getState('admin-1')).resolves.toMatchObject({ members: [expect.objectContaining({ userId: 'admin-1' })] });
  });

  it('distinguishes duplicate membership and membership in another house', async () => {
    const repository = createMemoryHouseRepository([
      { id: 'admin-1', email: 'admin@example.com', displayName: 'Admin', emailVerifiedAt: new Date() },
      { id: 'member-1', email: 'member@example.com', displayName: 'Member', emailVerifiedAt: new Date() },
      { id: 'admin-2', email: 'second@example.com', displayName: 'Second', emailVerifiedAt: new Date() },
    ]);
    const service = createHouseService({ repository });
    await service.createHouse('admin-1', 'Casa A');
    await service.createHouse('admin-2', 'Casa B');
    // Setup via repository directly (after houses exist)
    await repository.addExistingMember({ adminUserId: 'admin-1', email: 'member@example.com', now: new Date() });

    // Already-member / already-in-house must not be masked by house_invite_required
    await expect(service.addMember('admin-1', 'member@example.com')).rejects.toMatchObject({ code: 'house_user_already_member' });
    await expect(service.addMember('admin-1', 'second@example.com')).rejects.toMatchObject({ code: 'house_user_already_in_house' });

    // Repository-level checks still work when called directly
    const dupResult = await repository.addExistingMember({ adminUserId: 'admin-1', email: 'member@example.com', now: new Date() });
    expect(dupResult.kind).toBe('already_member');
    const otherHouseResult = await repository.addExistingMember({ adminUserId: 'admin-1', email: 'second@example.com', now: new Date() });
    expect(otherHouseResult.kind).toBe('already_in_house');
  });

  it('prevents removing or demoting the last admin', async () => {
    const repository = createMemoryHouseRepository([
      { id: 'admin-1', email: 'admin@example.com', displayName: 'Admin', emailVerifiedAt: new Date() },
    ]);
    const service = createHouseService({ repository });
    await service.createHouse('admin-1', 'Casa');

    await expect(service.changeRole('admin-1', 'admin-1', 'member')).rejects.toMatchObject({ code: 'house_last_admin_required' });
    await expect(service.removeMember('admin-1', 'admin-1')).rejects.toMatchObject({ code: 'house_last_admin_required' });
  });

  it('allows a member to leave and blocks the last admin while other members remain', async () => {
    const repository = createMemoryHouseRepository([
      { id: 'admin-1', email: 'admin@example.com', displayName: 'Admin', emailVerifiedAt: new Date() },
      { id: 'member-1', email: 'member@example.com', displayName: 'Member', emailVerifiedAt: new Date() },
    ]);
    const service = createHouseService({ repository });
    await service.createHouse('admin-1', 'Casa');
    // Setup via repository directly (after house exists)
    await repository.addExistingMember({ adminUserId: 'admin-1', email: 'member@example.com', now: new Date() });

    await expect(service.leaveHouse('admin-1')).rejects.toMatchObject({ code: 'house_last_admin_required' });
    await service.leaveHouse('member-1');
    await expect(service.getState('member-1')).resolves.toBeNull();
    await expect(service.leaveHouse('admin-1')).resolves.toBeUndefined();
  });

  it('deletes an empty house when its only admin leaves', async () => {
    const repository = createMemoryHouseRepository([
      { id: 'admin-1', email: 'admin@example.com', displayName: 'Admin', emailVerifiedAt: new Date() },
    ]);
    const service = createHouseService({ repository });
    await service.createHouse('admin-1', 'Casa');

    await service.leaveHouse('admin-1');

    await expect(service.getState('admin-1')).resolves.toBeNull();
  });

  it('copies house data back before leave/removal, but not for a blocked last admin (#98)', async () => {
    const repository = createMemoryHouseRepository([
      { id: 'admin-1', email: 'admin@example.com', displayName: 'Admin', emailVerifiedAt: new Date() },
      { id: 'member-1', email: 'member@example.com', displayName: 'Member', emailVerifiedAt: new Date() },
      { id: 'member-2', email: 'second@example.com', displayName: 'Second', emailVerifiedAt: new Date() },
    ]);
    const copyHouseSharedDataToUser = vi.fn<SyncRepository['copyHouseSharedDataToUser']>().mockResolvedValue(undefined);
    const syncRepository = { copyHouseSharedDataToUser } as unknown as SyncRepository;
    const service = createHouseService({ repository, syncRepository });
    const { state } = await service.createHouse('admin-1', 'Casa');
    const houseId = state.house?.id;
    await repository.addExistingMember({ adminUserId: 'admin-1', email: 'member@example.com', now: new Date() });
    await repository.addExistingMember({ adminUserId: 'admin-1', email: 'second@example.com', now: new Date() });

    await expect(service.leaveHouse('admin-1')).rejects.toMatchObject({ code: 'house_last_admin_required' });
    expect(copyHouseSharedDataToUser).not.toHaveBeenCalled();

    await service.leaveHouse('member-1');
    expect(copyHouseSharedDataToUser).toHaveBeenCalledWith('member-1', houseId);

    await service.removeMember('admin-1', 'member-2');
    expect(copyHouseSharedDataToUser).toHaveBeenCalledWith('member-2', houseId);
    expect(copyHouseSharedDataToUser).toHaveBeenCalledTimes(2);
  });

  it('imports only the current member personal shared data after explicit invocation', async () => {
    const repository = createMemoryHouseRepository([
      { id: 'admin-1', email: 'admin@example.com', displayName: 'Admin', emailVerifiedAt: new Date() },
    ]);
    const migrateUserSharedDataToHouse = vi.fn<SyncRepository['migrateUserSharedDataToHouse']>().mockResolvedValue(undefined);
    const syncRepository = { migrateUserSharedDataToHouse } as unknown as SyncRepository;
    const service = createHouseService({ repository, syncRepository });
    await service.createHouse('admin-1', 'Casa');

    await service.importPersonalData('admin-1');

    expect(migrateUserSharedDataToHouse).toHaveBeenCalledWith('admin-1', 'house-1');
  });

  it('requires an admin for direct additions (admin check still works)', async () => {
    const repository = createMemoryHouseRepository([
      { id: 'admin-1', email: 'admin@example.com', displayName: 'Admin', emailVerifiedAt: new Date() },
      { id: 'member-1', email: 'member@example.com', displayName: 'Member', emailVerifiedAt: new Date() },
    ]);
    const service = createHouseService({ repository });
    await service.createHouse('admin-1', 'Casa');
    // Setup via repository directly (after house exists)
    await repository.addExistingMember({ adminUserId: 'admin-1', email: 'member@example.com', now: new Date() });

    // Non-admin trying to add a non-existing user gets admin_required
    await expect(service.addMember('member-1', 'missing@example.com')).rejects.toBeInstanceOf(AuthServiceError);
    await expect(service.addMember('member-1', 'missing@example.com')).rejects.toMatchObject({ code: 'house_admin_required' });
    // Non-admin trying to add an existing user also gets admin_required (original assertion restored)
    await expect(service.addMember('member-1', 'admin@example.com')).rejects.toMatchObject({ code: 'house_admin_required' });
  });
});

describe('house invites (phase 2)', () => {
  const seedUsers = () => [
    { id: 'admin-1', email: 'admin@example.com', displayName: 'Admin', emailVerifiedAt: new Date('2026-01-01T00:00:00Z') },
    { id: 'member-1', email: 'member@example.com', displayName: 'Member', emailVerifiedAt: new Date('2026-01-01T00:00:00Z') },
    { id: 'other-1', email: 'other@example.com', displayName: 'Other', emailVerifiedAt: new Date('2026-01-01T00:00:00Z') },
  ];

  it('creates no membership and no migration before acceptance, then migrates only after explicit acceptance', async () => {
    const repository = createMemoryHouseRepository(seedUsers());
    const migrateUserSharedDataToHouse = vi.fn<SyncRepository['migrateUserSharedDataToHouse']>().mockResolvedValue(undefined);
    const syncRepository = { migrateUserSharedDataToHouse } as unknown as SyncRepository;
    const service = createHouseService({ repository, syncRepository });
    await service.createHouse('admin-1', 'Casa');
    expect(migrateUserSharedDataToHouse).toHaveBeenCalledTimes(1); // creator only

    const invite = await service.createInvite('admin-1', 'member@example.com');
    expect(invite).toMatchObject({ status: 'pending', email: 'member@example.com', houseId: 'house-1' });
    await expect(repository.getMembershipForUser('member-1')).resolves.toBeNull();
    expect(migrateUserSharedDataToHouse).toHaveBeenCalledTimes(1);
    await expect(service.listIncomingInvites('member-1')).resolves.toMatchObject([{ id: invite.id, houseName: 'Casa', status: 'pending' }]);
    await expect(service.listOutgoingInvites('admin-1')).resolves.toMatchObject([{ id: invite.id, email: 'member@example.com' }]);

    const accepted = await service.respondToInvite('member-1', invite.id, 'accept');
    expect(accepted.status).toBe('accepted');
    await expect(repository.getMembershipForUser('member-1')).resolves.toMatchObject({ houseId: 'house-1', role: 'member' });
    expect(migrateUserSharedDataToHouse).toHaveBeenCalledWith('member-1', 'house-1');
    await expect(service.listIncomingInvites('member-1')).resolves.toEqual([]);
    await expect(service.listOutgoingInvites('admin-1')).resolves.toEqual([]);
  });

  it('normalizes the invited email and reuses a pending invite idempotently', async () => {
    const repository = createMemoryHouseRepository(seedUsers());
    const service = createHouseService({ repository });
    await service.createHouse('admin-1', 'Casa');

    const first = await service.createInvite('admin-1', ' MEMBER@EXAMPLE.COM ');
    const second = await service.createInvite('admin-1', 'member@example.com');

    expect(first.email).toBe('member@example.com');
    expect(second.id).toBe(first.id);
    await expect(service.listOutgoingInvites('admin-1')).resolves.toHaveLength(1);
  });

  it('supports inviting an unregistered email, acceptable after registration and verification', async () => {
    const repository = createMemoryHouseRepository(seedUsers());
    const service = createHouseService({ repository });
    await service.createHouse('admin-1', 'Casa');

    const invite = await service.createInvite('admin-1', 'future@example.com');
    expect(invite.status).toBe('pending');
    await expect(repository.getMembershipForUser('member-1')).resolves.toBeNull();

    repository.seedUser({ id: 'future-1', email: 'Future@Example.com', displayName: 'Future', emailVerifiedAt: new Date() });
    await expect(service.listIncomingInvites('future-1')).resolves.toMatchObject([{ id: invite.id }]);
    await service.respondToInvite('future-1', invite.id, 'accept');
    await expect(repository.getMembershipForUser('future-1')).resolves.toMatchObject({ houseId: 'house-1' });
  });

  it('rejects acceptance by a different account and by an unverified email owner', async () => {
    const repository = createMemoryHouseRepository([
      ...seedUsers(),
      { id: 'unverified-1', email: 'unverified@example.com', displayName: 'Unverified', emailVerifiedAt: null },
    ]);
    const service = createHouseService({ repository });
    await service.createHouse('admin-1', 'Casa');
    const invite = await service.createInvite('admin-1', 'member@example.com');

    await expect(service.respondToInvite('other-1', invite.id, 'accept')).rejects.toMatchObject({ code: 'house_invite_not_found', status: 404 });
    await expect(repository.getMembershipForUser('member-1')).resolves.toBeNull();

    const unverifiedInvite = await service.createInvite('admin-1', 'unverified@example.com');
    await expect(service.respondToInvite('unverified-1', unverifiedInvite.id, 'accept')).rejects.toMatchObject({ code: 'house_email_not_verified', status: 409 });
    await expect(repository.getMembershipForUser('unverified-1')).resolves.toBeNull();
  });

  it('decline is terminal and creates no membership', async () => {
    const repository = createMemoryHouseRepository(seedUsers());
    const service = createHouseService({ repository });
    await service.createHouse('admin-1', 'Casa');
    const invite = await service.createInvite('admin-1', 'member@example.com');

    const declined = await service.respondToInvite('member-1', invite.id, 'decline');
    expect(declined.status).toBe('declined');
    await expect(repository.getMembershipForUser('member-1')).resolves.toBeNull();
    await expect(service.respondToInvite('member-1', invite.id, 'accept')).rejects.toMatchObject({ code: 'house_invite_not_pending', status: 409 });
  });

  it('revoke is admin-only, terminal, and idempotent', async () => {
    const repository = createMemoryHouseRepository(seedUsers());
    const service = createHouseService({ repository });
    await service.createHouse('admin-1', 'Casa');
    const invite = await service.createInvite('admin-1', 'member@example.com');

    await expect(service.revokeInvite('member-1', invite.id)).rejects.toMatchObject({ code: 'house_admin_required', status: 403 });
    await service.revokeInvite('admin-1', invite.id);
    await service.revokeInvite('admin-1', invite.id); // idempotent
    await expect(service.respondToInvite('member-1', invite.id, 'accept')).rejects.toMatchObject({ code: 'house_invite_not_pending' });
    await expect(repository.getMembershipForUser('member-1')).resolves.toBeNull();
  });

  it('expired invites cannot be accepted and can be re-issued', async () => {
    const repository = createMemoryHouseRepository(seedUsers());
    let now = new Date('2026-01-01T00:00:00Z');
    const service = createHouseService({ repository, clock: () => now });
    await service.createHouse('admin-1', 'Casa');
    const invite = await service.createInvite('admin-1', 'member@example.com');

    now = new Date('2026-01-09T00:00:00Z'); // 8 days later, past the 7-day expiry
    await expect(service.respondToInvite('member-1', invite.id, 'accept')).rejects.toMatchObject({ code: 'house_invite_expired', status: 409 });
    await expect(repository.getMembershipForUser('member-1')).resolves.toBeNull();
    await expect(service.listOutgoingInvites('admin-1')).resolves.toEqual([]);

    const reissued = await service.createInvite('admin-1', 'member@example.com');
    expect(reissued.id).not.toBe(invite.id);
    expect(reissued.status).toBe('pending');
    await service.respondToInvite('member-1', reissued.id, 'accept');
    await expect(repository.getMembershipForUser('member-1')).resolves.toMatchObject({ houseId: 'house-1' });
  });

  it('keeps admin and membership-conflict ordering on invite creation', async () => {
    const repository = createMemoryHouseRepository(seedUsers());
    const service = createHouseService({ repository });
    await service.createHouse('admin-1', 'Casa A');
    await service.createHouse('other-1', 'Casa B');
    await repository.addExistingMember({ adminUserId: 'admin-1', email: 'member@example.com', now: new Date() });

    await expect(service.createInvite('member-1', 'other@example.com')).rejects.toMatchObject({ code: 'house_admin_required', status: 403 });
    await expect(service.createInvite('admin-1', 'member@example.com')).rejects.toMatchObject({ code: 'house_user_already_member', status: 409 });
    await expect(service.createInvite('admin-1', 'other@example.com')).rejects.toMatchObject({ code: 'house_user_already_in_house', status: 409 });
    await expect(service.listOutgoingInvites('admin-1')).resolves.toEqual([]);
  });

  it('double acceptance is idempotent while member, but not after leaving', async () => {
    const repository = createMemoryHouseRepository(seedUsers());
    const service = createHouseService({ repository });
    await service.createHouse('admin-1', 'Casa');
    const invite = await service.createInvite('admin-1', 'member@example.com');

    await service.respondToInvite('member-1', invite.id, 'accept');
    await service.respondToInvite('member-1', invite.id, 'accept');
    await expect(service.getState('admin-1')).resolves.toMatchObject({ members: [{ userId: 'admin-1' }, { userId: 'member-1' }] });

    await service.leaveHouse('member-1');
    await expect(service.respondToInvite('member-1', invite.id, 'accept')).rejects.toMatchObject({ code: 'house_invite_not_pending' });
    await expect(repository.getMembershipForUser('member-1')).resolves.toBeNull();
  });

  it('serialises accept vs revoke on the same invite with exactly one winner', async () => {
    const repository = createMemoryHouseRepository(seedUsers());
    const service = createHouseService({ repository });
    await service.createHouse('admin-1', 'Casa');
    const invite = await service.createInvite('admin-1', 'member@example.com');

    const outcomes = await Promise.allSettled([
      service.respondToInvite('member-1', invite.id, 'accept'),
      service.revokeInvite('admin-1', invite.id),
    ]);
    const fulfilled = outcomes.filter((outcome) => outcome.status === 'fulfilled');
    expect(fulfilled).toHaveLength(1);
    const member = await repository.getMembershipForUser('member-1');
    // Consistent final state: member iff acceptance won, no pending invite otherwise.
    if (member !== null) {
      await expect(service.listOutgoingInvites('admin-1')).resolves.toEqual([]);
    } else {
      await expect(service.listIncomingInvites('member-1')).resolves.toEqual([]);
    }
  });

  it('rejects acceptance when the invitee joined another house in the meantime', async () => {
    const repository = createMemoryHouseRepository(seedUsers());
    const service = createHouseService({ repository });
    await service.createHouse('admin-1', 'Casa A');
    const invite = await service.createInvite('admin-1', 'member@example.com');

    await service.createHouse('member-1', 'Casa B');
    await expect(service.respondToInvite('member-1', invite.id, 'accept')).rejects.toMatchObject({ code: 'house_user_already_in_house', status: 409 });
  });
});
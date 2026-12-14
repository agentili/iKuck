import { describe, expect, it, vi } from 'vitest';
import type { HouseState } from '@ikuck/shared/contracts';
import type { ApiRequest, ApiRequestOptions } from '../api/apiClient';
import { createHouseStore } from './houseStore';

const state: HouseState = {
  house: { id: 'house-1', name: 'Casa', createdAt: '2026-09-24T00:00:00.000Z' },
  membership: { role: 'admin', joinedAt: '2026-09-24T00:00:00.000Z' },
  members: [],
};

describe('house store', () => {
  it('refreshes and delegates membership mutations while preserving api errors', async () => {
    const request = vi.fn(async <T>(...args: [string, ApiRequestOptions?]): Promise<T> => {
      void args;
      return state as T;
    });
    const store = createHouseStore({ request: request as unknown as ApiRequest });

    await store.getState().refresh();
    await store.getState().create('Casa', 'csrf');
    await store.getState().addMember('member@example.com', 'csrf');
    await store.getState().changeRole('member-1', 'member', 'csrf');
    await store.getState().removeMember('member-1', 'csrf');
    await store.getState().importPersonalData('csrf');
    expect(store.getState().state).toEqual(state);
    await store.getState().leave('csrf');

    expect(store.getState().state).toBeNull();
    expect(request).toHaveBeenCalledWith('/v1/house');
    expect(request).toHaveBeenCalledWith('/v1/house/members', expect.objectContaining({ csrfToken: 'csrf' }));
  });

  it('stores a failed refresh without replacing the last known state', async () => {
    const request = vi.fn(async <T>(): Promise<T> => { throw new Error('offline'); });
    const store = createHouseStore({ request: request as unknown as ApiRequest });

    await expect(store.getState().refresh()).rejects.toThrow('offline');
    expect(store.getState().error).toEqual(expect.objectContaining({ message: 'offline' }));
  });

  it('loads outgoing and incoming invites on refresh and delegates invite mutations', async () => {
    const outgoing = [{ id: 'invite-1', houseId: 'house-1', email: 'member@example.com', invitedByUserId: 'admin-1', status: 'pending', createdAt: '2026-09-24T00:00:00.000Z', expiresAt: '2026-10-01T00:00:00.000Z', respondedAt: null }];
    const incoming = [{ ...outgoing[0], id: 'invite-9', houseName: 'Altra casa' }];
    const request = vi.fn(async <T>(url: string, options?: ApiRequestOptions): Promise<T> => {
      void options;
      if (url === '/v1/house/invites') return { invites: outgoing } as T;
      if (url === '/v1/house/invites/incoming') return { invites: incoming } as T;
      if (url.startsWith('/v1/house/invites/')) return { invite: outgoing[0] } as T;
      return state as T;
    });
    const store = createHouseStore({ request: request as unknown as ApiRequest });

    await store.getState().refresh();
    expect(store.getState().outgoingInvites).toEqual(outgoing);
    expect(store.getState().incomingInvites).toEqual(incoming);

    await store.getState().createInvite('member@example.com', 'csrf');
    await store.getState().respondToInvite('invite-9', 'decline', 'csrf');
    await store.getState().revokeInvite('invite-1', 'csrf');

    expect(request).toHaveBeenCalledWith('/v1/house/invites', { method: 'POST', body: { email: 'member@example.com' }, csrfToken: 'csrf' });
    expect(request).toHaveBeenCalledWith('/v1/house/invites/invite-9/respond', { method: 'POST', body: { action: 'decline' }, csrfToken: 'csrf' });
    expect(request).toHaveBeenCalledWith('/v1/house/invites/invite-1', { method: 'DELETE', csrfToken: 'csrf' });
  });

  it('keeps house state when the ancillary invite fetch fails', async () => {
    const request = vi.fn(async <T>(url: string): Promise<T> => {
      if (url.startsWith('/v1/house/invites')) throw new Error('invites offline');
      return state as T;
    });
    const store = createHouseStore({ request: request as unknown as ApiRequest });

    await store.getState().refresh();
    expect(store.getState().state).toEqual(state);
    expect(store.getState().outgoingInvites).toEqual([]);
    expect(store.getState().incomingInvites).toEqual([]);
  });
});

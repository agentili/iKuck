import { fireEvent, render, screen } from '@testing-library/react';
import { act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { useAuthStore } from '../auth/authStore';
import { ApiClientError } from '../api/apiClient';
import HousePage from './HousePage';
import { useHouseStore } from '../house/houseStore';

const user = { id: 'admin-1', email: 'admin@example.com', emailVerifiedAt: '2026-09-24T00:00:00.000Z' };
const baseActions = {
  refresh: vi.fn().mockResolvedValue(null),
  create: vi.fn().mockResolvedValue(undefined),
  addMember: vi.fn().mockResolvedValue(undefined),
  createInvite: vi.fn().mockResolvedValue(undefined),
  respondToInvite: vi.fn().mockResolvedValue(undefined),
  revokeInvite: vi.fn().mockResolvedValue(undefined),
  importPersonalData: vi.fn().mockResolvedValue(undefined),
  changeRole: vi.fn().mockResolvedValue(undefined),
  removeMember: vi.fn().mockResolvedValue(undefined),
  leave: vi.fn().mockResolvedValue(undefined),
  clear: vi.fn(),
};

describe('HousePage', () => {
  beforeEach(() => {
    useAuthStore.setState({ user, csrfToken: 'csrf', expiresAt: null, connection: 'online', isLoading: false });
    useHouseStore.setState({ state: null, outgoingInvites: [], incomingInvites: [], isLoading: false, error: null, ...baseActions });
  });

  it('offers house creation when the account has no house', () => {
    render(<MemoryRouter><HousePage /></MemoryRouter>);

    expect(screen.getByRole('heading', { name: 'La mia casa', level: 1 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Crea casa' })).toBeInTheDocument();
  });

  it('explains that guest data stays on this device until explicitly imported', () => {
    useAuthStore.setState({ user: null, csrfToken: null, expiresAt: null });
    render(<MemoryRouter><HousePage /></MemoryRouter>);

    expect(screen.getByRole('heading', { name: 'La mia casa', level: 1 })).toBeInTheDocument();
    expect(screen.getByText(/i dati ospite restano su questo dispositivo/i)).toBeInTheDocument();
    expect(screen.getByText(/non vengono importati automaticamente/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Accedi o crea un account' })).toHaveAttribute('href', '/profile');
  });

  it('describes account data and device-only guest data separately before house creation', () => {
    render(<MemoryRouter><HousePage /></MemoryRouter>);

    expect(screen.getByText(/la Casa condividerà dispensa, spesa, attività, ricette salvate, preferenze alimentari e di ricetta, Piano e Diario/i)).toBeInTheDocument();
    expect(screen.getByText(/i dati funzionali già salvati nel tuo account verranno trasferiti alla Casa/i)).toBeInTheDocument();
    expect(screen.getByText(/i dati ospite presenti solo su questo dispositivo non vengono importati automaticamente/i)).toBeInTheDocument();
    expect(screen.getByText(/identità, il consenso AI e le anteprime non salvate restano personali/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Crea casa' })).toHaveClass('ik-button-primary');
  });

  it('explains house-shared data and keeps AI consent personal for members', () => {
    useHouseStore.setState({
      state: {
        house: { id: 'house-1', name: 'Casa', createdAt: '2026-09-24T00:00:00.000Z' },
        membership: { role: 'member', joinedAt: '2026-09-24T00:00:00.000Z' },
        members: [{ userId: user.id, email: user.email, displayName: null, role: 'member', joinedAt: '2026-09-24T00:00:00.000Z' }],
      },
    });
    render(<MemoryRouter><HousePage /></MemoryRouter>);

    expect(screen.getByText(/Dispensa, spesa, attività, ricette salvate, preferenze alimentari e di ricetta, Piano e Diario appartengono alla Casa/i)).toBeInTheDocument();
    expect(screen.getByText(/tutti i membri, che possono creare, modificare ed eliminare questi contenuti/i)).toBeInTheDocument();
    expect(screen.getByText(/l’identità e il consenso AI restano personali; le anteprime non salvate non vengono condivise/i)).toBeInTheDocument();
    expect(screen.getByText('Il tuo ruolo: Membro')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Riprova importazione dati funzionali' })).toBeInTheDocument();
  });

  it('explains member-lookup throttling without displaying the submitted email', () => {
    useHouseStore.setState({ error: new ApiClientError(429, 'rate_limited', 'Too many requests') });
    render(<MemoryRouter><HousePage /></MemoryRouter>);
    expect(screen.getByRole('alert')).toHaveTextContent('Troppe richieste. Riprova più tardi.');
    expect(screen.getByRole('alert')).not.toHaveTextContent(user.email);
  });

  it('shows admin controls with an active invitation form and pending invites', async () => {
    useHouseStore.setState({
      state: {
        house: { id: 'house-1', name: 'Casa', createdAt: '2026-09-24T00:00:00.000Z' },
        membership: { role: 'admin', joinedAt: '2026-09-24T00:00:00.000Z' },
        members: [{ userId: 'admin-1', email: user.email, displayName: null, role: 'admin', joinedAt: '2026-09-24T00:00:00.000Z' }],
      },
      outgoingInvites: [{
        id: 'invite-1', houseId: 'house-1', email: 'pending@example.com', invitedByUserId: 'admin-1',
        status: 'pending', createdAt: '2026-09-24T00:00:00.000Z', expiresAt: '2026-10-01T00:00:00.000Z', respondedAt: null,
      }],
    });
    render(<MemoryRouter><HousePage /></MemoryRouter>);

    expect(screen.getByRole('heading', { name: 'Casa' })).toBeInTheDocument();
    expect(screen.getByText('Il tuo ruolo: Amministratore')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Invita persona' })).toBeInTheDocument();
    expect(screen.getByText(/nessuna membership viene creata prima dell’accettazione/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Invia invito' })).toBeEnabled();
    expect(screen.getByLabelText('Email della persona')).toBeEnabled();
    expect(screen.getByText('pending@example.com')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revoca' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Email della persona'), { target: { value: ' MEMBER@EXAMPLE.COM ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Invia invito' }));

    expect(baseActions.addMember).not.toHaveBeenCalled();
    expect(baseActions.createInvite).toHaveBeenCalledWith('MEMBER@EXAMPLE.COM', 'csrf');
  });

  it('shows incoming invitations with acceptance explanation even without a house', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    useHouseStore.setState({
      incomingInvites: [{
        id: 'invite-9', houseId: 'house-9', houseName: 'Casa Mare', email: user.email, invitedByUserId: 'admin-9',
        status: 'pending', createdAt: '2026-09-24T00:00:00.000Z', expiresAt: '2026-10-01T00:00:00.000Z', respondedAt: null,
      }],
    });
    render(<MemoryRouter><HousePage /></MemoryRouter>);

    expect(screen.getByRole('heading', { name: 'Inviti ricevuti' })).toBeInTheDocument();
    expect(screen.getByText(/Invito alla casa “Casa Mare”/)).toBeInTheDocument();
    expect(screen.getByText(/verranno trasferiti alla casa e condivisi con gli altri membri/i)).toBeInTheDocument();
    expect(screen.getByText(/consenso AI restano personali/i)).toBeInTheDocument();
    const irreversibilityWarning = screen.getByText(/non è prevista una copia di ritorno/i);
    expect(irreversibilityWarning).toBeInTheDocument();
    expect(screen.getByText(/visibili e modificabili dai membri/i)).toBeInTheDocument();
    expect(screen.getByText(/i dati contribuiti restano nella Casa/i)).toBeInTheDocument();
    expect(screen.getByText(/di fatto irreversibile per i dati/i)).toBeInTheDocument();
    const acceptButton = screen.getByRole('button', { name: 'Accetta invito' });
    expect(irreversibilityWarning.compareDocumentPosition(acceptButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(acceptButton);
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining('irreversibile'));
    expect(baseActions.respondToInvite).toHaveBeenCalledWith('invite-9', 'accept', 'csrf');

    fireEvent.click(screen.getByRole('button', { name: 'Rifiuta' }));
    expect(baseActions.respondToInvite).toHaveBeenCalledWith('invite-9', 'decline', 'csrf');
  });

  it('forces the dark C theme while mounted and restores the previous theme', () => {
    document.documentElement.dataset.theme = 'light';
    const { unmount } = render(<MemoryRouter><HousePage /></MemoryRouter>);
    expect(document.documentElement.dataset.theme).toBe('dark');
    act(() => { unmount(); });
    expect(document.documentElement.dataset.theme).toBe('light');
    delete document.documentElement.dataset.theme;
  });

  it('states no data moves before acceptance, ahead of accept/decline, with 44px targets', () => {
    useHouseStore.setState({
      incomingInvites: [{
        id: 'invite-9', houseId: 'house-9', houseName: 'Casa Mare', email: user.email, invitedByUserId: 'admin-9',
        status: 'pending', createdAt: '2026-09-24T00:00:00.000Z', expiresAt: '2026-10-01T00:00:00.000Z', respondedAt: null,
      }],
    });
    render(<MemoryRouter><HousePage /></MemoryRouter>);

    const note = screen.getByText('Nessun dato si muove finché non accetti.');
    const acceptButton = screen.getByRole('button', { name: 'Accetta invito' });
    const declineButton = screen.getByRole('button', { name: 'Rifiuta' });
    expect(note.compareDocumentPosition(acceptButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText(/Invito valido 7 giorni\. Scade il/)).toBeInTheDocument();
    expect(acceptButton).toHaveClass('min-h-11');
    expect(declineButton).toHaveClass('min-h-11');
  });
});

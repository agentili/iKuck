import { MemoryRouter } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatView } from './ChatView';

const { authState } = vi.hoisted(() => ({
  authState: {
    user: null as null | { id: string; email: string; emailVerifiedAt: string },
    csrfToken: null as string | null,
    connection: 'online' as 'online' | 'offline' | 'unknown',
  },
}));

vi.mock('./DailyRecipeCard', () => ({ DailyRecipeCard: () => <div>Proposta locale</div> }));
vi.mock('../../auth/authStore', () => ({
  useAuthStore: vi.fn((selector) => selector(authState)),
}));

const renderChef = () => render(<MemoryRouter><ChatView /></MemoryRouter>);

describe('Chef landing page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authState.user = { id: 'user-1', email: 'test@example.com', emailVerifiedAt: '2026-10-01T08:00:00.000Z' };
    authState.csrfToken = 'test-csrf-token';
    authState.connection = 'online';
  });

  it('shows the daily proposal without duplicate cooking navigation or chat UI', () => {
    renderChef();

    expect(screen.getByRole('heading', { level: 1, name: 'Oggi lo chef propone' })).toBeVisible();
    expect(screen.queryByText(/una ricetta adatta alla tua dispensa/)).not.toBeInTheDocument();
    expect(screen.getByText('Proposta locale')).toBeVisible();
    expect(screen.queryByRole('group', { name: 'Prosegui in cucina' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Messaggio per Chef' })).not.toBeInTheDocument();
    expect(screen.queryByRole('log')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Invia messaggio' })).not.toBeInTheDocument();
  });

  it('keeps the daily proposal available to a guest while offline', () => {
    authState.user = null;
    authState.csrfToken = null;
    authState.connection = 'offline';
    renderChef();

    expect(screen.getByRole('heading', { level: 1, name: 'Oggi lo chef propone' })).toBeVisible();
    expect(screen.getByText('Proposta locale')).toBeVisible();
    expect(screen.queryByRole('group', { name: 'Prosegui in cucina' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'accedi con un account verificato' })).toHaveAttribute('href', '/profile');
    expect(screen.queryByRole('button', { name: 'Genera dalla dispensa' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Messaggio per Chef' })).not.toBeInTheDocument();
  });
});

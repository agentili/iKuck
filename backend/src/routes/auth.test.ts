import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import type { AuthService } from '../auth/service.js';
import { hashOpaqueToken } from '../auth/tokens.js';
import { AuthRateLimitError } from '../auth/rateLimit.js';

const probes = {
  database: { ping: async () => undefined },
  cache: { ping: async () => undefined },
};

const service = {
  login: vi.fn().mockResolvedValue({
    user: { id: 'user-1', email: 'user@example.com', emailVerifiedAt: '2026-09-12T12:00:00.000Z' },
    sessionToken: 'session-token',
    csrfToken: 'csrf-token',
    expiresAt: new Date('2026-10-12T12:00:00.000Z'),
  }),
} as unknown as AuthService;

const googleService = {
  ...service,
  loginWithGoogle: vi.fn().mockResolvedValue({
    user: { id: 'user-2', email: 'google@example.com', emailVerifiedAt: '2026-09-13T12:00:00.000Z' },
    sessionToken: 'google-session-token',
    csrfToken: 'google-csrf-token',
    expiresAt: new Date('2026-10-13T12:00:00.000Z'),
  }),
} as unknown as AuthService;

describe('authentication routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sets an HttpOnly session cookie after a verified login', async () => {
    const app = createApp({
      ...probes,
      auth: { service, appOrigin: 'http://127.0.0.1:5173', secureCookies: false },
    });
    const response = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'user@example.com', password: 'password' },
      headers: { origin: 'http://127.0.0.1:5173' },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['set-cookie']).toContain('HttpOnly');
    expect(response.headers['set-cookie']).toContain('SameSite=Lax');
    expect(response.headers['set-cookie']).not.toContain('Secure');
    expect(response.headers['set-cookie']).not.toContain('Max-Age=');
    expect(response.json()).toMatchObject({ authenticated: true, csrfToken: 'csrf-token' });
  });

  it('applies the auth rate limiter before calling the login service', async () => {
    const enforce = vi.fn().mockResolvedValue(undefined);
    const app = createApp({
      ...probes,
      auth: {
        service,
        appOrigin: 'http://127.0.0.1:5173',
        secureCookies: false,
        rateLimiter: { enforce },
      },
    });
    const response = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'user@example.com', password: 'password' },
      headers: { origin: 'http://127.0.0.1:5173' },
    });

    expect(response.statusCode).toBe(200);
    expect(enforce).toHaveBeenCalledWith('login', { ip: expect.any(String), email: 'user@example.com' });
    expect(service.login).toHaveBeenCalledWith({ email: 'user@example.com', password: 'password' });
  });

  it('returns Retry-After when auth abuse limits are exceeded', async () => {
    const app = createApp({
      ...probes,
      auth: {
        service,
        appOrigin: 'http://127.0.0.1:5173',
        secureCookies: false,
        rateLimiter: {
          enforce: vi.fn().mockRejectedValue(new AuthRateLimitError(
            'rate_limited',
            429,
            'Too many authentication attempts. Please try again later.',
            900,
          )),
        },
      },
    });
    const response = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'user@example.com', password: 'password' },
      headers: { origin: 'http://127.0.0.1:5173' },
    });

    expect(response.statusCode).toBe(429);
    expect(response.headers['retry-after']).toBe('900');
    expect(response.json()).toEqual({
      code: 'rate_limited',
      message: 'Too many authentication attempts. Please try again later.',
    });
    expect(service.login).not.toHaveBeenCalled();
  });

  it('rejects a state-changing request from an unexpected origin', async () => {
    const app = createApp({
      ...probes,
      auth: { service, appOrigin: 'http://127.0.0.1:5173', secureCookies: false },
    });
    const response = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'user@example.com', password: 'password' },
      headers: { origin: 'https://evil.example' },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ code: 'csrf_failed', message: 'Request origin is not allowed' });
    expect(service.login).not.toHaveBeenCalled();
  });

  it('creates the application session after verifying a Google credential', async () => {
    const app = createApp({
      ...probes,
      auth: {
        service: googleService,
        google: { verifyCredential: vi.fn().mockResolvedValue({ subject: 'google-sub-1', email: 'google@example.com', emailVerified: true }) },
        appOrigin: 'http://127.0.0.1:5173',
        secureCookies: false,
      },
    });
    const response = await app.inject({
      method: 'POST',
      url: '/v1/auth/google',
      payload: { credential: 'google-id-token' },
      headers: { origin: 'http://127.0.0.1:5173' },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['set-cookie']).toContain('HttpOnly');
    expect(response.json()).toMatchObject({ authenticated: true, csrfToken: 'google-csrf-token' });
    expect(googleService.loginWithGoogle).toHaveBeenCalledWith({
      subject: 'google-sub-1',
      email: 'google@example.com',
      emailVerified: true,
    });
  });

  it('keeps email verification GET requests non-mutating and confirms only on POST', async () => {
    const verifyEmail = vi.fn().mockResolvedValue({
      id: 'user-3',
      email: 'verified@example.com',
      emailVerifiedAt: '2026-09-14T12:00:00.000Z',
    });
    const verificationService = { verifyEmail } as unknown as AuthService;
    const app = createApp({
      ...probes,
      auth: { service: verificationService, appOrigin: 'http://127.0.0.1:5173', secureCookies: false },
    });
    const token = 'verification-token-12345678901234567890';

    const landing = await app.inject({
      method: 'GET',
      url: `/v1/auth/verify-email?token=${token}`,
    });
    const confirmation = await app.inject({
      method: 'POST',
      url: '/v1/auth/verify-email',
      payload: { token },
      headers: { origin: 'http://127.0.0.1:5173' },
    });

    expect(landing.statusCode).toBe(200);
    expect(landing.json()).toEqual({ status: 'confirmation_required' });
    expect(confirmation.statusCode).toBe(200);
    expect(confirmation.json()).toMatchObject({ verified: true, user: { id: 'user-3' } });
    expect(verifyEmail).toHaveBeenCalledTimes(1);
  });

  it('allows a csrf-protected mutation after two restores of the same cookie', async () => {
    const restoredSession = {
      user: { id: 'user-1', email: 'user@example.com', emailVerifiedAt: '2026-09-12T12:00:00.000Z' },
      csrfToken: 'stable-csrf-token',
      expiresAt: new Date('2026-10-12T12:00:00.000Z'),
    };
    const restoredService = {
      restoreSession: vi.fn().mockResolvedValue(restoredSession),
      authenticate: vi.fn().mockResolvedValue({
        id: 'session-1',
        userId: 'user-1',
        email: 'user@example.com',
        csrfTokenHash: hashOpaqueToken('stable-csrf-token'),
        expiresAt: restoredSession.expiresAt,
      }),
      logout: vi.fn().mockResolvedValue(undefined),
    } as unknown as AuthService;
    const app = createApp({
      ...probes,
      auth: { service: restoredService, appOrigin: 'http://127.0.0.1:5173', secureCookies: false },
    });

    const firstRestore = await app.inject({
      method: 'GET',
      url: '/v1/auth/session',
      headers: { cookie: 'ikuck_session=session-token' },
    });
    const secondRestore = await app.inject({
      method: 'GET',
      url: '/v1/auth/session',
      headers: { cookie: 'ikuck_session=session-token' },
    });
    const mutation = await app.inject({
      method: 'POST',
      url: '/v1/auth/logout',
      headers: {
        origin: 'http://127.0.0.1:5173',
        cookie: 'ikuck_session=session-token',
        'x-csrf-token': firstRestore.json().csrfToken,
      },
    });

    expect(firstRestore.json().csrfToken).toBe(secondRestore.json().csrfToken);
    expect(mutation.statusCode).toBe(204);
    expect(restoredService.logout).toHaveBeenCalledWith('session-token');
  });

  it('rejects logout with a wrong csrf token without revoking the session', async () => {
    const logout = vi.fn().mockResolvedValue(undefined);
    const authenticatedService = {
      authenticate: vi.fn().mockResolvedValue({
        id: 'session-1',
        userId: 'user-1',
        email: 'user@example.com',
        csrfTokenHash: hashOpaqueToken('stable-csrf-token'),
        expiresAt: new Date('2026-10-12T12:00:00.000Z'),
      }),
      logout,
    } as unknown as AuthService;
    const app = createApp({
      ...probes,
      auth: { service: authenticatedService, appOrigin: 'http://127.0.0.1:5173', secureCookies: false },
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/auth/logout',
      headers: {
        origin: 'http://127.0.0.1:5173',
        cookie: 'ikuck_session=session-token',
        'x-csrf-token': 'wrong-csrf-token',
      },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ code: 'csrf_failed', message: 'CSRF token is invalid' });
    expect(logout).not.toHaveBeenCalled();
  });

  it('returns 401 instead of 500 for a malformed session cookie on a protected route', async () => {
    const logout = vi.fn();
    const malformedService = { authenticate: vi.fn(), logout } as unknown as AuthService;
    const app = createApp({
      ...probes,
      auth: { service: malformedService, appOrigin: 'http://127.0.0.1:5173', secureCookies: false },
    });
    const response = await app.inject({
      method: 'POST',
      url: '/v1/auth/logout',
      headers: { origin: 'http://127.0.0.1:5173', cookie: 'ikuck_session=%E0%A4%A', 'x-csrf-token': 'csrf-token' },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ code: 'session_required', message: 'Authentication is required' });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(malformedService.authenticate).not.toHaveBeenCalled();
    expect(logout).not.toHaveBeenCalled();
    await app.close();
  });

  it('treats a malformed session cookie as unauthenticated and clears it on session restore', async () => {
    const restoreSession = vi.fn();
    const malformedService = { restoreSession } as unknown as AuthService;
    const app = createApp({
      ...probes,
      auth: { service: malformedService, appOrigin: 'http://127.0.0.1:5173', secureCookies: false },
    });
    const response = await app.inject({
      method: 'GET',
      url: '/v1/auth/session',
      headers: { cookie: 'ikuck_session=%zz' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ authenticated: false });
    expect(response.headers['set-cookie']).toContain('ikuck_session=;');
    expect(response.headers['set-cookie']).toContain('Max-Age=0');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(restoreSession).not.toHaveBeenCalled();
    await app.close();
  });

  it('marks authenticated and error /v1 responses no-store but leaves healthz alone', async () => {
    const app = createApp({
      ...probes,
      auth: { service, appOrigin: 'http://127.0.0.1:5173', secureCookies: false },
    });
    const login = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'user@example.com', password: 'password' },
      headers: { origin: 'http://127.0.0.1:5173' },
    });
    expect(login.statusCode).toBe(200);
    expect(login.headers['cache-control']).toBe('no-store');
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
    expect(health.headers['cache-control']).toBeUndefined();
    await app.close();
  });
});

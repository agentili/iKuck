import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { createRedisAuthRateLimiter } from './auth/rateLimit.js';
import type { AuthService } from './auth/service.js';
import { loadConfig } from './config.js';

// Issue #95: `request.ip` feeds the auth rate limiter. Behind the trusted
// Caddy proxy, distinct `X-Forwarded-For` clients must get independent
// per-IP counters; from any untrusted source a spoofed XFF must be ignored
// and the real connection IP must be counted instead.
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const loginIpKey = (ip: string) => `ikuck:auth-rate-limit:login:ip:${sha256(ip)}`;

const loginService = {
  login: vi.fn().mockResolvedValue({
    user: { id: 'user-1', email: 'user@example.com', emailVerifiedAt: '2026-09-12T12:00:00.000Z' },
    sessionToken: 'session-token',
    csrfToken: 'csrf-token',
    expiresAt: new Date('2026-10-12T12:00:00.000Z'),
  }),
} as unknown as AuthService;

const apps: Array<ReturnType<typeof createApp>> = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const createHarness = (environment: NodeJS.ProcessEnv) => {
  const counts = new Map<string, number>();
  const keys: string[] = [];
  const rateLimiter = createRedisAuthRateLimiter({
    incrementWithExpiry: async (key: string) => {
      keys.push(key);
      const next = (counts.get(key) ?? 0) + 1;
      counts.set(key, next);
      return next;
    },
  });
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://ikuck:test-password@127.0.0.1:5432/ikuck',
    REDIS_URL: 'redis://127.0.0.1:6379',
    APP_ORIGIN: 'http://127.0.0.1:5173',
    ...environment,
  });
  const app = createApp(
    {
      database: { ping: async () => undefined },
      cache: { ping: async () => undefined },
      auth: { service: loginService, appOrigin: 'http://127.0.0.1:5173', secureCookies: false, rateLimiter },
    },
    { trustProxy: config.trustProxy },
  );
  apps.push(app);
  return { app, counts, keys };
};

const login = (app: ReturnType<typeof createApp>, email: string, forwardedFor: string, remoteAddress: string) =>
  app.inject({
    method: 'POST',
    url: '/v1/auth/login',
    payload: { email, password: 'password' },
    headers: { origin: 'http://127.0.0.1:5173', 'x-forwarded-for': forwardedFor },
    remoteAddress,
  });

describe('trusted proxy handling for auth rate limits (#95)', () => {
  it('gives two distinct forwarded client IPs independent per-IP counters when the proxy is trusted', async () => {
    const { app, counts } = createHarness({ TRUST_PROXY: '127.0.0.1' });

    const first = await login(app, 'first@example.com', '203.0.113.10', '127.0.0.1');
    const second = await login(app, 'second@example.com', '203.0.113.11', '127.0.0.1');

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(counts.get(loginIpKey('203.0.113.10'))).toBe(1);
    expect(counts.get(loginIpKey('203.0.113.11'))).toBe(1);
    // The connection IP itself must not become a shared counter.
    expect(counts.has(loginIpKey('127.0.0.1'))).toBe(false);
  });

  it('ignores a spoofed X-Forwarded-For when no proxy is trusted and counts the connection IP', async () => {
    const { app, counts } = createHarness({});

    const first = await login(app, 'first@example.com', '198.51.100.7', '127.0.0.1');
    const second = await login(app, 'second@example.com', '198.51.100.8', '127.0.0.1');

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(counts.get(loginIpKey('127.0.0.1'))).toBe(2);
    expect(counts.has(loginIpKey('198.51.100.7'))).toBe(false);
    expect(counts.has(loginIpKey('198.51.100.8'))).toBe(false);
  });

  it('ignores X-Forwarded-For from a source that is not the configured trusted proxy', async () => {
    const { app, counts } = createHarness({ TRUST_PROXY: '10.0.0.10' });

    const response = await login(app, 'first@example.com', '198.51.100.7', '127.0.0.1');

    expect(response.statusCode).toBe(200);
    expect(counts.get(loginIpKey('127.0.0.1'))).toBe(1);
    expect(counts.has(loginIpKey('198.51.100.7'))).toBe(false);
    expect(counts.has(loginIpKey('10.0.0.10'))).toBe(false);
  });
});

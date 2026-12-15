import { createHash } from 'node:crypto';
import type { CacheAdapter } from '../cache/client.js';
import { AuthServiceError } from './service.js';

export const AUTH_RATE_LIMITS = {
  login: { windowSeconds: 15 * 60, ipLimit: 30, emailLimit: 10 },
  register: { windowSeconds: 60 * 60, ipLimit: 10, emailLimit: 3 },
  resendVerification: { windowSeconds: 60 * 60, ipLimit: 10, emailLimit: 5 },
  requestPasswordReset: { windowSeconds: 60 * 60, ipLimit: 10, emailLimit: 5 },
  houseAddMember: { windowSeconds: 60 * 60, ipLimit: 20, emailLimit: 5, actorLimit: 10 },
  houseInvite: { windowSeconds: 60 * 60, ipLimit: 20, emailLimit: 5, actorLimit: 10 },
  houseInviteRespond: { windowSeconds: 60 * 60, ipLimit: 30, emailLimit: 10, actorLimit: 20 },
  bringConnect: { windowSeconds: 15 * 60, ipLimit: 30, emailLimit: 10, actorLimit: 10 },
  bringRead: { windowSeconds: 60, ipLimit: 300, emailLimit: 120, actorLimit: 120 },
  bringWrite: { windowSeconds: 60, ipLimit: 120, emailLimit: 60, actorLimit: 60 },
  pushWrite: { windowSeconds: 60, ipLimit: 120, emailLimit: 30, actorLimit: 30 },
  pushTest: { windowSeconds: 3600, ipLimit: 30, emailLimit: 5, actorLimit: 5 },
  mealPlanCommand: { windowSeconds: 60, ipLimit: 120, emailLimit: 120, actorLimit: 60 },
} as const;

export type AuthRateLimitAction = keyof typeof AUTH_RATE_LIMITS;

export interface AuthRateLimiter {
  enforce: (action: AuthRateLimitAction, input: { ip: string; email: string; actorId?: string }) => Promise<void>;
}

export class AuthRateLimitError extends AuthServiceError {
  constructor(
    code: 'rate_limited' | 'rate_limit_unavailable',
    status: 429 | 503,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(code, status, message);
    this.name = 'AuthRateLimitError';
  }
}

interface RedisAuthRateLimiterOptions {
  incrementWithExpiry: CacheAdapter['incrementWithExpiry'];
}

const hashKeyPart = (value: string): string => createHash('sha256').update(value).digest('hex');
const normalizeEmailForKey = (email: string): string => email.trim().toLowerCase();

export const createRedisAuthRateLimiter = ({ incrementWithExpiry }: RedisAuthRateLimiterOptions): AuthRateLimiter => ({
  enforce: async (action, input) => {
    const limits = AUTH_RATE_LIMITS[action];
    const needsActor = 'actorLimit' in limits;
    if (needsActor && !input.actorId?.trim()) {
      throw new AuthRateLimitError('rate_limit_unavailable', 503, 'Request limiting is temporarily unavailable');
    }
    const dimensions = [
      { name: 'ip', value: input.ip.trim(), limit: limits.ipLimit },
      { name: 'email', value: normalizeEmailForKey(input.email), limit: limits.emailLimit },
      ...('actorLimit' in limits ? [{ name: 'actor', value: input.actorId!.trim(), limit: limits.actorLimit }] : []),
    ];

    try {
      for (const dimension of dimensions) {
        const key = `ikuck:auth-rate-limit:${action}:${dimension.name}:${hashKeyPart(dimension.value)}`;
        const count = await incrementWithExpiry(key, limits.windowSeconds);
        if (count > dimension.limit) {
          throw new AuthRateLimitError(
            'rate_limited',
            429,
            'Too many authentication attempts. Please try again later.',
            limits.windowSeconds,
          );
        }
      }
    } catch (error) {
      if (error instanceof AuthRateLimitError) throw error;
      throw new AuthRateLimitError('rate_limit_unavailable', 503, 'Authentication is temporarily unavailable');
    }
  },
});

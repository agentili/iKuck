import { isIP } from 'node:net';
import { z } from 'zod';
import { BRING_LIST_ID_MAX_LENGTH } from '@ikuck/shared/bring';
import {
  AI_GENERATION_DAILY_LIMIT_MAX,
  AI_GENERATION_DAILY_LIMIT_MIN,
  DEFAULT_AI_GENERATION_DAILY_LIMIT,
} from './ai/rateLimit.js';

export interface ProviderConfig {
  recipeProvider?: 'openai' | 'gemini';
  smtpHost?: string;
  smtpPort?: number;
  smtpUser?: string;
  smtpPass?: string;
  emailFrom?: string;
  smtpTimeoutMs?: number;

  openAiApiKey?: string;
  openAiModel?: string;
  geminiApiKey?: string;
  geminiModel?: string;
  openAiTimeoutMs?: number;
}

export interface AppConfig {
  host: string;
  port: number;
  databaseUrl: string;
  redisUrl: string;
  appOrigin: string;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  syncMaxClientClockSkewMs: number;
  providers: ProviderConfig;
  googleClientId?: string;
  trustProxy?: string | string[];
  nodeEnvironment: 'development' | 'test' | 'production';
  s2sDinnerContextEnabled: boolean;
  pushEnabled: boolean;
  pushVapidPublicKey?: string;
  pushVapidPrivateKey?: string;
  pushVapidSubject?: string;
  bringEnabled: boolean;
  bringTokenEncryptionKey?: string;
  bringAllowedListIds: readonly string[];
  bringCandidateTtlDays: number;
  aiGenerationDailyLimit: number;
  aiGenerationsDisabled: boolean;
}

const developmentDefaults = {
  DATABASE_URL: 'postgres://ikuck:ikuck@127.0.0.1:5432/ikuck',
  REDIS_URL: 'redis://127.0.0.1:6379',
  APP_ORIGIN: 'http://localhost:5173',
  HOST: '127.0.0.1',
  PORT: '3000',
  LOG_LEVEL: 'debug',
} as const;

const requiredEnvironmentValue = (name: string) => z
  .string({ error: `${name} is required` })
  .min(1, `${name} is required`);

const optionalEnvironmentString = () => z.preprocess(
  (value) => value === '' ? undefined : value,
  z.string().min(1).optional(),
);

// Accepts both `sender@example.com` and `Display Name <sender@example.com>`.
const SENDER_PATTERN = /^[^<>]*<[^<>]+@[^<>]+\.[^<>]+>$|^[^<>\s@]+@[^<>\s@]+\.[^<>\s]+$/;

const optionalEnvironmentSender = () => z.preprocess(
  (value) => value === '' ? undefined : value,
  z.string().min(1).regex(SENDER_PATTERN, 'EMAIL_FROM must be an email address').optional(),
);

export const BRING_ALLOWED_LIST_IDS_MAX_ENTRIES = 50;

// `undefined` and an empty value mean "every list of the connected account is allowed".
// `null` means the configured value is invalid and must fail configuration loading.
export const parseBringAllowedListIds = (value: string | undefined): string[] | null => {
  if (value === undefined) return [];
  const entries = [...new Set(value.split(',').map((entry) => entry.trim()).filter((entry) => entry.length > 0))];
  if (entries.length > BRING_ALLOWED_LIST_IDS_MAX_ENTRIES) return null;
  return entries.some((entry) => entry.length > BRING_LIST_ID_MAX_LENGTH) ? null : entries;
};

// `TRUST_PROXY` (issue #95) names the only reverse proxies whose
// `X-Forwarded-For` may be believed. Every entry must be an explicit IP
// address or CIDR range; wildcards, booleans, hostnames and open ranges
// (`/0`) would silently turn Fastify's `trustProxy` into "trust everyone",
// letting any client spoof its IP and evade the per-IP rate limits.
// Returns the parsed entries, or `null` when any entry is invalid.
export const parseTrustProxyEntries = (value: string | undefined): string[] | null => {
  if (value === undefined) return [];
  const entries = value.split(',').map((entry) => entry.trim()).filter((entry) => entry.length > 0);
  for (const entry of entries) {
    const lowered = entry.toLowerCase();
    if (['*', 'true', 'false', 'all', 'any', '0.0.0.0', '::'].includes(lowered)) return null;
    const slash = entry.indexOf('/');
    if (slash === -1) {
      if (isIP(entry) === 0) return null;
      continue;
    }
    if (entry.indexOf('/', slash + 1) !== -1) return null;
    const address = entry.slice(0, slash);
    const prefixText = entry.slice(slash + 1);
    const family = isIP(address);
    if (family === 0 || !/^\d+$/.test(prefixText)) return null;
    const prefix = Number(prefixText);
    const maxPrefix = family === 4 ? 32 : 128;
    // A `/0` range trusts every source: never a valid trusted proxy.
    if (prefix < 1 || prefix > maxPrefix) return null;
  }
  return entries;
};

const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  RECIPE_PROVIDER: z.enum(['openai', 'gemini']).default('openai'),
  DATABASE_URL: requiredEnvironmentValue('DATABASE_URL'),
  REDIS_URL: requiredEnvironmentValue('REDIS_URL'),
  APP_ORIGIN: z.string().url('APP_ORIGIN must be a valid URL'),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  SYNC_MAX_CLIENT_CLOCK_SKEW_SECONDS: z.coerce.number().int().min(0).max(86400).default(300),

  OPENAI_TIMEOUT_MS: z.coerce.number().int().min(100).max(120000).default(30000),
  TRUST_PROXY: z.preprocess(
    (value) => value === '' ? undefined : value,
    z.string().min(1).optional(),
  ),
  SMTP_HOST: optionalEnvironmentString(),
  SMTP_PORT: z.preprocess(
    (value) => value === '' ? undefined : value,
    z.coerce.number().int().min(1).max(65535).default(587),
  ),
  SMTP_USER: optionalEnvironmentString(),
  SMTP_PASS: optionalEnvironmentString(),
  EMAIL_FROM: optionalEnvironmentSender(),
  SMTP_TIMEOUT_MS: z.preprocess(
    (value) => value === '' ? undefined : value,
    z.coerce.number().int().min(100).max(120000).default(10000),
  ),

  OPENAI_API_KEY: optionalEnvironmentString(),
  OPENAI_MODEL: z.string().min(1).default('gpt-5.5'),
  GEMINI_API_KEY: optionalEnvironmentString(),
  GEMINI_MODEL: z.string().min(1).default('gemini-3.5-flash-lite'),
  GOOGLE_CLIENT_ID: optionalEnvironmentString(),
  S2S_DINNER_CONTEXT_ENABLED: z.enum(['true', 'false']).default('false'),
  PUSH_ENABLED: z.enum(['true', 'false']).default('false'),
  PUSH_VAPID_PUBLIC_KEY: optionalEnvironmentString(),
  PUSH_VAPID_PRIVATE_KEY: optionalEnvironmentString(),
  PUSH_VAPID_SUBJECT: optionalEnvironmentString(),
  BRING_ENABLED: z.enum(['true', 'false']).default('false'),
  BRING_TOKEN_ENCRYPTION_KEY: z.preprocess(
    (value) => value === '' ? undefined : value,
    z.string().regex(/^[0-9a-fA-F]{64}$/, 'Bring encryption key must be 32 bytes in hex').optional(),
  ),
  BRING_ALLOWED_LIST_IDS: z.preprocess(
    (value) => value === '' ? undefined : value,
    z.string().min(1).optional(),
  ),
  BRING_CANDIDATE_TTL_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  // AI generation quota (issue #93): provider attempts per user per UTC day.
  // Default aligns with the README product limit (5/day); invalid values fail
  // config loading instead of silently disabling the limit.
  AI_GENERATION_DAILY_LIMIT: z.preprocess(
    (value) => value === '' ? undefined : value,
    z.coerce.number().int()
      .min(AI_GENERATION_DAILY_LIMIT_MIN)
      .max(AI_GENERATION_DAILY_LIMIT_MAX)
      .default(DEFAULT_AI_GENERATION_DAILY_LIMIT),
  ),
  // Kill-switch: when true, AI generation endpoints refuse with
  // `ai_generations_disabled` before any provider call.
  AI_GENERATIONS_DISABLED: z.enum(['true', 'false']).default('false'),
}).superRefine((value, context) => {
  if (value.PUSH_ENABLED === 'true') {
    if (!value.PUSH_VAPID_PUBLIC_KEY || !/^[A-Za-z0-9_-]{87}$/.test(value.PUSH_VAPID_PUBLIC_KEY)) context.addIssue({ code: 'custom', path: ['PUSH_VAPID_PUBLIC_KEY'], message: 'Valid VAPID public key is required' });
    if (!value.PUSH_VAPID_PRIVATE_KEY || !/^[A-Za-z0-9_-]{43}$/.test(value.PUSH_VAPID_PRIVATE_KEY)) context.addIssue({ code: 'custom', path: ['PUSH_VAPID_PRIVATE_KEY'], message: 'Valid VAPID private key is required' });
    if (!value.PUSH_VAPID_SUBJECT || !/^(mailto:[^@\s]+@[^@\s]+|https:\/\/[^\s]+)$/.test(value.PUSH_VAPID_SUBJECT)) context.addIssue({ code: 'custom', path: ['PUSH_VAPID_SUBJECT'], message: 'VAPID subject must be mailto or HTTPS' });
  }
  // SMTP auth is all-or-nothing: a lone SMTP_USER or SMTP_PASS would leave
  // the email provider silently unavailable (registration/reset returning
  // `provider_unavailable` at request time), so fail fast here instead.
  if ((value.SMTP_USER === undefined) !== (value.SMTP_PASS === undefined)) {
    context.addIssue({ code: 'custom', path: ['SMTP_USER'], message: 'SMTP_USER and SMTP_PASS must be set together (or both left empty)' });
  }
  if (value.BRING_ENABLED === 'true' && value.BRING_TOKEN_ENCRYPTION_KEY === undefined) {
    context.addIssue({ code: 'custom', path: ['BRING_TOKEN_ENCRYPTION_KEY'], message: 'Bring encryption key is required when Bring is enabled' });
  }
  if (value.BRING_ALLOWED_LIST_IDS !== undefined && parseBringAllowedListIds(value.BRING_ALLOWED_LIST_IDS) === null) {
    context.addIssue({
      code: 'custom',
      path: ['BRING_ALLOWED_LIST_IDS'],
      message: `Bring allowed list ids must be at most ${BRING_ALLOWED_LIST_IDS_MAX_ENTRIES} comma-separated ids of 1-${BRING_LIST_ID_MAX_LENGTH} characters`,
    });
  }
  const trustProxyEntries = parseTrustProxyEntries(value.TRUST_PROXY);
  if (trustProxyEntries === null) {
    context.addIssue({
      code: 'custom',
      path: ['TRUST_PROXY'],
      message: 'TRUST_PROXY must be a comma-separated list of trusted proxy IP addresses or CIDR ranges; wildcard, boolean, hostname and /0 values are not allowed',
    });
  } else if (value.NODE_ENV === 'production' && trustProxyEntries.length === 0) {
    // Fail fast rather than warn: in production the API sits behind the
    // Compose Caddy proxy, which supplies a safe default. An absent value
    // means an operator override removed it, and silently collapsing every
    // client onto the proxy IP would break per-IP rate limiting.
    context.addIssue({
      code: 'custom',
      path: ['TRUST_PROXY'],
      message: 'TRUST_PROXY is required in production: set it to the trusted reverse-proxy IP or CIDR (never * or an open range)',
    });
  }
});

export const loadConfig = (environment: NodeJS.ProcessEnv): AppConfig => {
  const nodeEnvironment = environment.NODE_ENV ?? 'development';
  const source = nodeEnvironment === 'development'
    ? { ...developmentDefaults, ...environment, NODE_ENV: nodeEnvironment }
    : environment;
  const parsed = environmentSchema.parse(source);
  const configuredProxies = parseTrustProxyEntries(parsed.TRUST_PROXY) ?? [];
  const trustProxy = configuredProxies === undefined || configuredProxies.length === 0
    ? undefined
    : configuredProxies.length === 1
      ? configuredProxies[0]
      : configuredProxies;

  return {
    host: parsed.HOST,
    port: parsed.PORT,
    databaseUrl: parsed.DATABASE_URL,
    redisUrl: parsed.REDIS_URL,
    appOrigin: parsed.APP_ORIGIN,
    logLevel: parsed.LOG_LEVEL,
    syncMaxClientClockSkewMs: parsed.SYNC_MAX_CLIENT_CLOCK_SKEW_SECONDS * 1000,
    providers: {
      recipeProvider: parsed.RECIPE_PROVIDER,
      smtpHost: parsed.SMTP_HOST,
      smtpPort: parsed.SMTP_PORT,
      smtpUser: parsed.SMTP_USER,
      smtpPass: parsed.SMTP_PASS,
      emailFrom: parsed.EMAIL_FROM,
      smtpTimeoutMs: parsed.SMTP_TIMEOUT_MS,

      openAiApiKey: parsed.OPENAI_API_KEY,
      openAiModel: parsed.OPENAI_MODEL,
      geminiApiKey: parsed.GEMINI_API_KEY,
      geminiModel: parsed.GEMINI_MODEL,
      openAiTimeoutMs: parsed.OPENAI_TIMEOUT_MS,
    },
    googleClientId: parsed.GOOGLE_CLIENT_ID,
    trustProxy,
    nodeEnvironment: parsed.NODE_ENV,
    s2sDinnerContextEnabled: parsed.S2S_DINNER_CONTEXT_ENABLED === 'true',
    pushEnabled: parsed.PUSH_ENABLED === 'true',
    pushVapidPublicKey: parsed.PUSH_VAPID_PUBLIC_KEY,
    pushVapidPrivateKey: parsed.PUSH_VAPID_PRIVATE_KEY,
    pushVapidSubject: parsed.PUSH_VAPID_SUBJECT,
    bringEnabled: parsed.BRING_ENABLED === 'true',
    bringTokenEncryptionKey: parsed.BRING_TOKEN_ENCRYPTION_KEY,
    bringAllowedListIds: parseBringAllowedListIds(parsed.BRING_ALLOWED_LIST_IDS) ?? [],
    bringCandidateTtlDays: parsed.BRING_CANDIDATE_TTL_DAYS,
    aiGenerationDailyLimit: parsed.AI_GENERATION_DAILY_LIMIT,
    aiGenerationsDisabled: parsed.AI_GENERATIONS_DISABLED === 'true',
  };
};

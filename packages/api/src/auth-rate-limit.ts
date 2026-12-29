import { createHash } from "node:crypto";
import type { Context } from "hono";

/**
 * Failed-attempt limiter for admin authentication.
 *
 * Counters live in process memory, which matches the single API replica in
 * `deploy.nix` (`replicas = 1`). Running more than one replica would need a
 * shared store instead of these maps.
 */
export const DEFAULT_AUTH_RATE_LIMIT = {
  maxFailures: 5,
  windowMs: 15 * 60 * 1000,
  maxKeys: 10_000,
} as const;

export interface AuthRateLimitConfig {
  maxFailures?: number;
  windowMs?: number;
  maxKeys?: number;
  now?: () => number;
}

export interface AuthRateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

interface FailureRecord {
  failures: number;
  resetAt: number;
}

const MAX_KEY_LENGTH = 320;

/** Keys hold caller input, so a huge one is kept as a hash, not in full. */
function boundedKey(key: string): string {
  return key.length <= MAX_KEY_LENGTH
    ? key
    : `${key.slice(0, 64)}#${createHash("sha256").update(key).digest("base64url")}`;
}

export class AuthRateLimiter {
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;
  private readonly now: () => number;
  private readonly records = new Map<string, FailureRecord>();

  constructor(config: AuthRateLimitConfig = {}) {
    this.maxFailures = Math.max(
      1,
      Math.floor(config.maxFailures ?? DEFAULT_AUTH_RATE_LIMIT.maxFailures),
    );
    this.windowMs = Math.max(1, Math.floor(config.windowMs ?? DEFAULT_AUTH_RATE_LIMIT.windowMs));
    this.maxKeys = Math.max(1, Math.floor(config.maxKeys ?? DEFAULT_AUTH_RATE_LIMIT.maxKeys));
    this.now = config.now ?? (() => Date.now());
  }

  /** Whether an attempt for one key is allowed, and how long to wait if not. */
  check(rawKey: string): AuthRateLimitResult {
    const key = boundedKey(rawKey);
    const now = this.now();
    const record = this.records.get(key);
    if (!record) {
      return { allowed: true, retryAfterSeconds: 0 };
    }
    if (record.resetAt <= now) {
      this.records.delete(key);
      return { allowed: true, retryAfterSeconds: 0 };
    }
    if (record.failures < this.maxFailures) {
      return { allowed: true, retryAfterSeconds: 0 };
    }
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((record.resetAt - now) / 1000)),
    };
  }

  /** Check several keys; the longest wait wins if any key is limited. */
  checkAll(keys: readonly string[]): AuthRateLimitResult {
    let allowed = true;
    let retryAfterSeconds = 0;
    for (const key of keys) {
      const result = this.check(key);
      if (!result.allowed) {
        allowed = false;
        retryAfterSeconds = Math.max(retryAfterSeconds, result.retryAfterSeconds);
      }
    }
    return { allowed, retryAfterSeconds };
  }

  recordFailure(rawKey: string): void {
    const key = boundedKey(rawKey);
    const now = this.now();
    const existing = this.records.get(key);
    if (existing && existing.resetAt <= now) {
      this.records.delete(key);
    }
    const active = this.records.get(key);
    if (active) {
      if (active.failures < this.maxFailures) {
        active.failures += 1;
      }
      return;
    }
    this.ensureCapacity(now);
    this.records.set(key, { failures: 1, resetAt: now + this.windowMs });
  }

  recordFailures(keys: readonly string[]): void {
    for (const key of keys) {
      this.recordFailure(key);
    }
  }

  reset(key: string): void {
    this.records.delete(boundedKey(key));
  }

  resetKeys(keys: readonly string[]): void {
    for (const key of keys) {
      this.reset(key);
    }
  }

  resetPrefix(prefix: string): void {
    for (const key of this.records.keys()) {
      if (key.startsWith(prefix)) {
        this.records.delete(key);
      }
    }
  }

  pruneExpired(now: number = this.now()): void {
    for (const [key, record] of this.records) {
      if (record.resetAt <= now) {
        this.records.delete(key);
      }
    }
  }

  size(): number {
    return this.records.size;
  }

  private ensureCapacity(now: number): void {
    if (this.records.size < this.maxKeys) {
      return;
    }
    this.pruneExpired(now);
    while (this.records.size >= this.maxKeys) {
      const oldest = this.records.keys().next();
      if (oldest.done) {
        break;
      }
      this.records.delete(oldest.value);
    }
  }
}

function normalizeAddress(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }
  return trimmed.replace(/^::ffff:/i, "");
}

function isPrivateOrLoopback(address: string): boolean {
  const addr = normalizeAddress(address).toLowerCase();
  if (!addr) {
    return false;
  }
  if (addr === "localhost" || addr === "::1" || addr === "127.0.0.1") {
    return true;
  }
  if (addr.startsWith("127.") || addr.startsWith("10.") || addr.startsWith("192.168.")) {
    return true;
  }
  if (addr.startsWith("169.254.")) {
    return true;
  }
  const privateClassB = /^172\.(\d{1,2})\./.exec(addr);
  if (privateClassB) {
    const second = Number(privateClassB[1]);
    if (second >= 16 && second <= 31) {
      return true;
    }
  }
  if (/^f[cd][0-9a-f]{2}:/i.test(addr) || /^fe[89ab][0-9a-f]:/i.test(addr)) {
    return true;
  }
  return false;
}

function socketAddress(c: Context): string {
  try {
    const env = (c.env ?? {}) as {
      server?: { incoming?: { socket?: { remoteAddress?: string } } };
      incoming?: { socket?: { remoteAddress?: string } };
    };
    return normalizeAddress(
      env.server?.incoming?.socket?.remoteAddress ?? env.incoming?.socket?.remoteAddress ?? "",
    );
  } catch {
    return "";
  }
}

function forwardedForAddress(c: Context): string {
  const header = c.req.header("x-forwarded-for");
  if (!header) {
    return "";
  }
  // Trust the right-most entry: the nearest proxy appends the address it saw,
  // so a caller can only prepend forged entries.
  const parts = header
    .split(",")
    .map((part) => normalizeAddress(part))
    .filter(Boolean);
  return parts.at(-1) ?? "";
}

/**
 * Resolve the client address used in limiter keys. Behind a proxy the socket
 * peer is the proxy itself, so the proxy-appended forwarding entry is used.
 * Without a proxy, a caller-supplied forwarding header is ignored.
 */
export function resolveClientAddress(c: Context): string {
  const socket = socketAddress(c);
  const forwarded = forwardedForAddress(c);
  if (forwarded && (!socket || isPrivateOrLoopback(socket))) {
    return forwarded;
  }
  return socket || forwarded || "unknown";
}

export function normalizedAccount(email: string): string {
  return email.trim().toLowerCase();
}

export function loginRateLimitKeys(account: string, client: string) {
  const pairPrefix = `login:pair:${account}:`;
  const pairKey = `${pairPrefix}${client}`;
  const accountKey = account ? `login:account:${account}` : null;
  const keys = [pairKey, `login:client:${client}`];
  if (accountKey) {
    keys.push(accountKey);
  }
  return { keys, pairPrefix, accountKey };
}

export function rateLimited(c: Context, retryAfterSeconds: number) {
  const retryAfter = Math.max(1, Math.ceil(retryAfterSeconds));
  return c.json(
    { error: `Too many attempts. Try again in ${retryAfter} seconds.` },
    429,
    { "Retry-After": String(retryAfter), "Cache-Control": "no-store" },
  );
}

export function resetLoginRateLimit(limiter: AuthRateLimiter, account: string, client: string): void {
  const limitKeys = loginRateLimitKeys(account, client);
  limiter.resetPrefix(limitKeys.pairPrefix);
  if (limitKeys.accountKey) {
    limiter.reset(limitKeys.accountKey);
  }
}

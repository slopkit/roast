import type { Context } from "hono";
import type { AuthRateLimiter } from "./auth-rate-limit.ts";
import { loginRateLimitKeys, normalizedAccount, rateLimited } from "./auth-rate-limit.ts";
import { clientAddress } from "./client-address.ts";
import { jsonResponse } from "./review-auth.ts";
import type { UserRecord, UserStore } from "./users.ts";

export interface PasswordLoginAttempt {
  c: Context;
  userStore: UserStore;
  limiter: AuthRateLimiter;
  clientAddressHeader: string;
  email: string;
  password: string;
  /**
   * Runs after the limit check and before the password, for a flow that can
   * refuse the attempt there (an invitation link). A refusal counts as a
   * failed attempt, as a wrong password does.
   */
  beforePassword?: () => Response | null;
}

export type PasswordLoginResult =
  | { ok: true; user: UserRecord; account: string; client: string }
  | { ok: false; response: Response };

/**
 * One password sign-in against the shared failure limit. The admin login, the
 * invitation login and the viewer sign-in popup all count attempts the same
 * way, so a wrong password counts against the same pair, account and address
 * keys at every entry point.
 */
export async function attemptPasswordLogin(
  input: PasswordLoginAttempt,
): Promise<PasswordLoginResult> {
  const account = normalizedAccount(input.email);
  const client = clientAddress(input.c, input.clientAddressHeader);
  const limitKeys = loginRateLimitKeys(account, client);
  const limit = input.limiter.checkAll(limitKeys.keys);
  if (!limit.allowed) {
    return { ok: false, response: rateLimited(input.c, limit.retryAfterSeconds) };
  }
  const refused = input.beforePassword?.();
  if (refused) {
    input.limiter.recordFailures(limitKeys.keys);
    return { ok: false, response: refused };
  }
  const user = input.userStore.getByEmail(account);
  if (!user || !(await input.userStore.verifyPassword(user, input.password))) {
    input.limiter.recordFailures(limitKeys.keys);
    return { ok: false, response: jsonResponse({ error: "Invalid email or password" }, 401) };
  }
  return { ok: true, user, account, client };
}

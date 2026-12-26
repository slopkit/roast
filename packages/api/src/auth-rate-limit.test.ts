import test from "node:test";
import assert from "node:assert/strict";
import { AuthRateLimiter } from "./auth-rate-limit.js";

test("blocks once failures cross the limit and reports seconds until the window passes", () => {
  let now = 1_000_000;
  const limiter = new AuthRateLimiter({
    maxFailures: 3,
    windowMs: 60_000,
    now: () => now,
  });

  const key = "login:pair:a@example.com:203.0.113.1";
  assert.equal(limiter.check(key).allowed, true);
  limiter.recordFailure(key);
  limiter.recordFailure(key);
  assert.equal(limiter.check(key).allowed, true);
  limiter.recordFailure(key);

  const blocked = limiter.check(key);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 60);

  // Further failures while blocked do not extend the window.
  now += 30_000;
  limiter.recordFailure(key);
  const midway = limiter.check(key);
  assert.equal(midway.allowed, false);
  assert.equal(midway.retryAfterSeconds, 30);

  now += 30_000;
  assert.equal(limiter.check(key).allowed, true);
});

test("checkAll reports the longest wait across keys", () => {
  let now = 1_000_000;
  const limiter = new AuthRateLimiter({
    maxFailures: 1,
    windowMs: 60_000,
    now: () => now,
  });
  limiter.recordFailure("a");
  now += 20_000;
  limiter.recordFailure("b");

  const result = limiter.checkAll(["b", "a"]);
  assert.equal(result.allowed, false);
  assert.equal(result.retryAfterSeconds, 60);
});

test("reset and resetPrefix clear failed streaks", () => {
  const limiter = new AuthRateLimiter({ maxFailures: 2, windowMs: 60_000 });
  limiter.recordFailure("login:pair:a:1");
  limiter.recordFailure("login:account:a");
  limiter.reset("login:account:a");
  assert.equal(limiter.check("login:account:a").allowed, true);
  assert.equal(limiter.check("login:pair:a:1").allowed, true);

  limiter.recordFailure("login:pair:a:1");
  limiter.recordFailure("login:pair:a:2");
  limiter.resetPrefix("login:pair:a:");
  assert.equal(limiter.check("login:pair:a:1").allowed, true);
  assert.equal(limiter.check("login:pair:a:2").allowed, true);
});

test("prunes expired entries and bounds tracked keys by evicting the oldest", () => {
  let now = 1_000_000;
  const limiter = new AuthRateLimiter({
    maxFailures: 1,
    windowMs: 1_000,
    maxKeys: 2,
    now: () => now,
  });

  limiter.recordFailure("k1");
  limiter.recordFailure("k2");
  limiter.recordFailure("k3");

  assert.equal(limiter.size(), 2);
  // k1 was the oldest and got evicted to make room for k3.
  assert.equal(limiter.check("k1").allowed, true);
  assert.equal(limiter.check("k2").allowed, false);
  assert.equal(limiter.check("k3").allowed, false);

  now += 1_000;
  limiter.pruneExpired();
  assert.equal(limiter.size(), 0);
});

test("prunes expired slots before evicting live ones", () => {
  let now = 1_000_000;
  const limiter = new AuthRateLimiter({
    maxFailures: 1,
    windowMs: 1_000,
    maxKeys: 1,
    now: () => now,
  });

  limiter.recordFailure("k1");
  now += 1_000;
  limiter.recordFailure("k2");

  assert.equal(limiter.size(), 1);
  assert.equal(limiter.check("k2").allowed, false);
});

test("a huge key is limited like any other and not kept in full", () => {
  const limiter = new AuthRateLimiter({ maxFailures: 1 });
  const key = `login:${"x".repeat(65_000)}`;
  limiter.recordFailure(key);
  assert.equal(limiter.check(key).allowed, false);
  assert.equal(limiter.check(`${key}y`).allowed, true);
  const kept = [...(limiter as unknown as { records: Map<string, unknown> }).records.keys()];
  assert.ok(kept.every((entry) => entry.length < 200));
  limiter.reset(key);
  assert.equal(limiter.check(key).allowed, true);
});

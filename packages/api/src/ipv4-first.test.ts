import test from "node:test";
import assert from "node:assert/strict";
import type dns from "node:dns";
import { ipv4FirstLookup } from "./ipv4-first.js";

type Call = [hostname: string, options: dns.LookupOptions];

/** A resolver that knows IPv4 addresses for `known` and fails everything else. */
function resolver(known: Record<string, string>, any: Record<string, string> = {}) {
  const calls: Call[] = [];
  const lookup = ((hostname: string, options: dns.LookupOptions, done: (...args: unknown[]) => void) => {
    calls.push([hostname, options]);
    const address = options.family === 4 ? known[hostname] : any[hostname];
    if (!address) return done(Object.assign(new Error("fail"), { code: "EAI_AGAIN" }));
    const family = address.includes(":") ? 6 : 4;
    return options.all ? done(null, [{ address, family }]) : done(null, address, family);
  }) as unknown as typeof dns.lookup;
  return { calls, lookup: ipv4FirstLookup(lookup) };
}

test("a host whose IPv6 query fails still resolves, with one lookup", () => {
  const { calls, lookup } = resolver({ "gitlab.test": "192.0.2.1" });
  const results: unknown[] = [];
  lookup("gitlab.test", { all: true }, (...result) => results.push(result));
  lookup("gitlab.test", (...result) => results.push(result));
  assert.deepEqual(results, [
    [null, [{ address: "192.0.2.1", family: 4 }]],
    [null, "192.0.2.1", 4],
  ]);
  assert.equal(calls.length, 2);
});

test("a host with IPv6 only falls back to the normal lookup", () => {
  const { lookup } = resolver({}, { "v6.test": "2001:db8::1" });
  const results: unknown[] = [];
  lookup("v6.test", {}, (...result) => results.push(result));
  assert.deepEqual(results, [[null, "2001:db8::1", 6]]);
});

test("an explicit family is kept and a real failure is reported once", () => {
  const { calls, lookup } = resolver({ "gitlab.test": "192.0.2.1" });
  const codes: unknown[] = [];
  lookup("gitlab.test", 6, (error) => codes.push(error?.code));
  assert.deepEqual(calls, [["gitlab.test", { family: 6 }]]);
  lookup("nowhere.test", {}, (error) => codes.push(error?.code));
  assert.deepEqual(codes, ["EAI_AGAIN", "EAI_AGAIN"]);
});

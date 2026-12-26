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
  lookup("gitlab.test", { all: true }, (error, addresses) => {
    assert.equal(error, null);
    assert.deepEqual(addresses, [{ address: "192.0.2.1", family: 4 }]);
  });
  lookup("gitlab.test", (error, address, family) => {
    assert.deepEqual([error, address, family], [null, "192.0.2.1", 4]);
  });
  assert.equal(calls.length, 2);
});

test("a host with IPv6 only falls back to the normal lookup", () => {
  const { lookup } = resolver({}, { "v6.test": "2001:db8::1" });
  lookup("v6.test", {}, (error, address) => assert.deepEqual([error, address], [null, "2001:db8::1"]));
});

test("an explicit family is kept and a real failure is reported once", () => {
  const { calls, lookup } = resolver({ "gitlab.test": "192.0.2.1" });
  lookup("gitlab.test", 6, (error) => assert.equal(error?.code, "EAI_AGAIN"));
  assert.deepEqual(calls, [["gitlab.test", { family: 6 }]]);
  let failures = 0;
  lookup("nowhere.test", {}, (error) => {
    failures += 1;
    assert.equal(error?.code, "EAI_AGAIN");
  });
  assert.equal(failures, 1);
});

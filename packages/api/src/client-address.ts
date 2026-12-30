import { isIP } from "node:net";
import type { Context } from "hono";
import { resolveClientAddress } from "./auth-rate-limit.ts";

/**
 * The first four groups of an IPv6 address. One subscriber holds a whole /64,
 * so counting single addresses would count nothing.
 */
function ipv6Network(address: string): string {
  const [head = "", tail] = (address.split("%")[0] ?? "").toLowerCase().split("::");
  const groups = head ? head.split(":") : [];
  if (tail !== undefined) {
    const after = tail ? tail.split(":") : [];
    while (groups.length + after.length < 8) groups.push("0");
    groups.push(...after);
  }
  return groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":");
}

/** The address the sign-in and demo limits count. */
export function clientAddress(c: Context, trustedHeader: string): string {
  const fromHeader = trustedHeader ? (c.req.header(trustedHeader) ?? "").trim() : "";
  const address = isIP(fromHeader) ? fromHeader : resolveClientAddress(c);
  const plain = address.replace(/^::ffff:(?=\d+\.)/i, "");
  return isIP(plain) === 6 ? ipv6Network(plain) : plain;
}

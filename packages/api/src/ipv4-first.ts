import dns from "node:dns";

type Lookup = typeof dns.lookup;

/**
 * Ask for an IPv4 address first and use the normal lookup only without one.
 *
 * Some cluster DNS setups answer the A query of an internal host and fail its
 * AAAA query. musl, the libc of the Alpine image, then waits five seconds and
 * fails the whole lookup with EAI_AGAIN, although the address is known.
 */
export function ipv4FirstLookup(lookup: Lookup): Lookup {
  const wrapped = (hostname: string, options: unknown, callback?: unknown) => {
    const done = (typeof options === "function" ? options : callback) as (
      error: NodeJS.ErrnoException | null,
      ...result: unknown[]
    ) => void;
    const settings: dns.LookupOptions =
      typeof options === "number"
        ? { family: options }
        : options && typeof options === "object"
          ? (options as dns.LookupOptions)
          : {};
    const call = lookup as unknown as (
      hostname: string,
      options: dns.LookupOptions,
      callback: typeof done,
    ) => void;
    if (settings.family) {
      call(hostname, settings, done);
      return;
    }
    call(hostname, { ...settings, family: 4 }, (error, ...result) => {
      if (error) call(hostname, settings, done);
      else done(null, ...result);
    });
  };
  return wrapped as unknown as Lookup;
}

/** `fetch` and every socket read `dns.lookup` when they connect. */
export function preferIpv4Lookups(): void {
  dns.lookup = ipv4FirstLookup(dns.lookup);
}

/** Public origin for links and embed config (respects reverse-proxy TLS). */
export function publicOriginFromRequest(
  url: string,
  getHeader: (name: string) => string | undefined,
): string {
  const configured = process.env.SLOPKIT_ROAST_PUBLIC_URL?.replace(/\/$/, "");
  if (configured) {
    return configured;
  }

  const parsed = new URL(url);
  const forwarded = getHeader("x-forwarded-proto");
  if (forwarded) {
    parsed.protocol = `${forwarded.split(",")[0]!.trim()}:`;
  }
  return parsed.origin;
}

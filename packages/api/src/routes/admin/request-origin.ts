import type { Context } from "hono";
import { publicOriginFromRequest } from "../../request-origin.ts";

export function requestOrigin(c: Context): string {
  return publicOriginFromRequest(c.req.url, (name) => c.req.header(name));
}

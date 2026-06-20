#!/usr/bin/env node
/**
 * Generate HMAC review tokens for CI or local testing.
 *
 * Usage:
 *   node scripts/generate-token.mjs --secret=... --project-id=291 --mr=35
 *   node scripts/generate-token.mjs --secret=... --project-id=291 --production
 */
import { createHmac } from "node:crypto";

function signTokenPayload(payload, secret) {
  const payloadPart = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", secret).update(payloadPart).digest("base64url");
  return `${payloadPart}.${signature}`;
}

function parseArgs(argv) {
  const args = {};
  for (const arg of argv.slice(2)) {
    if (arg.startsWith("--")) {
      const [key, value] = arg.slice(2).split("=");
      args[key] = value ?? true;
    }
  }
  return args;
}

const args = parseArgs(process.argv);
const secret = args.secret || process.env.VISUAL_REVIEW_SECRET;
const projectId = args["project-id"] || args.pid;
const mr = args.mr || args["change-request-id"];
const production = Boolean(args.production);
const ttl = Number(args.ttl || process.env.VISUAL_REVIEW_TOKEN_TTL || 60 * 60 * 24 * 7);

if (!secret || !projectId) {
  console.error(
    "Usage: generate-token.mjs --secret=SECRET --project-id=ID [--mr=35 | --production] [--ttl=604800]",
  );
  process.exit(1);
}

const payload = {
  pid: String(projectId),
  exp: Math.floor(Date.now() / 1000) + ttl,
};

if (production) {
  payload.scope = "production";
} else if (mr) {
  payload.mr = String(mr);
} else {
  console.error("Provide --mr=ID for preview tokens or --production for bootstrap tokens.");
  process.exit(1);
}

const token = signTokenPayload(payload, secret);
console.log(token);

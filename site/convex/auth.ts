import type { MutationCtx, QueryCtx } from "./_generated/server";

export async function requireOwner(ctx: QueryCtx | MutationCtx): Promise<string> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new Error("not authenticated");
  }
  const ownerEmail = process.env.SEONGLAND_OWNER_EMAIL?.trim();
  const ownerId = process.env.SEONGLAND_OWNER_USER_ID?.trim();
  // An unconfigured deployment must not expose visitor data to any signed-in account.
  if (!ownerEmail && !ownerId) {
    throw new Error("owner not configured");
  }
  let email: string | undefined;
  if (typeof identity.email === "string") {
    email = identity.email.toLowerCase();
  }
  if (ownerEmail && email === ownerEmail.toLowerCase()) {
    return identity.subject;
  }
  if (ownerId && identity.subject === ownerId) {
    return identity.subject;
  }
  throw new Error("forbidden");
}

// Convex queries run in the web runtime. Compare fixed-length digests,
// accumulating every byte difference without a prefix or length shortcut.
async function matchesSecret(supplied: string | undefined, expected: string | undefined) {
  if (!expected?.trim() || !supplied) return false;
  const digest = async (value: string) =>
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  const actual = await digest(supplied);
  const wanted = await digest(expected);
  let difference = 0;
  for (let i = 0; i < wanted.length; i++) {
    difference |= actual[i] ^ wanted[i];
  }
  return difference === 0;
}

export async function requireReportAccess(ctx: QueryCtx, secret?: string): Promise<void> {
  if (await matchesSecret(secret, process.env.REPORT_SECRET)) return;
  await requireOwner(ctx);
}

export async function requireIngestKey(key: string): Promise<void> {
  const expected = process.env.INGEST_KEY;
  if (!expected) {
    throw new Error("INGEST_KEY not configured");
  }
  if (!(await matchesSecret(key, expected))) {
    throw new Error("forbidden");
  }
}

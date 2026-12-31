import { v } from "convex/values";
import {
  action,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type ActionCtx,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { requireOwner } from "./auth";

// Connected sources and destinations. A row holds what its type needs to reach
// the other side: a Notion workspace's token, a vault's path. The token never
// leaves the backend; `list` is the only read a client gets, and it drops it.

const NOTION_API = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";
const STATE_TTL_MS = 10 * 60_000;

export type ConnectorView = Omit<
  Doc<"connectors">,
  "secret" | "notionIdentity" | "adoptedNotionDrafts" | "notionDraftTokenHash"
> & {
  hasSecret: boolean;
};

async function view(row: Doc<"connectors">): Promise<ConnectorView> {
  const {
    secret,
    notionIdentity: _identity,
    adoptedNotionDrafts: _adopted,
    notionDraftTokenHash: _hash,
    ...fields
  } = row;
  if (row.type === "notion" && row.status === "connected" && !(await hasOutputToken(row))) fields.status = "error";
  return { ...fields, hasSecret: secret !== undefined };
}

export const list = query({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args): Promise<ConnectorView[]> => {
    await requireOwner(ctx, args.serviceKey);
    const rows = await ctx.db.query("connectors").collect();
    return await Promise.all(rows.filter((row) => row.status !== "disconnected").map(view));
  },
});

// Whether the phone is connected, from what it leaves behind: the devices
// that registered for push after signing in, and the last screenshot it sent.
export const devices = query({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const rows = await ctx.db.query("deviceTokens").collect();
    const recent = await ctx.db.query("jobs").withIndex("by_createdAt").order("desc").take(300);
    const shot = recent.find((j) => j.emailId?.startsWith("screenshot:"));
    return {
      devices: rows.map((d) => ({ label: d.label ?? "iPhone", at: d.createdAt })),
      lastUpload: shot?.createdAt ?? null,
    };
  },
});

// In a database preview the path names the database and p names the open
// page. A broken preview link must never fall back to the database.
export function parseNotionPageId(page: string) {
  const value = page.trim();
  if (/^https:\/\//i.test(value)) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return;
    }
    const peek = url.searchParams.get("p");
    const id = peek === null ? url.pathname.replace(/-/g, "").match(/([a-f\d]{32})\/?$/i)?.[1] : peek.replace(/-/g, "");
    if (id && /^[a-f\d]{32}$/i.test(id)) return id;
  } else {
    const id = value.replace(/-/g, "");
    if (/^[a-z\d]+$/i.test(id)) return id;
  }
}

export function notionPageId(page: string) {
  const id = parseNotionPageId(page);
  if (!id) throw new Error("Expected a Notion page ID or URL");
  return id;
}

const notionRows = (ctx: Pick<QueryCtx, "db">) =>
  ctx.db.query("connectors").withIndex("by_type", (q) => q.eq("type", "notion"));

export const notionRow = (ctx: Pick<QueryCtx, "db">) =>
  notionRows(ctx)
    .filter((q) => q.neq(q.field("status"), "disconnected"))
    .first();

export function outputToken(row: Doc<"connectors">) {
  return row.auth === "env" ? process.env.NOTION_TOKEN : row.secret?.accessToken;
}

async function hasOutputToken(row: Doc<"connectors">) {
  const token = outputToken(row);
  if (!token) return false;
  // Changing a deployment variable can point an existing queue at a different workspace.
  const adopted = row.notionIdentity?.tokenHash;
  return !adopted || adopted === (await tokenHash(token));
}

// A deployment token alone is not consent to run an agent on each new item.
export async function connectedNotion(ctx: Pick<QueryCtx, "db">) {
  const row = await notionRow(ctx);
  if (row?.status !== "connected" || !(await hasOutputToken(row))) return null;
  return row;
}

export const notionId = (id: string) => id.trim().replace(/-/g, "").toLowerCase();
export const notionTitle = (title: string) => title.trim().replace(/\s+/g, " ").toLowerCase();
export function excludedPage(config: Doc<"connectors">["config"], page: string) {
  const exclusions = config?.excludePages;
  if (!exclusions?.length) return;
  // A malformed suggestion fails when applied, without losing its whole batch.
  const key = parseNotionPageId(page)?.toLowerCase();
  if (key) return exclusions.find((p) => parseNotionPageId(p.id)?.toLowerCase() === key);
}

export type Draft = Pick<Doc<"suggestions">, "_creationTime" | "notionConnectorId">;
export type NotionScope = { id: Doc<"connectors">["_id"]; legacyFrom?: number; legacyBefore?: number };

export async function notionScope(ctx: Pick<QueryCtx, "db">): Promise<NotionScope | null> {
  const row = await connectedNotion(ctx);
  return row ? await scopeFor(ctx, row) : null;
}

async function scopeFor(ctx: Pick<QueryCtx, "db">, row: Doc<"connectors">): Promise<NotionScope> {
  const first = await notionRows(ctx).first();
  const id = row._id;
  // The connection already in Settings could review deployment drafts too.
  // Only new sign-ins have an explicit decision about those earlier drafts.
  if (first?._id === id) return { id, legacyFrom: row.adoptedNotionDrafts === false ? row._creationTime : 0 };
  return first && row.adoptedNotionDrafts ? { id, legacyBefore: first._creationTime } : { id };
}

export function matchesNotion(scope: NotionScope, draft: Draft) {
  if (draft.notionConnectorId) return draft.notionConnectorId === scope.id;
  if (scope.legacyBefore !== undefined) return draft._creationTime < scope.legacyBefore;
  return scope.legacyFrom !== undefined && draft._creationTime >= scope.legacyFrom;
}

export function requireDraftConnection(scope: NotionScope | null, draft: Draft) {
  if (!scope) throw new Error("Notion is not connected");
  if (!matchesNotion(scope, draft)) throw new Error("The Notion connection has changed");
}

// Read the token and its restrictions together, including for an approval
// from a client that still has an old edit on screen.
export const suggestionOutput = internalQuery({
  args: {},
  handler: async (ctx) => {
    const row = await connectedNotion(ctx);
    if (!row) throw new Error("Notion is not connected");
    return { ...(await scopeFor(ctx, row)), token: outputToken(row)!, config: row.config ?? {} };
  },
});

// Standalone requests such as imports can still use a deployment token.
export const notionSecret = internalQuery({
  args: { writeTo: v.optional(v.string()) },
  handler: async (ctx, { writeTo }): Promise<string | null> => {
    const row = await notionRow(ctx);
    if (writeTo !== undefined) {
      // A manual export can still use the deployment token after disconnect.
      const outputs = row ? [row] : await notionRows(ctx).collect();
      for (const output of outputs) {
        const blocked = excludedPage(output.config, writeTo);
        if (blocked) throw new Error(`${blocked.name} is excluded from Notion writes in Settings`);
      }
    }
    return row?.secret?.accessToken ?? null;
  },
});

// Workflow I/O requires a current connection even on installations with an
// environment token. Removing a connector must disable previously saved nodes.
export const notionConfig = internalQuery({
  args: {},
  handler: async (ctx) => {
    const row = await connectedNotion(ctx);
    if (!row) throw new Error("Notion is not connected");
    return row.config ?? {};
  },
});

export async function notionToken(ctx: ActionCtx, writeTo?: string): Promise<string> {
  const token = (await ctx.runQuery(internal.connectors.notionSecret, { writeTo })) ?? process.env.NOTION_TOKEN;
  if (!token) throw new Error("Notion is not connected: connect it in Settings");
  return token;
}

// Older token connections have neither Notion ID. Until verified, only the
// very same token can identify them. Workspace names are not unique.
async function tokenHash(token: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return btoa(String.fromCharCode(...new Uint8Array(hash)));
}

async function savedTokenHash(row: Doc<"connectors">) {
  if (row.notionIdentity?.tokenHash) return row.notionIdentity.tokenHash;
  const token = outputToken(row);
  return token ? await tokenHash(token) : undefined;
}

async function disconnectNotion(ctx: MutationCtx, row: Doc<"connectors">) {
  if (row.status === "disconnected") return;
  const { workspaceId, botId } = row.secret ?? row.notionIdentity ?? {};
  const deployment = process.env.NOTION_TOKEN;
  await ctx.db.patch(row._id, {
    status: "disconnected",
    secret: undefined,
    notionIdentity: { workspaceId, botId, tokenHash: await savedTokenHash(row) },
    ...(row.adoptedNotionDrafts === undefined && deployment && deployment !== outputToken(row)
      ? { adoptedNotionDrafts: true, notionDraftTokenHash: await tokenHash(deployment) }
      : {}),
    updatedAt: Math.max(row.updatedAt + 1, Date.now()),
  });
}

type NotionCredentials = {
  name: string;
  secret: NonNullable<Doc<"connectors">["secret"]>;
};

async function activateNotion(ctx: MutationCtx, connection: NotionCredentials & { auth: "env" | "token" | "oauth" }) {
  const rows = await notionRows(ctx).collect();
  const first = rows[0];
  // An adopted token can turn out to belong to a workspace used before.
  // Keep the settings and edits from the connection most recently in use.
  rows.sort(
    (a, b) => Number(a.status === "disconnected") - Number(b.status === "disconnected") || b.updatedAt - a.updatedAt,
  );
  const { name, auth, secret } = connection;
  const { workspaceId, botId, accessToken } = secret;
  const hash =
    auth === "env" || first?.notionDraftTokenHash || rows.some((r) => r.notionIdentity?.tokenHash)
      ? await tokenHash(accessToken)
      : undefined;
  const existing = rows.find((row) => {
    const saved = row.secret ?? row.notionIdentity;
    if (workspaceId && saved?.workspaceId) return notionId(workspaceId) === notionId(saved.workspaceId);
    if (botId && saved?.botId) return notionId(botId) === notionId(saved.botId);
    if (row.notionIdentity?.tokenHash) return row.notionIdentity.tokenHash === hash;
    return row.status !== "disconnected" && outputToken(row) === accessToken;
  });
  const active = rows.find((row) => row.status !== "disconnected");
  if (active && active._id !== existing?._id) await disconnectNotion(ctx, active);
  const now = Math.max((existing?.updatedAt ?? 0) + 1, Date.now());
  const previous = existing?.secret ?? existing?.notionIdentity;
  const ids = { workspaceId: workspaceId ?? previous?.workspaceId, botId: botId ?? previous?.botId };
  // A token in Settings can differ from the one that made the earlier
  // drafts. Reserve those drafts for that token even across later sign-ins.
  const deployment = process.env.NOTION_TOKEN;
  const adopt = first?.notionDraftTokenHash && first.notionDraftTokenHash === hash;
  if (adopt) await ctx.db.patch(first._id, { adoptedNotionDrafts: false, notionDraftTokenHash: undefined });
  const fields = {
    name,
    auth,
    ...(adopt ? { adoptedNotionDrafts: true } : {}),
    secret: auth === "env" ? undefined : { ...secret, ...ids },
    notionIdentity: auth === "env" ? { ...ids, tokenHash: hash } : undefined,
    status: "connected" as const,
    error: undefined,
    checkedAt: now,
    updatedAt: now,
  };
  if (!existing)
    return await ctx.db.insert("connectors", {
      type: "notion",
      createdAt: now,
      adoptedNotionDrafts: !first && accessToken === deployment,
      notionDraftTokenHash:
        !first && deployment && deployment !== accessToken ? await tokenHash(deployment) : undefined,
      ...fields,
    });
  await ctx.db.patch(existing._id, fields);
  return existing._id;
}

// Learning an ID must not invalidate the draft that verified this token.
export async function rememberNotionIdentity(
  ctx: MutationCtx,
  row: Doc<"connectors">,
  workspaceId?: string,
  botId?: string,
) {
  const known = row.secret ?? row.notionIdentity;
  if ((known?.workspaceId || !workspaceId) && (known?.botId || !botId)) return;
  const ids = { workspaceId: known?.workspaceId ?? workspaceId, botId: known?.botId ?? botId };
  if (row.secret) await ctx.db.patch(row._id, { secret: { ...row.secret, ...ids } });
  else await ctx.db.patch(row._id, { notionIdentity: { ...ids, tokenHash: await savedTokenHash(row) } });
}

export const saveNotion = internalMutation({
  args: {
    name: v.string(),
    auth: v.union(v.literal("oauth"), v.literal("token")),
    secret: v.object({
      accessToken: v.string(),
      refreshToken: v.optional(v.string()),
      botId: v.optional(v.string()),
      workspaceId: v.optional(v.string()),
    }),
    verifiedEnv: v.optional(
      v.object({ id: v.id("connectors"), workspaceId: v.optional(v.string()), botId: v.optional(v.string()) }),
    ),
  },
  handler: async (ctx, { verifiedEnv, ...args }) => {
    if (verifiedEnv) {
      const row = await ctx.db.get(verifiedEnv.id);
      if (row?.auth === "env") await rememberNotionIdentity(ctx, row, verifiedEnv.workspaceId, verifiedEnv.botId);
    }
    await activateNotion(ctx, args);
  },
});

export const hasEnvNotion = query({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    return Boolean(process.env.NOTION_TOKEN);
  },
});

// Connections created before token checks have no saved fingerprint.
async function pinDeploymentToken(ctx: MutationCtx, row: Doc<"connectors">) {
  const token = process.env.NOTION_TOKEN;
  if (row.auth === "env" && token && !row.notionIdentity?.tokenHash)
    await ctx.db.patch(row._id, { notionIdentity: { ...row.notionIdentity, tokenHash: await tokenHash(token) } });
}

export const adoptEnvNotion = mutation({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    if (!process.env.NOTION_TOKEN) return null;
    const row = await notionRow(ctx);
    if (row) {
      await pinDeploymentToken(ctx, row);
      return null;
    }
    return await activateNotion(ctx, {
      name: "Notion",
      auth: "env",
      secret: { accessToken: process.env.NOTION_TOKEN },
    });
  },
});

export async function notionUser(token: string) {
  const res = await fetch(`${NOTION_API}/users/me`, {
    headers: { Authorization: `Bearer ${token}`, "Notion-Version": NOTION_VERSION },
  });
  if (!res.ok) throw new Error(`Notion did not accept this token (${res.status})`);
  const me = (await res.json()) as {
    id?: string;
    name?: string;
    bot?: { workspace_name?: string; workspace_id?: string };
  };
  return {
    name: me.bot?.workspace_name ?? me.name ?? "Notion",
    botId: me.id,
    workspaceId: me.bot?.workspace_id,
  };
}

// A deployment token can be replaced before the worker checks its first draft.
export const unverifiedEnvNotion = internalQuery({
  args: {},
  handler: async (ctx) => {
    const token = process.env.NOTION_TOKEN;
    if (!token) return null;
    const hash = await tokenHash(token);
    for await (const row of notionRows(ctx)) {
      const saved = row.notionIdentity;
      if (row.auth !== "env" || saved?.workspaceId || saved?.botId) continue;
      if (saved?.tokenHash ? saved.tokenHash === hash : row.status !== "disconnected")
        return { id: row._id, active: row.status !== "disconnected" };
    }
    return null;
  },
});

export async function connectNotion(ctx: ActionCtx, connection: NotionCredentials & { auth: "token" | "oauth" }) {
  const token = process.env.NOTION_TOKEN;
  let verifiedEnv;
  if (token && token !== connection.secret.accessToken) {
    const previous = await ctx.runQuery(internal.connectors.unverifiedEnvNotion, {});
    if (previous) {
      const checked = await notionUser(token).catch(() => null);
      if (checked?.workspaceId || checked?.botId)
        verifiedEnv = { id: previous.id, workspaceId: checked.workspaceId, botId: checked.botId };
      else if (previous.active)
        throw new Error("Could not check the deployment token. Restore it or disconnect it first.");
    }
  }
  await ctx.runMutation(internal.connectors.saveNotion, { ...connection, verifiedEnv });
}

export const connectNotionToken = action({
  args: { token: v.string(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ name: string }> => {
    await requireOwner(ctx, args.serviceKey);
    const token = args.token.trim();
    const { name, botId, workspaceId } = await notionUser(token);
    await connectNotion(ctx, {
      name,
      auth: "token",
      secret: { accessToken: token, botId, workspaceId },
    });
    return { name };
  },
});

export const callbackUrl = () => `${process.env.CONVEX_SITE_URL}/oauth/notion/callback`;

// The authorize URL for Notion's public-integration sign-in, or null when this
// deployment has no NOTION_OAUTH_CLIENT_ID, in which case Settings offers the
// token route instead. The state is drawn here because an action, unlike a
// mutation, has real randomness.
export const beginNotionOAuth = action({
  args: { returnTo: v.string(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ url: string } | null> => {
    await requireOwner(ctx, args.serviceKey);
    const clientId = process.env.NOTION_OAUTH_CLIENT_ID;
    if (!clientId || !process.env.NOTION_OAUTH_CLIENT_SECRET) return null;
    const back = new URL(args.returnTo);
    if (!["https:", "http:", "openworks:"].includes(back.protocol))
      throw new Error("returnTo must be a web address or openworks:");
    const state = crypto.randomUUID();
    await ctx.runMutation(internal.connectors.saveState, { provider: "notion", state, returnTo: back.toString() });
    const url = new URL(`${NOTION_API}/oauth/authorize`);
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("owner", "user");
    url.searchParams.set("redirect_uri", callbackUrl());
    url.searchParams.set("state", state);
    return { url: url.toString() };
  },
});

export const saveState = internalMutation({
  args: { provider: v.string(), state: v.string(), returnTo: v.string() },
  handler: async (ctx, args) => {
    await ctx.db.insert("oauthStates", { ...args, createdAt: Date.now() });
  },
});

// The return address the sign-in started from, once: the row is deleted
// whether or not it is still fresh.
export const consumeState = internalMutation({
  args: { provider: v.string(), state: v.string() },
  handler: async (ctx, args): Promise<string | null> => {
    const row = await ctx.db
      .query("oauthStates")
      .withIndex("by_state", (q) => q.eq("state", args.state))
      .first();
    if (!row) return null;
    await ctx.db.delete(row._id);
    if (row.provider !== args.provider || Date.now() - row.createdAt > STATE_TTL_MS) return null;
    return row.returnTo;
  },
});

// Swaps the code Notion sent back for the workspace's tokens.
export async function exchangeNotionCode(code: string): Promise<NotionCredentials> {
  const basic = btoa(`${process.env.NOTION_OAUTH_CLIENT_ID}:${process.env.NOTION_OAUTH_CLIENT_SECRET}`);
  const res = await fetch(`${NOTION_API}/oauth/token`, {
    method: "POST",
    headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/json" },
    body: JSON.stringify({ grant_type: "authorization_code", code, redirect_uri: callbackUrl() }),
  });
  if (!res.ok) throw new Error(`Notion token exchange failed (${res.status})`);
  const body = (await res.json()) as {
    access_token: string;
    refresh_token?: string;
    bot_id?: string;
    workspace_id?: string;
    workspace_name?: string;
  };
  return {
    name: body.workspace_name ?? "Notion",
    secret: {
      accessToken: body.access_token,
      ...(body.refresh_token ? { refreshToken: body.refresh_token } : {}),
      ...(body.bot_id ? { botId: body.bot_id } : {}),
      ...(body.workspace_id ? { workspaceId: body.workspace_id } : {}),
    },
  };
}

export const setNotionConfig = mutation({
  args: {
    rootPageId: v.optional(v.string()),
    databaseId: v.optional(v.string()),
    language: v.optional(v.string()),
    excludePages: v.optional(v.array(v.object({ id: v.string(), name: v.string() }))),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const row = await notionRow(ctx);
    if (row?.status !== "connected") throw new Error("Connect Notion first");
    await pinDeploymentToken(ctx, row);
    const { serviceKey: _serviceKey, ...fields } = args;
    const config = { ...row.config, ...fields };
    if (!config.rootPageId?.trim()) delete config.rootPageId;
    await ctx.db.patch(row._id, {
      config,
      updatedAt: Math.max(row.updatedAt + 1, Date.now()),
    });
  },
});

// Change one entry against the current list so a second open Settings tab
// cannot accidentally remove a page that was just excluded.
export const setNotionExclusion = mutation({
  args: { page: v.string(), name: v.optional(v.string()), excluded: v.boolean(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const row = await notionRow(ctx);
    if (row?.status !== "connected") throw new Error("Connect Notion first");
    const page = args.page.trim();
    const id = notionPageId(page).toLowerCase();
    const pages = row.config?.excludePages ?? [];
    const existing = excludedPage(row.config, id);
    if (args.excluded === Boolean(existing)) return;
    let excludePages;
    if (args.excluded) {
      if (!/^[a-f\d]{32}$/.test(id)) throw new Error("Paste a Notion page or database URL or ID");
      const slug = page.match(/\/([^/?#]+)-([a-f\d]{32})\/?(?:[?#].*)?$/i);
      const name = slug && slug[2].toLowerCase() === id ? decodeURIComponent(slug[1]).replace(/-/g, " ") : id;
      excludePages = [...pages, { id, name: args.name?.trim() || name }];
    } else {
      excludePages = pages.filter((p) => parseNotionPageId(p.id)?.toLowerCase() !== id);
    }
    await pinDeploymentToken(ctx, row);
    await ctx.db.patch(row._id, {
      config: { ...row.config, excludePages },
      updatedAt: Math.max(row.updatedAt + 1, Date.now()),
    });
  },
});

// A vault is a folder on the owner's machine, which only the worker can see,
// so adding one queues the worker's check and the row reads "checking" until
// it answers (setup:complete).
export const addObsidian = mutation({
  args: { vaultPath: v.string(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const vaultPath = args.vaultPath.trim();
    if (!vaultPath) throw new Error("Give the vault's folder");
    const now = Date.now();
    const name = vaultPath.replace(/\/+$/, "").split("/").pop() || vaultPath;
    const existing = (
      await ctx.db
        .query("connectors")
        .withIndex("by_type", (q) => q.eq("type", "obsidian"))
        .collect()
    ).find((r) => r.config?.vaultPath === vaultPath);
    const fields = { name, status: "checking" as const, error: undefined, updatedAt: now };
    let id = existing?._id;
    if (id) await ctx.db.patch(id, fields);
    else
      id = await ctx.db.insert("connectors", {
        type: "obsidian",
        auth: "path",
        config: { vaultPath },
        createdAt: now,
        ...fields,
      });
    await ctx.db.insert("setupRequests", {
      kind: "verify_obsidian",
      params: JSON.stringify({ connectorId: id, vaultPath }),
      status: "pending",
      createdAt: now,
      updatedAt: now,
    });
    return id;
  },
});

export async function workflowVault(ctx: MutationCtx, connectorId?: string) {
  const id = connectorId && ctx.db.normalizeId("connectors", connectorId);
  const vault = id ? await ctx.db.get(id) : null;
  if (vault?.type !== "obsidian" || vault.status !== "connected") return;
  if (vault.config?.vaultDevices) return vault;
  // Older checks kept the machine and resolved folder only on the setup request.
  // Recover that evidence once, without assuming every worker can see the path.
  const checks = ctx.db
    .query("setupRequests")
    .withIndex("by_kind_status", (q) => q.eq("kind", "verify_obsidian").eq("status", "done"))
    .order("desc");
  for await (const check of checks) {
    if (!check.params || !check.result) continue;
    let params, result;
    try {
      params = JSON.parse(check.params);
      result = JSON.parse(check.result);
    } catch {
      continue;
    }
    if (params?.connectorId !== vault._id || params.vaultPath !== vault.config?.vaultPath) continue;
    if (!check.claimedBy || !result?.isVault || typeof result.path !== "string") break;
    const config = { ...vault.config, vaultDevices: [{ machineId: check.claimedBy, path: result.path }] };
    await ctx.db.patch(vault._id, { config });
    return { ...vault, config };
  }
  return vault;
}

export const remove = mutation({
  args: { id: v.id("connectors"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const row = await ctx.db.get(args.id);
    if (row?.type === "notion") return await disconnectNotion(ctx, row);
    if (row?.type === "obsidian")
      await ctx.scheduler.runAfter(0, internal.workflows.vaultDisconnected, { connectorId: args.id });
    await ctx.db.delete(args.id);
  },
});

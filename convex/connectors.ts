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

export type ConnectorView = Omit<Doc<"connectors">, "secret"> & { hasSecret: boolean };

const view = ({ secret, ...row }: Doc<"connectors">): ConnectorView => ({ ...row, hasSecret: secret !== undefined });

export const list = query({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args): Promise<ConnectorView[]> => {
    await requireOwner(ctx, args.serviceKey);
    return (await ctx.db.query("connectors").collect()).map(view);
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

export const notionRow = (ctx: Pick<QueryCtx, "db">) =>
  ctx.db
    .query("connectors")
    .withIndex("by_type", (q) => q.eq("type", "notion"))
    .first();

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

export function excludedNotionPage(row: Doc<"connectors"> | null, page: string) {
  const exclusions = row?.config?.excludePages;
  if (!exclusions?.length) return;
  // A malformed suggestion fails when applied, without losing its whole batch.
  const key = parseNotionPageId(page)?.toLowerCase();
  if (key) return exclusions.find((p) => parseNotionPageId(p.id)?.toLowerCase() === key);
}

// The Notion token every Notion action uses: the connected workspace's, or the
// deployment's NOTION_TOKEN when Notion was set up that way.
export const notionSecret = internalQuery({
  args: { writeTo: v.optional(v.string()) },
  handler: async (ctx, { writeTo }): Promise<string | null> => {
    const row = await notionRow(ctx);
    if (writeTo !== undefined) {
      const blocked = excludedNotionPage(row, writeTo);
      if (blocked) throw new Error(`${blocked.name} is excluded from Notion writes in Settings`);
    }
    return row?.secret?.accessToken ?? null;
  },
});

// Workflow I/O requires a current connection even on installations with an
// environment token. Removing a connector must disable previously saved nodes.
export const notionConfig = internalQuery({
  args: {},
  handler: async (ctx) => {
    const row = await notionRow(ctx);
    if (row?.status !== "connected") throw new Error("Notion is not connected");
    return row.config ?? {};
  },
});

export async function notionToken(ctx: ActionCtx, writeTo?: string): Promise<string> {
  const token = (await ctx.runQuery(internal.connectors.notionSecret, { writeTo })) ?? process.env.NOTION_TOKEN;
  if (!token) throw new Error("Notion is not connected: connect it in Settings");
  return token;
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
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const fields = { ...args, status: "connected" as const, error: undefined, checkedAt: now, updatedAt: now };
    const existing = await notionRow(ctx);
    if (existing) await ctx.db.patch(existing._id, fields);
    else await ctx.db.insert("connectors", { type: "notion", createdAt: now, ...fields });
  },
});

export const hasEnvNotion = query({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    return Boolean(process.env.NOTION_TOKEN);
  },
});

export const adoptEnvNotion = mutation({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    if (!process.env.NOTION_TOKEN) return null;
    const existing = await notionRow(ctx);
    if (existing && existing.status !== "disconnected") return null;
    const now = Date.now();
    if (existing) {
      await ctx.db.patch(existing._id, { auth: "env", status: "connected", updatedAt: now });
      return existing._id;
    }
    return await ctx.db.insert("connectors", {
      type: "notion",
      name: "Notion",
      auth: "env",
      status: "connected",
      createdAt: now,
      updatedAt: now,
    });
  },
});

// An internal integration's token, pasted in Settings. Notion is asked who the
// token is before it is kept, so a typo fails here and not at the first edit.
export const connectNotionToken = action({
  args: { token: v.string(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ name: string }> => {
    await requireOwner(ctx, args.serviceKey);
    const token = args.token.trim();
    const res = await fetch(`${NOTION_API}/users/me`, {
      headers: { Authorization: `Bearer ${token}`, "Notion-Version": NOTION_VERSION },
    });
    if (!res.ok) throw new Error(`Notion did not accept this token (${res.status})`);
    const me = (await res.json()) as { name?: string; bot?: { workspace_name?: string } };
    const name = me.bot?.workspace_name ?? me.name ?? "Notion";
    await ctx.runMutation(internal.connectors.saveNotion, { name, auth: "token", secret: { accessToken: token } });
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
    if (back.protocol !== "https:" && back.protocol !== "http:") throw new Error("returnTo must be a web address");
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
export async function exchangeNotionCode(code: string): Promise<{
  name: string;
  secret: { accessToken: string; refreshToken?: string; botId?: string; workspaceId?: string };
}> {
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
    excludePages: v.optional(v.array(v.object({ id: v.string(), name: v.string() }))),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const row = await notionRow(ctx);
    if (row?.status !== "connected") throw new Error("Connect Notion first");
    const { serviceKey: _serviceKey, ...fields } = args;
    await ctx.db.patch(row._id, { config: { ...row.config, ...fields }, updatedAt: Date.now() });
  },
});

// Change one entry against the current list so a second open Settings tab
// cannot accidentally remove a page that was just excluded.
export const setNotionExclusion = mutation({
  args: { page: v.string(), excluded: v.boolean(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const row = await notionRow(ctx);
    if (row?.status !== "connected") throw new Error("Connect Notion first");
    const page = args.page.trim();
    const id = notionPageId(page).toLowerCase();
    const pages = row.config?.excludePages ?? [];
    const existing = excludedNotionPage(row, id);
    if (args.excluded === Boolean(existing)) return;
    let excludePages;
    if (args.excluded) {
      if (!/^[a-f\d]{32}$/.test(id)) throw new Error("Paste a Notion page or database URL or ID");
      const slug = page.match(/\/([^/?#]+)-([a-f\d]{32})\/?(?:[?#].*)?$/i);
      const name = slug && slug[2].toLowerCase() === id ? decodeURIComponent(slug[1]).replace(/-/g, " ") : id;
      excludePages = [...pages, { id, name }];
    } else {
      excludePages = pages.filter((p) => parseNotionPageId(p.id)?.toLowerCase() !== id);
    }
    await ctx.db.patch(row._id, { config: { ...row.config, excludePages }, updatedAt: Date.now() });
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
    if (row?.type === "notion" && row.config?.excludePages?.length) {
      // The deployment token can still write while the workspace is disconnected.
      await ctx.db.replace(row._id, {
        type: "notion",
        name: "Notion",
        auth: "none",
        status: "disconnected",
        config: { excludePages: row.config.excludePages },
        createdAt: row.createdAt,
        updatedAt: Date.now(),
      });
      return;
    }
    if (row?.type === "obsidian")
      await ctx.scheduler.runAfter(0, internal.workflows.vaultDisconnected, { connectorId: args.id });
    await ctx.db.delete(args.id);
  },
});

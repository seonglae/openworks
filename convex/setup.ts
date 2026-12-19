// Setup request queue. UI inserts pending rows for installs / verifies;
// worker.mts claims, shell-execs, completes. Mirrors the mailboxRequests
// pattern. Both the queue and its results are owner-only.

import { v } from "convex/values";
import { internal } from "./_generated/api";
import { isClaimExpired, isCurrentBoot, readClaimOwners, type ClaimOwners } from "./lib/claimLease";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { requireOwner } from "./auth";
import { defaultTabs } from "./settings";

const KIND = v.union(
  v.literal("install_gh"),
  v.literal("verify_gh"),
  v.literal("oauth_gh"),
  v.literal("install_gws"),
  v.literal("verify_gws"),
  v.literal("verify_obsidian"),
);

export const request = mutation({
  args: { kind: KIND, params: v.optional(v.string()), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const now = Date.now();
    const id = await ctx.db.insert("setupRequests", {
      kind: args.kind,
      params: args.params,
      status: "pending",
      createdAt: now,
      updatedAt: now,
    });
    return { id };
  },
});

async function nextRequest(ctx: QueryCtx, owners: ClaimOwners) {
  const pending = await ctx.db
    .query("setupRequests")
    .withIndex("by_status", (q) => q.eq("status", "pending"))
    .first();
  if (pending) return pending;
  const running = ctx.db.query("setupRequests").withIndex("by_status", (q) => q.eq("status", "running"));
  for await (const row of running) if (isClaimExpired(row, owners)) return row;
  return null;
}

const worker = {
  machineId: v.optional(v.string()),
  bootId: v.optional(v.string()),
  serviceKey: v.optional(v.string()),
};

// Also wake the watcher when a restart or expired heartbeat makes a check recoverable.
export const ready = query({
  args: worker,
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const owners = await readClaimOwners(ctx, "worker");
    if (!isCurrentBoot(args, owners)) return null;
    return (await nextRequest(ctx, owners))?._id ?? null;
  },
});

export const claim = mutation({
  args: worker,
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const owners = await readClaimOwners(ctx, "worker");
    if ((args.machineId !== undefined || args.bootId !== undefined) && !isCurrentBoot(args, owners)) return null;
    const next = await nextRequest(ctx, owners);
    if (!next) return null;
    const now = Date.now();
    await ctx.db.patch(next._id, {
      status: "running",
      claimedAt: now,
      claimedBy: args.machineId,
      claimBoot: args.bootId,
      updatedAt: now,
    });
    return next;
  },
});

// Worker writes intermediate progress for long-running flows (OAuth device
// code, polling state). Status stays "running" — only `complete` flips to
// done/error.
export const setProgress = mutation({
  args: {
    id: v.id("setupRequests"),
    ...worker,
    result: v.optional(v.string()),
    stdout: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const row = await ctx.db.get(args.id);
    if (row?.status !== "running" || row.claimedBy !== args.machineId || row.claimBoot !== args.bootId) return;
    if (row.claimedBy !== undefined && !isCurrentBoot(args, await readClaimOwners(ctx, "worker"))) return;
    await ctx.db.patch(args.id, {
      ...(args.result !== undefined ? { result: args.result } : {}),
      ...(args.stdout !== undefined ? { stdout: args.stdout } : {}),
      updatedAt: Date.now(),
    });
  },
});

export const complete = mutation({
  args: {
    id: v.id("setupRequests"),
    ...worker,
    status: v.union(v.literal("done"), v.literal("error")),
    result: v.optional(v.string()),
    stdout: v.optional(v.string()),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const row = await ctx.db.get(args.id);
    if (!row) return;
    // A stale check must not register its path on the machine that took over.
    if (row.claimedBy !== args.machineId || row.claimBoot !== args.bootId) return;
    if (row.status === "done" || row.status === "error") return;
    if (row.claimedBy !== undefined && !isCurrentBoot(args, await readClaimOwners(ctx, "worker"))) return;
    await ctx.db.patch(args.id, {
      status: args.status,
      result: args.result,
      stdout: args.stdout,
      error: args.error,
      updatedAt: Date.now(),
    });
    // A vault check answers its connector row either way: a worker that
    // could not run it leaves the row in error rather than checking forever.
    if (row.kind === "verify_obsidian") {
      const params = row.params ? safeJSON(row.params) : null;
      const id = params?.connectorId ? ctx.db.normalizeId("connectors", params.connectorId) : null;
      const result = args.result ? safeJSON(args.result) : null;
      const ok = args.status === "done" && Boolean(result?.isVault);
      const vault = id && (await ctx.db.get(id));
      if (vault?.type === "obsidian" && vault.config?.vaultPath === params.vaultPath) {
        const vaultDevices = (vault.config?.vaultDevices ?? []).filter((d) => d.machineId !== row.claimedBy);
        if (ok && row.claimedBy && typeof result.path === "string")
          vaultDevices.push({ machineId: row.claimedBy, path: result.path });
        const connected = ok || vaultDevices.length > 0;
        if (!connected && vault.config?.vaultDevices?.length)
          await ctx.scheduler.runAfter(0, internal.workflows.vaultDisconnected, { connectorId: vault._id });
        await ctx.db.patch(vault._id, {
          config: { ...vault.config, vaultDevices },
          status: connected ? "connected" : "error",
          error: connected ? undefined : (args.error ?? result?.reason ?? "not an Obsidian vault"),
          checkedAt: Date.now(),
          updatedAt: Date.now(),
        });
      }
    }
    // On successful verify, mirror status into appSettings so the UI can
    // render badges without polling setupRequests per tab.
    if (args.status === "done") {
      const settings = await ctx.db
        .query("appSettings")
        .withIndex("by_slug", (q) => q.eq("slug", "default"))
        .first();
      const result = args.result ? safeJSON(args.result) : null;
      if ((row.kind === "verify_gh" || row.kind === "oauth_gh") && result) {
        const patch = {
          github: {
            ...(settings?.github ?? {}),
            username: result.username ?? settings?.github?.username,
            loggedIn: Boolean(result.loggedIn),
            lastVerifiedAt: Date.now(),
          },
          updatedAt: Date.now(),
        };
        if (settings) await ctx.db.patch(settings._id, patch);
        else
          await ctx.db.insert("appSettings", {
            slug: "default",
            tabs: defaultTabs(),
            ...patch,
          });
      }
      if (row.kind === "verify_gws" && result) {
        const patch = {
          google: {
            ...(settings?.google ?? {}),
            account: result.account ?? settings?.google?.account,
            loggedIn: Boolean(result.loggedIn),
            lastVerifiedAt: Date.now(),
          },
          updatedAt: Date.now(),
        };
        if (settings) await ctx.db.patch(settings._id, patch);
      }
    }
  },
});

export const getRequest = query({
  args: { id: v.id("setupRequests"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    return await ctx.db.get(args.id);
  },
});

export const listByStatus = query({
  args: {
    status: v.optional(v.union(v.literal("pending"), v.literal("running"), v.literal("done"), v.literal("error"))),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    if (!args.status) return await ctx.db.query("setupRequests").order("desc").take(50);
    return await ctx.db
      .query("setupRequests")
      .withIndex("by_status", (q) => q.eq("status", args.status!))
      .order("desc")
      .take(50);
  },
});

// Latest result per kind — UI shows badge based on this without scanning
// the whole queue.
export const latestByKind = query({
  args: { kind: KIND, serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const all = await ctx.db
      .query("setupRequests")
      .withIndex("by_kind_status", (q) => q.eq("kind", args.kind))
      .collect();
    if (all.length === 0) return null;
    all.sort((a, b) => b.updatedAt - a.updatedAt);
    return all[0];
  },
});

function safeJSON(s: string): any {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

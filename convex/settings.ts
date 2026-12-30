// Deployment-level singleton settings. No auth — self-hosted OSS, one
// deployment per user. UI calls `get` to render; mutations upsert the
// single "default" row.

import { afterNewsletterCursor, asUiLanguage, normalizeNewsletterSender } from "@openworks/domain";
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { requireOwner } from "./auth";

const DEFAULT_SLUG = "default";

const TAB_KEYS = [
  "feed",
  "newsletter",
  "paper",
  "article",
  "pr",
  "research",
  "plan",
  "diet",
  "vocab",
  "insights",
  "workflows",
  "usage",
] as const;
type TabKey = (typeof TAB_KEYS)[number];
const IPHONE_TAB_KEYS = new Set<string>(TAB_KEYS.filter((key) => key !== "workflows"));

// Canonical default tab set (all tabs enabled). Any code path that seeds an
// appSettings row must use this so new tabs never get dropped on first write.
export function defaultTabs(): { key: TabKey; enabled: boolean }[] {
  return TAB_KEYS.map((key) => ({ key, enabled: true }));
}

function tabSettings(row: Doc<"appSettings">) {
  const missing = new Set<string>(TAB_KEYS);
  const tabs = row.tabs.filter(({ key }) => missing.delete(key));
  // Feed and Usage were visible even on deployments without saved switches.
  for (const key of missing) tabs.push({ key, enabled: key === "feed" || key === "usage" });
  const iphoneHiddenTabs =
    row.iphoneHiddenTabs ?? tabs.filter((tab) => !tab.enabled && IPHONE_TAB_KEYS.has(tab.key)).map((tab) => tab.key);
  return { tabs, iphoneHiddenTabs };
}

// Typed ctx rather than `{ db: any }`: this row's shape is what `get` returns,
// so an `any` here erased the type of `settings.tabs` all the way out to the
// browser and cost about fifteen implicit-any errors in the UI.
async function getOrInit(ctx: QueryCtx) {
  const existing = await ctx.db
    .query("appSettings")
    .withIndex("by_slug", (q) => q.eq("slug", DEFAULT_SLUG))
    .first();
  return existing;
}

// Diagnostic: returns ONLY the calling identity (Clerk subject / email / name)
// so the owner can confirm what their JWT carries before locking the gate to an
// email or subject. Reveals nothing but the caller's own identity to themselves,
// so it is intentionally ungated. Accepts an optional serviceKey purely so the
// local dev client (which injects it everywhere) does not trip validation.
export const whoami = query({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    const ownerEmail = process.env.OPENWORKS_OWNER_EMAIL;
    const ownerId = process.env.OPENWORKS_OWNER_USER_ID;
    if (!identity) return { authenticated: false };
    const isOwner =
      (ownerEmail != null && identity.email === ownerEmail) || (ownerId != null && identity.subject === ownerId);
    // Only ever return the CALLER's own identity (never the configured owner
    // value), so this diagnostic leaks nothing about who the owner is.
    return {
      authenticated: true,
      subject: identity.subject,
      email: identity.email ?? null,
      name: identity.name ?? null,
      isOwner,
    };
  },
});

export const get = query({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const row = await getOrInit(ctx);
    if (row) {
      return {
        ...row,
        language: row.language ?? "en",
        uiLanguage: asUiLanguage(row.uiLanguage),
        newsletterIntake: row.newsletterIntake ?? [],
        ...tabSettings(row),
      };
    }
    // Inline default so the UI never sees null while it waits for first write.
    // Carries the same optional integration keys as the stored row: without
    // them the two branches are different shapes, and callers reading
    // `settings.notion` before the first write do not typecheck.
    return {
      _id: null,
      slug: DEFAULT_SLUG,
      language: "en",
      uiLanguage: "en" as const,
      tabs: defaultTabs(),
      iphoneHiddenTabs: [],
      updatedAt: 0,
      github: undefined,
      google: undefined,
      newsletterIntake: [],
      onboarding: undefined,
    };
  },
});

export const setLanguage = mutation({
  args: { language: v.string(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const existing = await getOrInit(ctx);
    if (existing) {
      await ctx.db.patch(existing._id, { language: args.language, updatedAt: Date.now() });
      return existing._id;
    }
    return await ctx.db.insert("appSettings", {
      slug: DEFAULT_SLUG,
      language: args.language,
      tabs: defaultTabs(),
      updatedAt: Date.now(),
    });
  },
});

export const setUiLanguage = mutation({
  args: { uiLanguage: v.union(v.literal("ko"), v.literal("en")), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const existing = await getOrInit(ctx);
    if (existing) {
      await ctx.db.patch(existing._id, { uiLanguage: args.uiLanguage, updatedAt: Date.now() });
      return existing._id;
    }
    return await ctx.db.insert("appSettings", {
      slug: DEFAULT_SLUG,
      uiLanguage: args.uiLanguage,
      tabs: defaultTabs(),
      updatedAt: Date.now(),
    });
  },
});

export const setTabs = mutation({
  args: {
    tabs: v.array(v.object({ key: v.string(), enabled: v.boolean() })),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    // Validate keys — silently drop unknowns rather than reject the call, so
    // a stale client can't brick the settings row.
    const sanitized = args.tabs.filter((t) => (TAB_KEYS as readonly string[]).includes(t.key));
    const existing = await getOrInit(ctx);
    if (existing) {
      // Freeze the old shared choices before the first web edit replaces them.
      const phone =
        existing.iphoneHiddenTabs === undefined ? { iphoneHiddenTabs: tabSettings(existing).iphoneHiddenTabs } : {};
      await ctx.db.patch(existing._id, { tabs: sanitized, ...phone, updatedAt: Date.now() });
      return existing._id;
    }
    return await ctx.db.insert("appSettings", {
      slug: DEFAULT_SLUG,
      tabs: sanitized.length > 0 ? sanitized : defaultTabs(),
      iphoneHiddenTabs: [],
      updatedAt: Date.now(),
    });
  },
});

export const setIphoneTab = mutation({
  args: { key: v.string(), enabled: v.boolean(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    if (!IPHONE_TAB_KEYS.has(args.key)) throw new Error("Unknown iPhone tab");
    const existing = await getOrInit(ctx);
    const hidden = new Set(existing ? tabSettings(existing).iphoneHiddenTabs : []);
    if (args.enabled) hidden.delete(args.key);
    else hidden.add(args.key);
    const patch = { iphoneHiddenTabs: [...hidden], updatedAt: Date.now() };
    if (existing) {
      await ctx.db.patch(existing._id, patch);
      return existing._id;
    }
    return await ctx.db.insert("appSettings", { slug: DEFAULT_SLUG, tabs: defaultTabs(), ...patch });
  },
});

export const setGithub = mutation({
  args: {
    username: v.optional(v.string()),
    // The PR search scope. Schema and resolveOrgs have both expected this field
    // from the start, but no mutation accepted it, so nothing could ever write
    // it: the settings form saved to `username` instead, and gh-verify then
    // overwrote that with the logged-in account. The scope was empty on every
    // deployment, always.
    orgs: v.optional(v.string()),
    loggedIn: v.optional(v.boolean()),
    lastVerifiedAt: v.optional(v.number()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const existing = await getOrInit(ctx);
    const { serviceKey: _serviceKey, ...fields } = args;
    const patch = { github: { ...(existing?.github ?? {}), ...fields }, updatedAt: Date.now() };
    if (existing) {
      await ctx.db.patch(existing._id, patch);
      return existing._id;
    }
    return await ctx.db.insert("appSettings", {
      slug: DEFAULT_SLUG,
      tabs: defaultTabs(),
      ...patch,
    });
  },
});

export const setGoogle = mutation({
  args: {
    account: v.optional(v.string()),
    loggedIn: v.optional(v.boolean()),
    lastVerifiedAt: v.optional(v.number()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const existing = await getOrInit(ctx);
    const { serviceKey: _serviceKey, ...fields } = args;
    const patch = { google: { ...(existing?.google ?? {}), ...fields }, updatedAt: Date.now() };
    if (existing) {
      await ctx.db.patch(existing._id, patch);
      return existing._id;
    }
    return await ctx.db.insert("appSettings", {
      slug: DEFAULT_SLUG,
      tabs: defaultTabs(),
      ...patch,
    });
  },
});

// Edit one address at a time so a settings screen cannot overwrite progress
// made by a worker or a change from another device.
export const setNewsletterSender = mutation({
  args: { sender: v.string(), enabled: v.boolean(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const sender = normalizeNewsletterSender(args.sender);
    if (!sender) throw new Error("Enter one email address without a display name.");
    const row = await getOrInit(ctx);
    const current = row?.newsletterIntake ?? [];
    if (current.some((entry) => entry.sender === sender) === args.enabled) return;
    const now = Date.now();
    const newsletterIntake = args.enabled
      ? [...current, { sender, since: now }]
      : current.filter((entry) => entry.sender !== sender);
    const patch = { newsletterIntake, updatedAt: now };
    if (row) await ctx.db.patch(row._id, patch);
    else await ctx.db.insert("appSettings", { slug: DEFAULT_SLUG, tabs: defaultTabs(), ...patch });
  },
});

export const advanceNewsletterIntake = mutation({
  args: {
    sender: v.string(),
    since: v.number(),
    id: v.string(),
    defer: v.optional(v.boolean()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const row = await getOrInit(ctx);
    const cursor = row?.newsletterIntake?.find((entry) => entry.sender === args.sender);
    if (!row?.newsletterIntake || !cursor || !afterNewsletterCursor(cursor, args.since, args.id)) return;
    const now = Date.now();
    // Share a failed check across restarts and computers without skipping it.
    const next = args.defer
      ? { ...cursor, retry: { id: args.id, until: now + 60 * 60_000 } }
      : { sender: args.sender, since: args.since, lastId: args.id };
    await ctx.db.patch(row._id, {
      newsletterIntake: row.newsletterIntake.map((entry) => (entry === cursor ? next : entry)),
      updatedAt: now,
    });
  },
});

// The onboarding's answers as it goes, so a sign-in that leaves the page for
// Notion and comes back resumes where it was. `done` closes it.
export const saveOnboarding = mutation({
  args: {
    inputs: v.array(v.string()),
    outputs: v.array(v.string()),
    done: v.optional(v.boolean()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const existing = await getOrInit(ctx);
    const onboarding = {
      inputs: args.inputs,
      outputs: args.outputs,
      ...(args.done ? { doneAt: Date.now() } : {}),
    };
    if (existing) {
      await ctx.db.patch(existing._id, { onboarding, updatedAt: Date.now() });
      return existing._id;
    }
    return await ctx.db.insert("appSettings", {
      slug: DEFAULT_SLUG,
      tabs: defaultTabs(),
      onboarding,
      updatedAt: Date.now(),
    });
  },
});

// Settings' "Run onboarding again": keeps the answers, opens it again.
export const reopenOnboarding = mutation({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const existing = await getOrInit(ctx);
    if (!existing) return;
    const { inputs = [], outputs = [] } = existing.onboarding ?? {};
    await ctx.db.patch(existing._id, { onboarding: { inputs, outputs }, updatedAt: Date.now() });
  },
});

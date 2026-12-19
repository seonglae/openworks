import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { requireOwner } from "./auth.ts";

export const heartbeat = mutation({
  args: {
    machineId: v.string(),
    bootId: v.string(),
    process: v.optional(v.string()),
    providers: v.optional(
      v.array(
        v.object({
          name: v.string(),
          ready: v.boolean(),
          reason: v.optional(v.string()),
          until: v.optional(v.number()),
        }),
      ),
    ),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const { serviceKey: _serviceKey, ...device } = args;
    const devices = await ctx.db
      .query("workerDevices")
      .withIndex("by_machineId", (q) => q.eq("machineId", device.machineId))
      .collect();
    const existing = devices.find((row) => (row.process ?? "worker") === (device.process ?? "worker"));
    const seenAt = Date.now();
    if (existing) {
      // A boot that reports no providers must not inherit its predecessor's readiness.
      await ctx.db.patch(existing._id, { ...device, providers: device.providers, seenAt });
      return existing._id;
    }
    return await ctx.db.insert("workerDevices", { ...device, seenAt });
  },
});

export const list = query({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    return await ctx.db.query("workerDevices").collect();
  },
});

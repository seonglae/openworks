import { v } from "convex/values";
import type { Doc } from "../_generated/dataModel.ts";
import type { QueryCtx } from "../_generated/server.ts";

export const STALE_RUN_MS = 30 * 60_000;
export const HEARTBEAT_FRESH_MS = 3 * 60_000;

type ClaimedRow = {
  claimedBy?: string;
  claimBoot?: string;
  claimedAt?: number;
  startedAt?: number;
  createdAt?: number;
  updatedAt?: number;
};
type Caller = { machineId?: string; bootId?: string };
export type ClaimOwners = { now: number; owners: Map<string, Doc<"workerDevices">> };

export async function readClaimOwners(
  ctx: Pick<QueryCtx, "db">,
  process: "worker" | "agent-worker",
  now = Date.now(),
): Promise<ClaimOwners> {
  const devices = await ctx.db.query("workerDevices").collect();
  return {
    now,
    owners: new Map(
      devices.filter((device) => (device.process ?? "worker") === process).map((device) => [device.machineId, device]),
    ),
  };
}

// The latest heartbeat is authoritative. A delayed request from an earlier
// boot must never invalidate a replacement process on the same device.
export function isCurrentBoot({ machineId, bootId }: Caller, { owners, now }: ClaimOwners): boolean {
  if (!machineId || !bootId) return false;
  const owner = owners.get(machineId);
  return owner?.bootId === bootId && now - owner.seenAt <= HEARTBEAT_FRESH_MS;
}

export function isClaimExpired(row: ClaimedRow, owners: ClaimOwners): boolean {
  if (row.claimedBy !== undefined) return !isCurrentBoot({ machineId: row.claimedBy, bootId: row.claimBoot }, owners);
  // Retain a time limit for legacy rows with no recorded owner.
  return (row.claimedAt ?? row.startedAt ?? row.updatedAt ?? row.createdAt ?? owners.now) <= owners.now - STALE_RUN_MS;
}

export const ownerArgs = { machineId: v.optional(v.string()), bootId: v.optional(v.string()) };
export const unclaimed = { claimedBy: undefined, claimBoot: undefined, claimedAt: undefined };
export const resetJobFields = { ...unclaimed, failedOn: undefined, error: undefined };

export function claimFields(caller: Caller, claimedAt = Date.now()) {
  return { claimedBy: caller.machineId, claimBoot: caller.bootId, claimedAt };
}

export function canClaim(
  row: ClaimedRow & { status: string },
  caller: Caller,
  owners: ClaimOwners,
  active = "running",
) {
  if ((caller.machineId !== undefined || caller.bootId !== undefined) && !isCurrentBoot(caller, owners)) return false;
  return row.status === "pending" || (row.status === active && isClaimExpired(row, owners));
}

export async function ownsClaim(
  ctx: Pick<QueryCtx, "db">,
  row: ClaimedRow,
  caller: Caller,
  process: "worker" | "agent-worker" = "worker",
) {
  if (row.claimedBy !== caller.machineId || row.claimBoot !== caller.bootId) return false;
  return row.claimedBy === undefined || isCurrentBoot(caller, await readClaimOwners(ctx, process));
}

export async function firstExpired<T extends ClaimedRow>(rows: AsyncIterable<T>, owners: ClaimOwners) {
  for await (const row of rows) if (isClaimExpired(row, owners)) return row;
  return null;
}

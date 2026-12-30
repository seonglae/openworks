// @vitest-environment node
// The sender needs node's crypto and http2, which the edge runtime lacks.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import webpush from "web-push";
import { api, internal } from "../_generated/api";
import { auth, withConvex } from "./harness.setup";

const notice = { title: "Title", body: "Body", url: "/" };
const APNS = ["APNS_KEY_ID", "APNS_TEAM_ID", "APNS_AUTH_KEY"];
const VAPID = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"];

beforeEach(() => {
  for (const name of [...APNS, ...VAPID]) vi.stubEnv(name, undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("reaches the phones of a deployment that never set up browser notifications", async () => {
  const t = withConvex();
  for (const name of APNS) vi.stubEnv(name, "set");
  expect(await t.action(internal.pushNode.broadcast, notice)).toEqual({ sent: 0, failed: 0, apns: [] });
});

it("reaches browsers without a key from Apple", async () => {
  const t = withConvex();
  const { publicKey, privateKey } = webpush.generateVAPIDKeys();
  vi.stubEnv("VAPID_PUBLIC_KEY", publicKey);
  vi.stubEnv("VAPID_PRIVATE_KEY", privateKey);
  vi.stubEnv("VAPID_SUBJECT", "mailto:owner@example.com");
  const endpoint = "https://push.example.com/1";
  await t.run((ctx) =>
    ctx.db.insert("pushSubscriptions", { endpoint, keys: { p256dh: "a", auth: "b" }, createdAt: 1 }),
  );
  const deliver = vi.spyOn(webpush, "sendNotification").mockResolvedValue({ statusCode: 201, body: "", headers: {} });
  expect(await t.action(api.push.sendTest, auth)).toEqual({ sent: 1, failed: 0, apns: [] });
  expect(deliver.mock.calls[0][0].endpoint).toBe(endpoint);
  expect(JSON.parse(String(deliver.mock.calls[0][1])).body).toEqual(
    "Notifications are on. Recommended reads will appear here.",
  );
});

it("names both sets of keys when it has neither", async () => {
  await expect(withConvex().action(internal.pushNode.broadcast, notice)).rejects.toThrow(
    /VAPID_PUBLIC_KEY.*APNS_KEY_ID/,
  );
});

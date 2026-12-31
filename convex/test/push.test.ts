// @vitest-environment node
// The sender needs node's crypto and http2, which the edge runtime lacks.
import { EventEmitter } from "node:events";
import http2 from "node:http2";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import webpush from "web-push";
import { api, internal } from "../_generated/api";
import { auth, connectTestNotion, withConvex } from "./harness.setup";

vi.mock("../apnsToken", () => ({ providerToken: () => "test-token" }));

const notice = { title: "Title", body: "Body", url: "/" };
const APNS = ["APNS_KEY_ID", "APNS_TEAM_ID", "APNS_AUTH_KEY"];
const VAPID = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"];

beforeEach(() => {
  for (const name of [...APNS, ...VAPID]) vi.stubEnv(name, undefined);
});
afterEach(() => {
  vi.useRealTimers();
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
    "Notifications are on. Recommended reads and suggested edits will appear here.",
  );
});

it("delivers a group once to each subscribed browser and iPhone", async () => {
  vi.useFakeTimers();
  for (const name of [...APNS, ...VAPID]) vi.stubEnv(name, "set");
  vi.spyOn(webpush, "setVapidDetails").mockImplementation(() => {});
  const web = vi.spyOn(webpush, "sendNotification").mockResolvedValue({ statusCode: 201, body: "", headers: {} });
  const alerts: unknown[] = [];
  vi.spyOn(http2, "connect").mockReturnValue({
    request() {
      const stream = new EventEmitter();
      return Object.assign(stream, {
        setEncoding() {},
        end(data: string) {
          alerts.push(JSON.parse(data));
          stream.emit("response", { ":status": 200 });
          stream.emit("end");
        },
      });
    },
    close() {},
  } as unknown as http2.ClientHttp2Session);

  const t = withConvex();
  await t.mutation(api.push.subscribe, {
    ...auth,
    endpoint: "https://push.example.com/2",
    keys: { p256dh: "a", auth: "b" },
  });
  await t.mutation(api.push.registerDevice, { ...auth, token: "phone", environment: "sandbox", bundleId: "test.app" });
  await connectTestNotion(t);
  const create = (title: string) => t.mutation(api.jobs.create, { ...auth, title, url: "", status: "suggesting" });
  const first = await create("Issue 1");
  const second = await create("Issue 2");
  const suggest = (jobId: typeof first) =>
    t.mutation(api.suggestions.addBatch, {
      ...auth,
      jobId,
      suggestions: [
        {
          summaryIndex: 0,
          topic: "Topic",
          pageName: "Notes",
          pageId: "page",
          pageUrl: "",
          action: "append",
          content: "Idea",
        },
      ],
    });
  await suggest(first);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(web).not.toHaveBeenCalled();
  expect(alerts).toEqual([]);
  await suggest(second);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const alert = { title: "2 suggestions ready", body: "Issue 1 · Issue 2" };
  expect(web).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(web.mock.calls[0][1]))).toEqual({ ...alert, url: "/" });
  expect(alerts).toEqual([{ aps: { alert, sound: "default" }, url: "/" }]);
});

it("names both sets of keys when it has neither", async () => {
  await expect(withConvex().action(internal.pushNode.broadcast, notice)).rejects.toThrow(
    /VAPID_PUBLIC_KEY.*APNS_KEY_ID/,
  );
});

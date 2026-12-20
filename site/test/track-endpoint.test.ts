import { beforeEach, describe, expect, it, vi } from "vitest";
import { onRequest, type Env } from "../functions/api/track";
import { getFunctionName } from "convex/server";
import { api } from "../convex/_generated/api";

const { mutation, client } = vi.hoisted(() => ({ mutation: vi.fn(), client: vi.fn() }));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    constructor(...args: unknown[]) {
      client(...args);
    }
    mutation = mutation;
  },
}));

const origin = "https://example.org";
const endpoint = new URL("/api/track", origin);
const environment = (): Env => ({ CONVEX_URL: crypto.randomUUID(), INGEST_KEY: crypto.randomUUID() });
function context() {
  const tasks: Promise<unknown>[] = [];
  return {
    tasks,
    waitUntil: vi.fn((task: Promise<unknown>) => {
      tasks.push(task);
    }),
  };
}

let env = environment();
async function post(body: unknown, headers: Record<string, string> = {}, cf: Record<string, unknown> = {}) {
  let encoded = JSON.stringify(body);
  if (typeof body === "string") {
    encoded = body;
  }
  const request = Object.assign(
    new Request(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", origin, ...headers },
      body: encoded,
    }),
    { cf },
  );
  const ctx = context();
  const response = await onRequest({ request, env, waitUntil: ctx.waitUntil });
  await Promise.all(ctx.tasks);
  return response;
}
const validBody = {
  articleId: "/docs/agents",
  sessionId: crypto.randomUUID(),
  visitorId: crypto.randomUUID(),
  events: [{ type: "pageview", ts: Date.now(), meta: { device: "desktop" } }],
};
describe("POST /api/track", () => {
  beforeEach(() => {
    mutation.mockReset();
    env = environment();
  });
  it("forwards Cloudflare geo and ignores unrelated request.cf properties", async () => {
    const response = await post(
      validBody,
      {},
      {
        country: "KR",
        region: "Seoul",
        city: "Seoul",
        asn: 1234,
        asOrganization: "Example ISP",
        colo: "ICN",
        timezone: "Asia/Seoul",
        tlsCipher: "not recorded",
      },
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe("");
    expect(mutation).toHaveBeenCalledTimes(1);
    expect(client).toHaveBeenCalledWith(env.CONVEX_URL, { logger: false });
    expect(getFunctionName(mutation.mock.calls[0][0])).toBe(getFunctionName(api.events.ingest));
    const args = mutation.mock.calls[0][1];
    expect(args).toMatchObject({
      ingestKey: env.INGEST_KEY,
      articleId: "/docs/agents",
      country: "KR",
      region: "Seoul",
      asn: 1234,
      asOrganization: "Example ISP",
      colo: "ICN",
      timezone: "Asia/Seoul",
      city: "Seoul",
    });
    expect(args.events).toHaveLength(1);
    expect(args.tlsCipher).toBeUndefined();
  });
  it("keeps Cloudflare Unicode city names without header decoding", async () => {
    await post(validBody, {}, { city: "São Paulo" });
    expect(mutation.mock.calls[0][1].city).toBe("São Paulo");
  });
  it("drops events for articles that are not tracked", async () => {
    const response = await post({ ...validBody, articleId: "../outside" });
    expect(response.status).toBe(204);
    expect(mutation).not.toHaveBeenCalled();
  });
  it("drops unknown event types and future timestamps", async () => {
    await post({
      ...validBody,
      events: [
        { type: "pageview", ts: Date.now() },
        { type: "exfiltrate", ts: Date.now() },
        { type: "scroll", ts: Date.now() + 3600000 },
      ],
    });
    expect(mutation.mock.calls[0][1].events).toHaveLength(1);
  });
  it("caps the batch at the tracker limit of 40 events", async () => {
    const ts = Date.now();
    await post({ ...validBody, events: Array.from({ length: 150 }, () => ({ type: "scroll", ts })) });
    expect(mutation.mock.calls[0][1].events).toHaveLength(40);
  });
  it("rejects an oversize body without parsing it", async () => {
    const response = await post({ ...validBody, pad: "x".repeat(70000) });
    expect(response.status).toBe(204);
    expect(mutation).not.toHaveBeenCalled();
  });
  it.each(["INGEST_KEY", "CONVEX_URL"] as const)("stays quiet when %s is unset", async (key) => {
    env[key] = undefined;
    const response = await post(validBody);
    expect(response.status).toBe(204);
    expect(mutation).not.toHaveBeenCalled();
  });
  it("never surfaces a backend failure to the reader", async () => {
    mutation.mockRejectedValueOnce(new Error("convex down"));
    const response = await post(validBody);
    expect(response.status).toBe(204);
  });
  it("ignores malformed JSON", async () => {
    const response = await post("{not json");
    expect(response.status).toBe(204);
    expect(mutation).not.toHaveBeenCalled();
  });
  it("forwards engaged time so a session without an exit still records one", async () => {
    await post({ ...validBody, activeMs: 42000 });
    expect(mutation.mock.calls[0][1]).toMatchObject({ activeMs: 42000 });
  });
  it.each([
    ["a forged hour count", 99999999, 4 * 60 * 60 * 1000],
    ["a negative value", -5000, 0],
    ["a non-number", "lots", 0],
    ["an absent field", undefined, 0],
  ])("clamps %s", async (_label, sent, expected) => {
    await post({ ...validBody, activeMs: sent });
    expect(mutation.mock.calls[0][1]).toMatchObject({ activeMs: expected });
  });
  it.each<Record<string, string>>([
    { origin: "https://attacker.example" },
    { origin: "null" },
    { origin: "" },
    { "sec-fetch-site": "cross-site" },
    { "sec-gpc": "1" },
    { "content-type": "text/plain" },
    { "content-length": "1000000" },
  ])("refuses untrusted request headers %j", async (headers) => {
    expect((await post(validBody, headers)).status).toBe(204);
    expect(mutation).not.toHaveBeenCalled();
  });
  it("measures UTF-8 bytes rather than UTF-16 string length", async () => {
    await post({ ...validBody, padding: "한".repeat(23000) });
    expect(mutation).not.toHaveBeenCalled();
  });
  it("cancels an oversized stream without consuming the rest", async () => {
    const cancel = vi.fn();
    let chunks = 0;
    const init = {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: new ReadableStream({
        pull(controller) {
          chunks++;
          controller.enqueue(new Uint8Array(40000));
        },
        cancel,
      }),
      duplex: "half",
    };
    const request = new Request(endpoint, init);
    expect((await onRequest({ request, env, ...context() })).status).toBe(204);
    expect(cancel).toHaveBeenCalledOnce();
    expect(chunks).toBeLessThanOrEqual(3);
    expect(mutation).not.toHaveBeenCalled();
  });
  it("does not trust an anonymous owner flag or supplied attribution", async () => {
    await post(
      { ...validBody, owner: true, ip: "attacker", country: "XX" },
      {
        "CF-Connecting-IP": "203.0.113.1",
        "x-forwarded-for": "spoofed",
        "x-vercel-ip-country": "US",
      },
      { country: "KR" },
    );
    expect(mutation.mock.calls[0][1]).toMatchObject({ ip: "203.0.113.1", country: "KR" });
    expect(mutation.mock.calls[0][1].owner).toBeUndefined();
  });
  it.each(["x".repeat(65), "line\nbreak", ""])("rejects an invalid identity %j", async (sessionId) => {
    await post({ ...validBody, sessionId });
    expect(mutation).not.toHaveBeenCalled();
  });
  it("bounds exit time and metadata before forwarding", async () => {
    await post({
      ...validBody,
      events: [
        {
          type: "exit",
          ts: Date.now(),
          value: 1e99,
          meta: { maxScroll: 900, y: "0); attack()", arbitrary: { nested: "data" } },
        },
      ],
    });
    expect(mutation.mock.calls[0][1].events).toEqual([
      { type: "exit", ts: expect.any(Number), value: 14400000, meta: { maxScroll: 100 } },
    ]);
  });
});
describe("Pages routing and background delivery", () => {
  beforeEach(() => {
    mutation.mockReset();
    env = environment();
  });
  it("returns 204 while Convex is still pending and hands delivery to waitUntil", async () => {
    let finish = () => {};
    mutation.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ accepted: 1 });
        }),
    );
    const ctx = context();
    const response = await onRequest({
      request: new Request(endpoint, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(validBody),
      }),
      env: environment(),
      waitUntil: ctx.waitUntil,
    });
    expect(response.status).toBe(204);
    expect(ctx.waitUntil).toHaveBeenCalledOnce();
    finish();
    await Promise.all(ctx.tasks);
  });
  it.each(["Googlebot/2.1", "HeadlessChrome/120", "Twitterbot/1.0"])("drops bot user agent %s", async (agent) => {
    await post(validBody, { "user-agent": agent });
    expect(mutation).not.toHaveBeenCalled();
  });

  it("drops verified bots even with a normal user agent", async () => {
    expect((await post(validBody, {}, { botManagement: { verifiedBot: true } })).status).toBe(204);
    expect(mutation).not.toHaveBeenCalled();
  });
  it.each(["GET", "HEAD", "PUT", "OPTIONS", "DELETE"])("silently drops %s", async (method) => {
    const ctx = context();
    const request = new Request(endpoint, {
      method,
      headers: { origin, "content-type": "application/json" },
      body: ["GET", "HEAD"].includes(method) ? undefined : JSON.stringify(validBody),
    });
    const response = await onRequest({ request, env, ...ctx });
    expect(response.status).toBe(204);
    expect(ctx.waitUntil).not.toHaveBeenCalled();
    expect(mutation).not.toHaveBeenCalled();
  });
  it("forwards a demo visit under the demo's page id", async () => {
    expect((await post({ ...validBody, articleId: "/demo" })).status).toBe(204);
    expect(mutation).toHaveBeenCalledTimes(1);
    expect(mutation.mock.calls[0][1]).toMatchObject({ articleId: "/demo" });
  });
  it.each(["/demo/", "/demo/index.html", "/demo/missing.js"])(
    "does not forward %s, which is no page id",
    async (articleId) => {
      expect((await post({ ...validBody, articleId })).status).toBe(204);
      expect(mutation).not.toHaveBeenCalled();
    },
  );
});

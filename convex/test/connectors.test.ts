import { afterEach, describe, expect, it, vi } from "vitest";
import { STORED_CONNECTOR_KEYS, CONNECTOR_TYPES } from "@openworks/domain";
import { api, internal } from "../_generated/api";
import { auth, withConvex } from "./harness.setup";

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.NOTION_OAUTH_CLIENT_ID;
  delete process.env.NOTION_OAUTH_CLIENT_SECRET;
  delete process.env.NOTION_TOKEN;
});

const secret = { accessToken: "workspace-token", refreshToken: "refresh", botId: "bot" };

describe("connectors", () => {
  it("names as stored exactly the types the registry stores", () => {
    expect([...STORED_CONNECTOR_KEYS].sort()).toEqual(
      CONNECTOR_TYPES.filter((t) => t.stored)
        .map((t) => t.key)
        .sort(),
    );
  });

  it("never hands a Notion token to a client", async () => {
    const t = withConvex();
    await t.mutation(internal.connectors.saveNotion, { name: "Lab", auth: "oauth", secret });
    const [row] = await t.query(api.connectors.list, { ...auth });
    expect(row).toMatchObject({ type: "notion", name: "Lab", status: "connected", hasSecret: true });
    expect(JSON.stringify(row)).not.toContain("workspace-token");
    expect(row).not.toHaveProperty("secret");
  });

  it("prefers the connected workspace's token to the deployment's", async () => {
    process.env.NOTION_TOKEN = "env-token";
    const t = withConvex();
    await expect(t.query(internal.connectors.notionSecret, {})).resolves.toBeNull();
    await t.mutation(internal.connectors.saveNotion, { name: "Lab", auth: "token", secret });
    await expect(t.query(internal.connectors.notionSecret, {})).resolves.toBe("workspace-token");
  });

  it("keeps one Notion row when it is connected again", async () => {
    const t = withConvex();
    await t.mutation(internal.connectors.saveNotion, { name: "Old", auth: "token", secret });
    await t.mutation(internal.connectors.saveNotion, { name: "New", auth: "oauth", secret });
    const rows = await t.query(api.connectors.list, { ...auth });
    expect(rows.map((r) => r.name)).toEqual(["New"]);
  });

  it("offers the deployment token without exposing it and keeps exclusions when adopting it again", async () => {
    const t = withConvex();
    await expect(t.query(api.connectors.hasEnvNotion, auth)).resolves.toBe(false);
    process.env.NOTION_TOKEN = "env-token";
    await expect(t.query(api.connectors.hasEnvNotion, {})).rejects.toThrow(/auth required/);
    await expect(t.query(api.connectors.hasEnvNotion, auth)).resolves.toBe(true);
    await t.mutation(api.connectors.adoptEnvNotion, auth);
    const page = "0123456789abcdef0123456789abcdef";
    await t.mutation(api.connectors.setNotionExclusion, { ...auth, page, excluded: true });
    await t.mutation(internal.connectors.saveNotion, { name: "Notes", auth: "oauth", secret });
    await t.mutation(api.connectors.setNotionConfig, { ...auth, databaseId: "vocab", rootPageId: "root" });
    const [workspace] = await t.query(api.connectors.list, auth);
    await t.mutation(api.connectors.remove, { ...auth, id: workspace._id });
    await expect(t.query(internal.connectors.notionSecret, {})).resolves.toBeNull();
    await expect(t.query(internal.connectors.notionConfig, {})).rejects.toThrow(/not connected/);
    await expect(t.mutation(api.connectors.setNotionConfig, { ...auth, excludePages: [] })).rejects.toThrow(/Connect/);
    await expect(t.mutation(api.connectors.setNotionExclusion, { ...auth, page, excluded: false })).rejects.toThrow(
      /Connect/,
    );
    await expect(t.query(internal.connectors.notionSecret, { writeTo: page })).rejects.toThrow(/excluded/);

    await t.mutation(api.connectors.adoptEnvNotion, auth);
    const rows = await t.query(api.connectors.list, auth);
    expect(rows).toMatchObject([{ status: "connected", auth: "env", hasSecret: false }]);
    expect(await t.query(internal.connectors.notionConfig, {})).toEqual({ excludePages: [{ id: page, name: page }] });
  });

  it("keeps exclusions across a disconnect and a new sign-in without a deployment token", async () => {
    const t = withConvex();
    await t.mutation(internal.connectors.saveNotion, { name: "Notes", auth: "token", secret });
    const page = "0123456789abcdef0123456789abcdef";
    await t.mutation(api.connectors.setNotionExclusion, { ...auth, page, excluded: true });
    const [workspace] = await t.query(api.connectors.list, auth);
    await t.mutation(api.connectors.remove, { ...auth, id: workspace._id });
    await expect(t.query(internal.connectors.notionSecret, {})).resolves.toBeNull();
    await t.mutation(internal.connectors.saveNotion, { name: "Notes", auth: "oauth", secret });
    await expect(t.query(internal.connectors.notionSecret, { writeTo: page })).rejects.toThrow(/excluded/);
    await t.mutation(api.connectors.setNotionExclusion, { ...auth, page, excluded: false });
    await expect(t.query(internal.connectors.notionSecret, { writeTo: page })).resolves.toBe(secret.accessToken);
  });

  it("adds or removes one Notion destination at a time and keeps the other settings", async () => {
    const t = withConvex();
    await t.mutation(internal.connectors.saveNotion, { name: "Workspace", auth: "token", secret });
    const other = { id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", name: "Drafts" };
    await t.mutation(api.connectors.setNotionConfig, { ...auth, databaseId: "vocab", excludePages: [other] });
    const change = (page: string, excluded = true) =>
      t.mutation(api.connectors.setNotionExclusion, { ...auth, page, excluded });
    const config = () => t.query(internal.connectors.notionConfig, {});
    const id = "0123456789abcdef0123456789abcdef";
    await change(`https://www.notion.so/Reading-list-${id}?v=1#${other.id}`);
    await change("01234567-89AB-CDEF-0123-456789ABCDEF");
    expect(await config()).toEqual({ databaseId: "vocab", excludePages: [other, { id, name: "Reading list" }] });
    await expect(change("invalid")).rejects.toThrow(/ID/);
    await change(id, false);
    expect(await config()).toEqual({ databaseId: "vocab", excludePages: [other] });
  });

  it("excludes the page open in a database preview and leaves the database writable", async () => {
    const t = withConvex();
    await t.mutation(internal.connectors.saveNotion, { name: "Workspace", auth: "token", secret });
    const database = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const id = "0123456789abcdef0123456789abcdef";
    const url = `https://notion.so/team/Journal-${database}?v=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb&p=`;
    const exclude = (page: string) => t.mutation(api.connectors.setNotionExclusion, { ...auth, page, excluded: true });
    await exclude(`${url}${id}&pm=s`);
    await exclude(`${url}01234567-89AB-CDEF-0123-456789ABCDEF&pm=c#block`);
    expect((await t.query(internal.connectors.notionConfig, {})).excludePages).toEqual([{ id, name: id }]);
    await expect(t.query(internal.connectors.notionSecret, { writeTo: id })).rejects.toThrow(/excluded/);
    await expect(t.query(internal.connectors.notionSecret, { writeTo: database })).resolves.toBe(secret.accessToken);
    await expect(exclude(url)).rejects.toThrow(/ID/);
    await expect(exclude(`${url}invalid`)).rejects.toThrow(/ID/);
  });

  it("recognizes a replacement token by its bot when Notion omits the workspace ID", async () => {
    const t = withConvex();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ id: "bot-1", bot: { workspace_name: "Notes" } })),
    );
    await t.action(api.connectors.connectNotionToken, { ...auth, token: "first" });
    const [row] = await t.query(api.connectors.list, auth);
    await t.mutation(api.connectors.remove, { ...auth, id: row._id });
    await t.action(api.connectors.connectNotionToken, { ...auth, token: "second" });
    expect(await t.query(api.connectors.list, auth)).toMatchObject([{ _id: row._id }]);
    expect(await t.query(internal.connectors.notionSecret, {})).toBe("second");
  });

  it.each(["first", "other"])(
    "checks an adopted token before the first draft when switching to workspace %s",
    async (workspaceId) => {
      const t = withConvex();
      process.env.NOTION_TOKEN = "deployment-token";
      const id = await t.mutation(api.connectors.adoptEnvNotion, auth);
      const config = { rootPageId: "notes", databaseId: "words", excludePages: [{ id: "b", name: "Private" }] };
      await t.mutation(api.connectors.setNotionConfig, { ...auth, ...config });
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init: RequestInit) => {
          const original = new Headers(init.headers).get("Authorization") === "Bearer deployment-token";
          return Response.json({
            id: original ? "old-bot" : "new-bot",
            bot: { workspace_name: "Notion", workspace_id: original ? "first" : workspaceId },
          });
        }),
      );
      await t.action(api.connectors.connectNotionToken, { ...auth, token: "new-token" });
      const [row] = await t.query(api.connectors.list, auth);
      if (workspaceId === "first") {
        expect(row).toMatchObject({ _id: id, config, auth: "token" });
      } else {
        expect(row._id).not.toBe(id);
        expect(row.config).toBeUndefined();
        await t.mutation(internal.connectors.saveNotion, {
          name: "Notion",
          auth: "oauth",
          secret: { accessToken: "third", workspaceId: "first" },
        });
        expect(await t.query(api.connectors.list, auth)).toMatchObject([{ _id: id, config }]);
      }
    },
  );

  it("matches an unidentified connection only with the same token and never keeps the token on disconnect", async () => {
    const t = withConvex();
    const connect = (accessToken: string) =>
      t.mutation(internal.connectors.saveNotion, { name: "Notes", auth: "token", secret: { accessToken } });
    await connect("original-token");
    const [row] = await t.query(api.connectors.list, auth);
    await t.mutation(api.connectors.remove, { ...auth, id: row._id });
    expect(JSON.stringify(await t.run((ctx) => ctx.db.get(row._id)))).not.toContain("original-token");
    await connect("another-token");
    expect((await t.query(api.connectors.list, auth))[0]._id).not.toBe(row._id);
    await connect("original-token");
    expect(await t.query(api.connectors.list, auth)).toEqual([expect.objectContaining({ _id: row._id })]);
  });

  it("prefers the current deployment settings to an older sign-in to the same workspace", async () => {
    const t = withConvex();
    await t.mutation(internal.connectors.saveNotion, {
      name: "Notes",
      auth: "oauth",
      secret: { accessToken: "old", workspaceId: "notes" },
    });
    const [old] = await t.query(api.connectors.list, auth);
    await t.mutation(api.connectors.remove, { ...auth, id: old._id });
    process.env.NOTION_TOKEN = "deployment-token";
    const id = await t.mutation(api.connectors.adoptEnvNotion, auth);
    await t.mutation(api.connectors.setNotionConfig, { ...auth, rootPageId: "active" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ bot: { workspace_id: "notes" } })),
    );
    await t.action(api.connectors.connectNotionToken, { ...auth, token: "new-token" });
    expect(await t.query(api.connectors.list, auth)).toMatchObject([{ _id: id, config: { rootPageId: "active" } }]);
    await t.mutation(api.connectors.remove, { ...auth, id: id! });
    await t.action(api.connectors.connectNotionToken, { ...auth, token: "new-token" });
    expect(await t.query(api.connectors.list, auth)).toMatchObject([{ _id: id, config: { rootPageId: "active" } }]);
  });

  it.each(["refused", "missing IDs"])(
    "preserves an unidentified deployment connection on a failed check (%s)",
    async (failure) => {
      const t = withConvex();
      process.env.NOTION_TOKEN = "expired";
      const id = (await t.mutation(api.connectors.adoptEnvNotion, auth))!;
      await t.mutation(api.connectors.setNotionConfig, { ...auth, rootPageId: "notes" });
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init: RequestInit) =>
          new Headers(init.headers).get("Authorization") === "Bearer expired"
            ? failure === "refused"
              ? new Response(null, { status: 401 })
              : Response.json({ name: "Notes" })
            : Response.json({ id: "another-bot" }),
        ),
      );
      const replace = () => t.action(api.connectors.connectNotionToken, { ...auth, token: "new-token" });
      await expect(replace()).rejects.toThrow("deployment token");
      expect(await t.query(api.connectors.list, auth)).toMatchObject([
        { _id: id, auth: "env", config: { rootPageId: "notes" } },
      ]);
      await t.mutation(api.connectors.remove, { ...auth, id });
      await replace();
      const [replacement] = await t.query(api.connectors.list, auth);
      expect(replacement._id).not.toBe(id);
      expect(replacement.config).toBeUndefined();
    },
  );

  it("keeps separate settings when a sign-in changes workspaces without disconnecting first", async () => {
    const t = withConvex();
    const signIn = (workspaceId: string) =>
      t.mutation(internal.connectors.saveNotion, { name: "Notes", auth: "oauth", secret: { ...secret, workspaceId } });
    await signIn("first");
    await t.mutation(api.connectors.setNotionConfig, { ...auth, language: "ko" });
    const [first] = await t.query(api.connectors.list, auth);
    await signIn("second");
    const [second] = await t.query(api.connectors.list, auth);
    expect(second._id).not.toBe(first._id);
    expect(second.config).toBeUndefined();
    await signIn("first");
    expect(await t.query(api.connectors.list, auth)).toMatchObject([{ _id: first._id, config: { language: "ko" } }]);
  });

  it("checks a pasted token with Notion before keeping it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("unauthorized", { status: 401 })),
    );
    const t = withConvex();
    await expect(t.action(api.connectors.connectNotionToken, { token: "typo", ...auth })).rejects.toThrow(/401/);
    await expect(t.query(api.connectors.list, { ...auth })).resolves.toEqual([]);
  });

  it("offers no sign-in when the deployment has no OAuth client", async () => {
    const t = withConvex();
    await expect(
      t.action(api.connectors.beginNotionOAuth, { returnTo: "https://openworks.test/", ...auth }),
    ).resolves.toBeNull();
  });

  it("queues the worker's vault check and answers the row from it", async () => {
    const t = withConvex();
    const id = await t.mutation(api.connectors.addObsidian, { vaultPath: "~/Vault/", ...auth });
    const [req] = await t.query(api.setup.listByStatus, { status: "pending", ...auth });
    expect(req.kind).toBe("verify_obsidian");
    expect(JSON.parse(req.params!)).toEqual({ connectorId: id, vaultPath: "~/Vault/" });
    await t.mutation(api.setup.complete, {
      id: req._id,
      status: "done",
      result: JSON.stringify({ isVault: false, reason: "no .obsidian folder" }),
      ...auth,
    });
    const [row] = await t.query(api.connectors.list, { ...auth });
    expect(row).toMatchObject({ name: "Vault", status: "error", error: "no .obsidian folder" });
  });
});

describe("the Notion sign-in callback", () => {
  const start = async (returnTo = "https://openworks.test/?a=1") => {
    process.env.NOTION_OAUTH_CLIENT_ID = "client";
    process.env.NOTION_OAUTH_CLIENT_SECRET = "shh";
    const t = withConvex();
    const begun = await t.action(api.connectors.beginNotionOAuth, { returnTo, ...auth });
    const state = new URL(begun!.url).searchParams.get("state")!;
    return { t, state };
  };

  it("refuses a state this deployment never issued", async () => {
    const t = withConvex();
    const res = await t.fetch("/oauth/notion/callback?state=forged&code=c", { method: "GET" });
    expect(res.status).toBe(400);
  });

  it("returns to the iPhone app that started the sign-in, and to nothing else but a web address", async () => {
    const { t, state } = await start("openworks://connected");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ access_token: "oauth-token", bot_id: "b", workspace_name: "Lab" })),
    );
    const res = await t.fetch(`/oauth/notion/callback?state=${state}&code=c`, { method: "GET" });
    expect(res.headers.get("Location")).toBe("openworks://connected?connector=notion");
    await expect(start("javascript:alert(1)")).rejects.toThrow("returnTo must be a web address or openworks:");
  });

  it("swaps the code for the workspace's token, once", async () => {
    const { t, state } = await start();
    const exchange = vi.fn(
      async () =>
        new Response(JSON.stringify({ access_token: "oauth-token", bot_id: "b", workspace_name: "Lab" }), {
          status: 200,
        }),
    );
    vi.stubGlobal("fetch", exchange);
    const res = await t.fetch(`/oauth/notion/callback?state=${state}&code=c`, { method: "GET" });
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("https://openworks.test/?a=1&connector=notion");
    const [, init] = exchange.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe(`Basic ${btoa("client:shh")}`);
    expect(JSON.parse(init.body as string)).toMatchObject({ grant_type: "authorization_code", code: "c" });
    await expect(t.query(internal.connectors.notionSecret, {})).resolves.toBe("oauth-token");

    const again = await t.fetch(`/oauth/notion/callback?state=${state}&code=c`, { method: "GET" });
    expect(again.status).toBe(400);
  });

  it("matches a sign-in to an adopted workspace before a worker has checked it", async () => {
    const { t, state } = await start();
    process.env.NOTION_TOKEN = "deployment-token";
    const id = await t.mutation(api.connectors.adoptEnvNotion, auth);
    await t.mutation(api.connectors.setNotionConfig, { ...auth, language: "ko" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (url.endsWith("/oauth/token"))
          return Response.json({ access_token: "oauth-token", bot_id: "new", workspace_id: "first" });
        expect(new Headers(init.headers).get("Authorization")).toBe("Bearer deployment-token");
        return Response.json({ id: "old", bot: { workspace_id: "first" } });
      }),
    );
    const res = await t.fetch(`/oauth/notion/callback?state=${state}&code=c`, { method: "GET" });
    expect(res.headers.get("Location")).toContain("connector=notion");
    expect(await t.query(api.connectors.list, auth)).toMatchObject([
      { _id: id, auth: "oauth", config: { language: "ko" } },
    ]);
    expect(await t.query(internal.connectors.notionSecret, {})).toBe("oauth-token");
  });

  it("returns to the app, not an error page, when Notion refuses the code", async () => {
    const { t, state } = await start();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("bad code", { status: 400 })),
    );
    const res = await t.fetch(`/oauth/notion/callback?state=${state}&code=c`, { method: "GET" });
    expect(res.headers.get("Location")).toBe("https://openworks.test/?a=1&connector=notion-error");
    await expect(t.query(api.connectors.list, { ...auth })).resolves.toEqual([]);
  });
});

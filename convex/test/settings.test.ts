import { describe, expect, it } from "vitest";
import { api } from "../_generated/api";
import { auth, withConvex } from "./harness.setup";

describe("newsletter senders", () => {
  const sender = "weekly@example.org";
  const add = { ...auth, sender, enabled: true };

  it("starts empty, starts each sender now and keeps the progress of the others", async () => {
    const t = withConvex();
    const defaults = await t.query(api.settings.get, auth);
    expect(defaults.newsletterIntake).toEqual([]);
    const start = Date.now();
    await t.mutation(api.settings.setNewsletterSender, { ...add, sender: " Weekly@Example.org " });
    const settings = await t.query(api.settings.get, auth);
    expect(settings.tabs).toEqual(defaults.tabs);
    expect(settings.newsletterIntake).toEqual([{ sender, since: expect.any(Number) }]);
    const first = settings.newsletterIntake[0].since;
    expect(first).toBeGreaterThanOrEqual(start);
    expect(first).toBeLessThanOrEqual(Date.now());
    await t.mutation(api.settings.setNewsletterSender, add);
    const other = "daily@example.com";
    await t.mutation(api.settings.setNewsletterSender, { ...add, sender: other });
    await t.mutation(api.settings.setGoogle, { ...auth, loggedIn: true });
    const both = (await t.query(api.settings.get, auth)).newsletterIntake;
    expect(both).toEqual([
      { sender, since: first },
      { sender: other, since: expect.any(Number) },
    ]);
    await t.mutation(api.settings.setNewsletterSender, { ...add, enabled: false });
    expect((await t.query(api.settings.get, auth)).newsletterIntake).toEqual([both[1]]);
    await t.mutation(api.settings.setNewsletterSender, { ...add, sender: other, enabled: false });
    expect(await t.query(api.settings.get, auth)).toMatchObject({ newsletterIntake: [], google: { loggedIn: true } });
  });

  it("checks access and rejects search operators without writing a row", async () => {
    const t = withConvex();
    await expect(t.mutation(api.settings.setNewsletterSender, { sender, enabled: true })).rejects.toThrow(
      /auth required/,
    );
    await expect(
      t.mutation(api.settings.setNewsletterSender, { ...add, sender: sender + " OR is:read" }),
    ).rejects.toThrow(/address/);
    await expect(t.mutation(api.settings.advanceNewsletterIntake, { sender, since: 1, id: "a" })).rejects.toThrow(
      /auth required/,
    );
    await t.mutation(api.settings.advanceNewsletterIntake, { ...auth, sender, since: 1, id: "a" });
    expect(await t.run((ctx) => ctx.db.query("appSettings").collect())).toEqual([]);
  });

  it("shares an inconclusive check's one-hour delay without advancing, rewinding or restoring a removed sender", async () => {
    const t = withConvex();
    await t.mutation(api.settings.setLanguage, { ...auth, language: "ja" });
    expect((await t.query(api.settings.get, auth)).newsletterIntake).toEqual([]);
    await t.mutation(api.settings.setNewsletterSender, add);
    const get = async () => (await t.query(api.settings.get, auth)).newsletterIntake;
    const [start] = await get();
    const check = { ...auth, sender, since: start.since + 1000, id: "b" };
    const before = Date.now();
    await t.mutation(api.settings.advanceNewsletterIntake, { ...check, defer: true });
    const [waiting] = await get();
    expect(waiting).toMatchObject({ ...start, retry: { id: "b" } });
    expect(waiting.retry?.until).toBeGreaterThanOrEqual(before + 3600000);
    expect(waiting.retry?.until).toBeLessThanOrEqual(Date.now() + 3600000);
    await t.mutation(api.settings.advanceNewsletterIntake, check);
    await t.mutation(api.settings.advanceNewsletterIntake, { ...check, since: check.since - 1 });
    await t.mutation(api.settings.advanceNewsletterIntake, { ...check, id: "a", defer: true });
    expect(await get()).toEqual([{ sender, since: check.since, lastId: "b" }]);
    await t.mutation(api.settings.advanceNewsletterIntake, { ...check, id: "c" });
    expect(await get()).toEqual([{ sender, since: check.since, lastId: "c" }]);
    await t.mutation(api.settings.setNewsletterSender, { ...add, enabled: false });
    await t.mutation(api.settings.advanceNewsletterIntake, { ...check, id: "d" });
    expect(await get()).toEqual([]);
    expect((await t.query(api.settings.get, auth)).language).toBe("ja");
  });
});

describe("tab settings", () => {
  it("starts with Feed and Usage visible and keeps their switches and position on the web", async () => {
    const t = withConvex();
    const defaults = (await t.query(api.settings.get, auth)).tabs;
    expect(defaults).toContainEqual({ key: "feed", enabled: true });
    expect(defaults).toContainEqual({ key: "usage", enabled: true });

    const tabs = [...defaults].reverse().map(({ key }) => ({ key, enabled: key !== "feed" && key !== "usage" }));
    await t.mutation(api.settings.setTabs, { ...auth, tabs: [...tabs, { key: "unknown", enabled: true }] });
    expect((await t.query(api.settings.get, auth)).tabs).toEqual(tabs);
    await t.mutation(api.settings.setTabs, { ...auth, tabs: defaults });
    expect((await t.query(api.settings.get, auth)).tabs).toEqual(defaults);
  });

  it("keeps the web defaults when the first change comes from the iPhone", async () => {
    const t = withConvex();
    const { tabs } = await t.query(api.settings.get, auth);
    await t.mutation(api.settings.setIphoneTab, { ...auth, key: "usage", enabled: false });
    expect(await t.query(api.settings.get, auth)).toMatchObject({ tabs, iphoneHiddenTabs: ["usage"] });

    const web = [...tabs].reverse().map(({ key }) => ({ key, enabled: key === "workflows" || key === "usage" }));
    await t.mutation(api.settings.setTabs, { ...auth, tabs: web });
    expect(await t.query(api.settings.get, auth)).toMatchObject({ tabs: web, iphoneHiddenTabs: ["usage"] });
    await t.mutation(api.settings.setIphoneTab, { ...auth, key: "feed", enabled: false });
    await t.mutation(api.settings.setIphoneTab, { ...auth, key: "usage", enabled: true });
    expect(await t.query(api.settings.get, auth)).toMatchObject({ tabs: web, iphoneHiddenTabs: ["feed"] });
  });

  it("lets the web and the phone each turn off every tab", async () => {
    const t = withConvex();
    const tabs = (await t.query(api.settings.get, auth)).tabs.map(({ key }) => ({ key, enabled: false }));
    await t.mutation(api.settings.setTabs, { ...auth, tabs });
    expect(await t.query(api.settings.get, auth)).toMatchObject({ tabs, iphoneHiddenTabs: [] });
    const phone = tabs.map(({ key }) => key).filter((key) => key !== "workflows");
    for (const key of phone) await t.mutation(api.settings.setIphoneTab, { ...auth, key, enabled: false });
    expect(await t.query(api.settings.get, auth)).toMatchObject({ tabs, iphoneHiddenTabs: phone });
  });

  it("only lets the owner change tabs available on the iPhone", async () => {
    const t = withConvex();
    await expect(t.mutation(api.settings.setIphoneTab, { key: "usage", enabled: false })).rejects.toThrow(
      /auth required/,
    );
    for (const key of ["unknown", "workflows"]) {
      await expect(t.mutation(api.settings.setIphoneTab, { ...auth, key, enabled: false })).rejects.toThrow(
        /iPhone tab/,
      );
    }
    expect((await t.query(api.settings.get, auth)).iphoneHiddenTabs).toEqual([]);
  });

  it("preserves the phone's existing choices when an older workspace first edits its web tabs", async () => {
    const t = withConvex();
    const { tabs } = await t.query(api.settings.get, auth);
    const saved = tabs
      .filter(({ key }) => key !== "feed" && key !== "usage")
      .map(({ key }) => ({ key, enabled: key !== "paper" && key !== "workflows" }));
    const stored = [...saved, { key: "unknown", enabled: false }, { key: "paper", enabled: true }];
    await t.run((ctx) => ctx.db.insert("appSettings", { slug: "default", tabs: stored, updatedAt: 1 }));
    const before = await t.query(api.settings.get, auth);
    expect(before.tabs).toEqual([...saved, { key: "feed", enabled: true }, { key: "usage", enabled: true }]);
    expect(before.iphoneHiddenTabs).toEqual(["paper"]);
    await t.mutation(api.settings.setTabs, { ...auth, tabs });
    expect(await t.query(api.settings.get, auth)).toMatchObject({ tabs, iphoneHiddenTabs: ["paper"] });
  });
});

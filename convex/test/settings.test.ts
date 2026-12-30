import { describe, expect, it } from "vitest";
import { api } from "../_generated/api";
import { auth, withConvex } from "./harness.setup";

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

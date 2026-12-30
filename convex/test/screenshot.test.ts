import { afterEach, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import { auth, withConvex } from "./harness.setup";

afterEach(() => {
  vi.unstubAllEnvs();
});

function setup() {
  vi.stubEnv("SCREENSHOT_INGEST_SECRET", "shortcut-key");
  const t = withConvex();
  const send = async (body: string, id?: string) => {
    const response = await t.fetch("/screenshot", {
      method: "POST",
      headers: {
        Authorization: "Bearer shortcut-key",
        "Content-Type": "image/png",
        ...(id ? { "X-Screenshot-Id": id } : {}),
      },
      body,
    });
    expect(response.status).toBe(200);
    return response.json();
  };
  const jobs = () => t.run((ctx) => ctx.db.query("jobs").collect());
  const files = () => t.run((ctx) => ctx.db.system.query("_storage").collect());
  return { t, send, jobs, files };
}

it("returns the original job on a screenshot retry and keeps only its first upload", async () => {
  const { send, jobs, files } = setup();
  const first = await send("original", "photo-1");
  const [job] = await jobs();
  expect(first).toEqual({ jobId: job._id });
  expect(job).toMatchObject({ type: "article", status: "pending", emailId: "screenshot:photo-1" });

  expect(await send("replacement", "photo-1")).toEqual(first);
  expect(await jobs()).toEqual([job]);
  expect(await files()).toMatchObject([{ _id: job.imageId }]);
});

it("keeps one image and counts one article when requests for the same screenshot arrive together", async () => {
  const { t, send, jobs, files } = setup();
  const [first, second] = await Promise.all([send("image", "photo-1"), send("image", "photo-1")]);
  expect(second).toEqual(first);
  const rows = await jobs();
  expect(rows).toHaveLength(1);
  expect(await files()).toMatchObject([{ _id: rows[0].imageId }]);
  expect((await t.query(api.flow.counts, { ...auth, kind: "article" })).total).toBe(1);
  expect(await t.action(internal.flow.initializeCounts, {})).toBe(0);
});

it("discards only the retry when identical images have different or missing IDs", async () => {
  const { send, jobs, files } = setup();
  const first = await send("image", "photo-1");
  await send("image", "photo-2");
  await send("image");
  await send("image");
  expect(await send("image", "photo-1")).toEqual(first);

  const rows = await jobs();
  expect(rows).toHaveLength(4);
  expect((await files()).map((file) => file._id)).toEqual(rows.map((job) => job.imageId));
});

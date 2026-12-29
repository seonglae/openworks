import { describe, expect, it, vi } from "vitest";
import { executeCapture, imageContentType, planCapture } from "../src/capture.ts";

const paper = "https://arxiv.org/abs/1706.03762v3";
const files = new Set(["first.png", "second.JPG"]);

describe("planning a capture", () => {
  it("routes each standalone link and uses the same title for the batch", () => {
    const calls = planCapture({
      inputs: ["https://example.org/read?id=a&fbclid=x", `${paper}?utm_source=mail`],
      title: "Read later",
    });
    expect(calls).toEqual([
      { fn: "jobs:create", args: { url: "https://example.org/read?id=a", type: "article", title: "Read later" } },
      { fn: "jobs:create", args: { url: paper, type: "paper", title: "Read later" } },
    ]);
  });

  it("lets an explicit type override all guesses in pasted lists", () => {
    const calls = planCapture({
      inputs: ["-"],
      stdin: `${paper}, https://example.org/?q=1,2&gclid=x\n`,
      clipboardText: "https://example.org/post?ref=mail",
      type: "newsletter",
    });
    expect(calls.map(({ args }) => args)).toEqual([
      { url: paper, type: "newsletter" },
      { url: "https://example.org/?q=1,2", type: "newsletter" },
      { url: "https://example.org/post", type: "newsletter" },
    ]);
  });

  it("joins text around stdin and keeps a single source URL separate", () => {
    expect(
      planCapture({
        inputs: ["before", "-", paper, "after"],
        stdin: "first\n\nsee https://example.org/watch?v=1&igsh=x\n",
        title: "Notes on https://example.org/post?utm_id=x",
      }),
    ).toEqual([
      {
        fn: "jobs:create",
        args: {
          url: paper,
          type: "paper",
          content: "before first\n\nsee https://example.org/watch?v=1 after",
          title: "Notes on https://example.org/post",
        },
      },
    ]);
  });

  it("never treats clipboard text, stdin or an image URL as a file argument", () => {
    expect(planCapture({ inputs: ["-"], files, clipboardText: "first.png", stdin: "second.JPG" })).toEqual([
      { fn: "jobs:create", args: { url: "", type: "article", content: "second.JPG first.png" } },
    ]);
    expect(imageContentType("https://example.org/photo.png")).toBeUndefined();
    expect(imageContentType("notes.pdf")).toBeUndefined();
    expect(["PNG", "jpg", "jpeg", "Gif", "webp", "heic"].map((ext) => imageContentType(`shot.${ext}`))).toEqual([
      "image/png",
      "image/jpeg",
      "image/jpeg",
      "image/gif",
      "image/webp",
      "image/heic",
    ]);
  });

  it("keeps the note and every source on the job that owns the images", () => {
    const calls = planCapture({
      inputs: ["first.png", "context", "https://example.org/a", "second.JPG", paper],
      files,
    });
    expect(calls).toEqual([
      { fn: "jobs:generateUploadUrl", file: "first.png", args: {} },
      { fn: "jobs:generateUploadUrl", file: "second.JPG", args: {} },
      {
        fn: "jobs:create",
        args: { url: "", type: "article", content: `context\nhttps://example.org/a\n${paper}`, imageIds: [...files] },
      },
    ]);
  });

  it("validates the entire input before requesting uploads", () => {
    expect(() => planCapture({ inputs: ["-"], stdin: "\n " })).toThrow(/Provide/);
    expect(() => planCapture({ inputs: ["test"], type: "pr-fix" })).toThrow(/--type/);
    expect(() => planCapture({ inputs: ["first.png", "https://"], files })).toThrow(/valid HTTP/);
    expect(() => planCapture({ inputs: ["https://user:pass@example.org/private"] })).toThrow(/credentials/);
  });

  it("keeps blank lines between insight links from stdin", () => {
    const stdin = `https://example.org/post?igsh=1\n\n${paper}\n`;
    expect(planCapture({ inputs: ["-"], stdin, type: "insight" })).toEqual([
      { fn: "insights:add", args: { raw: `https://example.org/post\n\n${paper}`, returnIds: true } },
    ]);
  });
});

describe("submitting a capture", () => {
  it("posts each image in order, replacing file paths only in the submitted job", async () => {
    const plan = planCapture({ inputs: [...files], files });
    const transport = vi.fn().mockResolvedValueOnce("url1").mockResolvedValueOnce("url2").mockResolvedValueOnce("job");
    const upload = vi.fn().mockResolvedValueOnce("img1").mockResolvedValueOnce("img2");
    expect(await executeCapture(plan, transport, upload)).toEqual([{ kind: "article", id: "job" }]);
    expect(upload.mock.calls).toEqual([
      ["url1", "first.png", "image/png"],
      ["url2", "second.JPG", "image/jpeg"],
    ]);
    expect(transport.mock.calls).toEqual([
      ["jobs:generateUploadUrl", {}],
      ["jobs:generateUploadUrl", {}],
      ["jobs:create", { type: "article", url: "", imageIds: ["img1", "img2"] }],
    ]);
    expect(plan.at(-1)?.args).toMatchObject({ imageIds: [...files] });
  });

  it("adds each image as an insight and asks for the text IDs in order", async () => {
    const plan = planCapture({
      inputs: ["first.png", "one\n\ntwo", "second.JPG", `${paper}?utm_id=a`],
      files,
      type: "insight",
    });
    const transport = vi
      .fn()
      .mockResolvedValueOnce("url1")
      .mockResolvedValueOnce("photo1")
      .mockResolvedValueOnce("url2")
      .mockResolvedValueOnce("photo2")
      .mockResolvedValueOnce({ added: 2, ids: ["i1", "i2"] });
    const upload = vi.fn().mockResolvedValueOnce("img1").mockResolvedValueOnce("img2");
    expect(await executeCapture(plan, transport, upload)).toEqual(
      ["photo1", "photo2", "i1", "i2"].map((id) => ({ kind: "insight", id })),
    );
    expect(transport.mock.calls).toEqual([
      ["insights:generateUploadUrl", {}],
      ["insights:addImage", { imageId: "img1" }],
      ["insights:generateUploadUrl", {}],
      ["insights:addImage", { imageId: "img2" }],
      ["insights:add", { raw: `one\n\ntwo\n${paper}`, returnIds: true }],
    ]);
    expect(planCapture({ inputs: ["first.png"], files, type: "insight" })).toHaveLength(2);
  });

  it("does not create the job after an upload fails", async () => {
    const transport = vi.fn().mockResolvedValue("url");
    const upload = vi.fn().mockRejectedValue(new Error("upload failed"));
    await expect(executeCapture(planCapture({ inputs: [...files], files }), transport, upload)).rejects.toThrow(
      "upload failed",
    );
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("keeps upload order even when the same path is supplied twice", async () => {
    const plan = planCapture({ inputs: ["first.png", "first.png"], files });
    const transport = vi.fn().mockResolvedValue("id");
    const upload = vi.fn().mockResolvedValueOnce("a").mockResolvedValueOnce("b");
    await executeCapture(plan, transport, upload);
    expect(transport).toHaveBeenLastCalledWith("jobs:create", { url: "", type: "article", imageIds: ["a", "b"] });
  });

  it("reports a backend that returns counts without the requested IDs", async () => {
    const plan = planCapture({ inputs: ["note"], type: "insight" });
    await expect(executeCapture(plan, async () => ({ added: 1 }), vi.fn())).rejects.toThrow(/insights:add/);
  });
});

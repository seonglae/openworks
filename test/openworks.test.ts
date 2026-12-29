import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runOpenworks } from "../scripts/openworks.mts";

const mocks = vi.hoisted(() => ({ clipboard: vi.fn(), local: vi.fn() }));
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFileSync: mocks.clipboard,
}));
vi.mock("@openworks/node", async (original) => ({
  ...(await original<typeof import("@openworks/node")>()),
  loadEnvLocal: mocks.local,
}));

const home = mkdtempSync(join(tmpdir(), "openworks cli-"));
const bin = join(home, ".local", "bin");
const platform = process.platform;
const request = vi.fn();
const output = vi.fn();
afterAll(() => rmSync(home, { recursive: true, force: true }));
beforeEach(() => {
  mocks.local.mockReturnValue({});
  vi.stubEnv("OPENWORKS_SERVICE_KEY", "");
  vi.stubEnv("CONVEX_DEPLOYMENT", "");
  vi.stubEnv("CONVEX_URL", "");
  vi.stubEnv("OPENWORKS_APP_URL", "");
  vi.spyOn(console, "log").mockImplementation(output);
  vi.stubGlobal("fetch", request);
});
afterEach(() => {
  Object.defineProperty(process, "platform", { value: platform });
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function install(path = process.env.PATH) {
  return spawnSync(process.execPath, [resolve("scripts/install-cli.mjs")], {
    encoding: "utf8",
    env: { ...process.env, HOME: home, PATH: path },
  });
}

function preview(args: string[], input = "") {
  return spawnSync(join(bin, "openworks"), [...args, "--dry-run"], {
    cwd: home,
    input,
    encoding: "utf8",
    env: { ...process.env, HOME: home, OPENWORKS_SERVICE_KEY: "private-value", CONVEX_URL: "invalid" },
  });
}

describe("installed openworks command", () => {
  it("warns only when the bin directory is missing from PATH", () => {
    const first = install();
    expect(first.status).toBe(0);
    expect(first.stdout).toContain('export PATH="$HOME/.local/bin:$PATH"');
    const again = install(`${bin}/${delimiter}${process.env.PATH}`);
    expect(again.status).toBe(0);
    expect(again.stdout).not.toContain("PATH");
  });

  it("works from a different directory and resolves images there", () => {
    install();
    writeFileSync(join(home, "page 1.png"), "test image");
    const result = preview(["add", "page 1.png", "my", "note", "--title", "First page"]);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(
      'jobs:generateUploadUrl {}\njobs:create {"url":"","type":"article","content":"my note","imageIds":["page 1.png"],"title":"First page"}',
    );
  });

  it("reads stdin and prints a JSON plan with no credentials", () => {
    install();
    const result = preview(["-", "--json"], "https://arxiv.org/abs/1706.03762v2?utm_source=mail\n");
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual([
      { fn: "jobs:create", args: { url: "https://arxiv.org/abs/1706.03762v2", type: "paper" } },
    ]);
  });

  it("exits unsuccessfully with a one-line hint and no sensitive input", () => {
    install();
    const result = preview(["test", "--type", "bad\nprivate-value"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^openworks: --type [^\n]+\n$/);
    expect(result.stderr).not.toContain("private-value");
    expect(result.stdout).toBe("");
  });
});

describe("openworks", () => {
  it("shows help and previews calls without loading credentials", async () => {
    await runOpenworks(["--help"]);
    expect(output).toHaveBeenCalledWith(expect.stringContaining("openworks [add] <input>..."));
    await runOpenworks(["A thought", "--dry-run", "--type", "insight", "--json"]);
    expect(JSON.parse(output.mock.calls[1][0])).toEqual([
      { fn: "insights:add", args: { raw: "A thought", returnIds: true } },
    ]);
    expect(mocks.local).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it("uses the checkout's settings and sends the service key only to mutations", async () => {
    const file = join(home, "photo.webp");
    const bytes = Buffer.from([17, 0, 255]);
    writeFileSync(file, bytes);
    mocks.local.mockReturnValue({ OPENWORKS_SERVICE_KEY: "test-key", CONVEX_DEPLOYMENT: "dev:example" });
    request
      .mockResolvedValueOnce(Response.json({ status: "success", value: "https://upload.test/image" }))
      .mockResolvedValueOnce(Response.json({ storageId: "file1" }))
      .mockResolvedValueOnce(Response.json({ status: "success", value: "j1" }));
    await runOpenworks([file, "Read this"]);
    expect(resolve(mocks.local.mock.calls[0][0])).toBe(resolve("."));
    expect(request).toHaveBeenCalledTimes(3);
    const [start, upload, save] = request.mock.calls;
    expect(start[0]).toBe("https://example.convex.cloud/api/mutation");
    expect(JSON.parse(start[1].body)).toMatchObject({
      path: "jobs:generateUploadUrl",
      args: { serviceKey: "test-key" },
    });
    expect(upload).toEqual([
      "https://upload.test/image",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "image/webp" },
        body: bytes,
      }),
    ]);
    expect(save[0]).toBe(start[0]);
    expect(JSON.parse(save[1].body)).toMatchObject({
      path: "jobs:create",
      args: { url: "", type: "article", content: "Read this", imageIds: ["file1"], serviceKey: "test-key" },
    });
    expect(output).toHaveBeenCalledWith("article j1 http://localhost:6001/?item=j1");
  });

  it("uses the configured app path, with environment values taking precedence", async () => {
    mocks.local.mockReturnValue({ OPENWORKS_APP_URL: "https://other.test", OPENWORKS_SERVICE_KEY: "file-key" });
    vi.stubEnv("CONVEX_URL", "https://backend.test/");
    vi.stubEnv("OPENWORKS_APP_URL", "https://app.test/work/");
    vi.stubEnv("OPENWORKS_SERVICE_KEY", "env-key");
    request.mockResolvedValueOnce(Response.json({ status: "success", value: "j2" }));
    await runOpenworks(["https://doi.org/10.1000/123", "--json"]);
    expect(request.mock.calls[0][0]).toBe("https://backend.test/api/mutation");
    expect(JSON.parse(request.mock.calls[0][1].body).args.serviceKey).toBe("env-key");
    expect(JSON.parse(output.mock.calls[0][0])).toEqual([
      { kind: "paper", id: "j2", link: "https://app.test/work/?item=j2" },
    ]);
  });

  it("prints each paragraph's ID without inventing a job link", async () => {
    vi.stubEnv("OPENWORKS_APP_URL", "unused for insights");
    mocks.local.mockReturnValue({ CONVEX_URL: "https://backend.test", OPENWORKS_SERVICE_KEY: "test-key" });
    request.mockImplementation(async () => Response.json({ status: "success", value: { added: 2, ids: ["a", "b"] } }));
    const args = ["first\n\nsecond", "--type", "insight"];
    await runOpenworks(args);
    expect(output.mock.calls).toEqual([["a"], ["b"]]);
    await runOpenworks([...args, "--json"]);
    expect(JSON.parse(output.mock.calls[2][0])).toEqual([
      { kind: "insight", id: "a" },
      { kind: "insight", id: "b" },
    ]);
  });

  it("uses the app URL in .env.local for each job when the shell leaves it unset", async () => {
    mocks.local.mockReturnValue({
      CONVEX_URL: "https://backend.test",
      OPENWORKS_SERVICE_KEY: "test-key",
      OPENWORKS_APP_URL: "https://app.test",
    });
    request
      .mockResolvedValueOnce(Response.json({ status: "success", value: "j1" }))
      .mockResolvedValueOnce(Response.json({ status: "success", value: "j2" }));
    await runOpenworks(["https://example.org/first", "https://arxiv.org/abs/1706.03762"]);
    expect(output.mock.calls).toEqual([
      ["article j1 https://app.test/?item=j1"],
      ["paper j2 https://app.test/?item=j2"],
    ]);
  });

  it("points to missing settings before making any requests", async () => {
    await expect(runOpenworks(["note"])).rejects.toThrow(/OPENWORKS_SERVICE_KEY.*\.env\.local/);
    vi.stubEnv("OPENWORKS_SERVICE_KEY", "test-key");
    await expect(runOpenworks(["note"])).rejects.toThrow(/CONVEX_DEPLOYMENT.*\.env\.local/);
    vi.stubEnv("CONVEX_URL", "https://backend.test");
    vi.stubEnv("OPENWORKS_APP_URL", "bad address");
    await expect(runOpenworks(["note"])).rejects.toThrow(/OPENWORKS_APP_URL.*\.env\.local/);
    expect(request).not.toHaveBeenCalled();
  });

  it("never repeats a remote error containing the key", async () => {
    mocks.local.mockReturnValue({ CONVEX_URL: "https://backend.test", OPENWORKS_SERVICE_KEY: "private-value" });
    request.mockResolvedValueOnce(Response.json({ status: "error", errorMessage: "private-value\nprivate-value" }));
    await expect(runOpenworks(["note"])).rejects.toThrow(/^jobs:create failed\. Check (?!.*private-value).+$/);
    expect(output).not.toHaveBeenCalled();
  });

  it("cleans up temporary clipboard images and reads text when there is no image", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    mocks.clipboard
      .mockImplementationOnce((_, args) => {
        writeFileSync(args[2], "test image");
        return "image\n";
      })
      .mockReturnValueOnce("text\n")
      .mockReturnValueOnce("https://example.org/read?utm_source=x\n");
    const args = ["--clipboard", "--dry-run", "--json"];
    await runOpenworks(args);
    const png = mocks.clipboard.mock.calls[0][1][2];
    expect(JSON.parse(output.mock.calls[0][0])[1].args.imageIds).toEqual([png]);
    expect(existsSync(png)).toBe(false);
    await runOpenworks(args);
    expect(mocks.clipboard.mock.calls.map(([cmd]) => cmd)).toEqual(["osascript", "osascript", "pbpaste"]);
    expect(JSON.parse(output.mock.calls[1][0])[0].args).toEqual({ url: "https://example.org/read", type: "article" });
  });

  it("suggests stdin on systems without the macOS clipboard", async () => {
    Object.defineProperty(process, "platform", { value: "linux" });
    await expect(runOpenworks(["--clipboard"])).rejects.toThrow(/macOS.*openworks -/);
    expect(mocks.clipboard).not.toHaveBeenCalled();
  });

  it("cleans up a partially written screenshot without falling back to pasted text", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    mocks.clipboard.mockImplementationOnce((_, args) => {
      writeFileSync(args[2], "partial");
      throw new Error("write failed");
    });
    await expect(runOpenworks(["--clipboard"])).rejects.toThrow(/Save the image/);
    expect(existsSync(mocks.clipboard.mock.calls[0][1][2])).toBe(false);
    expect(mocks.clipboard).toHaveBeenCalledOnce();
    expect(request).not.toHaveBeenCalled();
  });
});

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadWorkerEnv, parseEnvFile, resolveConvexUrl, resolveDeployment } from "../src/env.ts";

const nowhere = "/nonexistent-dir-for-tests";

describe("parseEnvFile", () => {
  it("reads plain assignments", () => {
    expect(parseEnvFile("A=1\nB=two")).toEqual({ A: "1", B: "two" });
  });

  it("skips comments and blank lines", () => {
    expect(parseEnvFile("# note\n\nA=1\n  # indented\n")).toEqual({ A: "1" });
  });

  it("strips surrounding quotes, which the old regex readers kept", () => {
    expect(parseEnvFile("A=\"quoted\"\nB='single'")).toEqual({ A: "quoted", B: "single" });
  });

  it("strips a trailing comment from an unquoted value but keeps one inside quotes", () => {
    expect(parseEnvFile('A=val # note\nB="val # kept"')).toEqual({ A: "val", B: "val # kept" });
  });

  it("keeps a '#' that is not preceded by a space", () => {
    expect(parseEnvFile("A=frag#ment")).toEqual({ A: "frag#ment" });
  });

  it("keeps '=' inside a value", () => {
    expect(parseEnvFile("URL=https://x.dev/?a=b&c=d")).toEqual({ URL: "https://x.dev/?a=b&c=d" });
  });

  it("tolerates whitespace around the separator", () => {
    expect(parseEnvFile("  A  =  1  ")).toEqual({ A: "1" });
  });

  it("ignores a line with no '=' and one starting with '='", () => {
    expect(parseEnvFile("garbage\n=novalue\nA=1")).toEqual({ A: "1" });
  });
});

describe("the main worker's Convex deployment", () => {
  const url = "https://calm-otter-1.convex.cloud";

  it("uses the cloud name without guessing dev or prod and passes it to child processes", () => {
    const env = { CONVEX_URL: url };
    expect(resolveDeployment(nowhere, env)).toBe("calm-otter-1");
    expect(loadWorkerEnv(nowhere, env)).toEqual({ url, deployment: "calm-otter-1" });
    expect(env).toHaveProperty("CONVEX_DEPLOYMENT", "calm-otter-1");
  });

  it("resolves a URL in .env.local and respects an exported override", () => {
    const root = mkdtempSync(join(tmpdir(), "openworks-env-"));
    try {
      writeFileSync(join(root, ".env.local"), `CONVEX_DEPLOYMENT=\nCONVEX_URL="${url}/"\n`);
      expect(loadWorkerEnv(root, {})).toEqual({ url: `${url}/`, deployment: "calm-otter-1" });
      const override = "https://quiet-lake-2.convex.cloud";
      expect(loadWorkerEnv(root, { CONVEX_URL: override })).toEqual({ url: override, deployment: "quiet-lake-2" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps the explicit deployment for both cloud and custom URLs", () => {
    expect(loadWorkerEnv(nowhere, { CONVEX_URL: url, CONVEX_DEPLOYMENT: "prod:calm-otter-1" })).toEqual({
      url,
      deployment: "prod:calm-otter-1",
    });
    const env = { CONVEX_URL: "https://backend.test", CONVEX_DEPLOYMENT: "dev:quiet-lake-2" };
    expect(loadWorkerEnv(nowhere, env)).toEqual({ url: env.CONVEX_URL, deployment: "dev:quiet-lake-2" });
  });

  it("still allows CLI access without an HTTP URL", () => {
    expect(loadWorkerEnv(nowhere, { CONVEX_DEPLOYMENT: "local:local-example" })).toEqual({
      url: null,
      deployment: "local:local-example",
    });
  });

  it.each([
    undefined,
    "http://localhost:3210",
    "https://backend.test",
    "https://calm-otter-1.convex.site",
    `${url}.example.org`,
    `${url}/api/query`,
    `${url}?key=example`,
    "not a URL",
  ])("asks for a deployment at startup when the URL is %s", (value) => {
    expect(() => loadWorkerEnv(nowhere, { CONVEX_URL: value })).toThrow(/CONVEX_DEPLOYMENT.*\.env\.local/);
  });
});

describe("resolveConvexUrl", () => {
  it("uses the checkout's deployment when only .env.local sets it", () => {
    const root = mkdtempSync(join(tmpdir(), "openworks-env-"));
    try {
      writeFileSync(join(root, ".env.local"), 'CONVEX_DEPLOYMENT="dev:example"\n');
      expect(resolveDeployment(root, {})).toBe("dev:example");
      expect(resolveConvexUrl(root, {})).toBe("https://example.convex.cloud");
      const env = { CONVEX_DEPLOYMENT: "prod:other" };
      expect(resolveDeployment(root, env)).toBe("prod:other");
      expect(resolveConvexUrl(root, env)).toBe("https://other.convex.cloud");

      writeFileSync(join(root, ".env.local"), "CONVEX_URL=https://backend.test # explicit URL\n");
      expect(resolveConvexUrl(root, env)).toBe("https://backend.test");
      expect(resolveConvexUrl(root, { CONVEX_URL: "https://override.test" })).toBe("https://override.test");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("prefers CONVEX_URL", () => {
    expect(resolveConvexUrl(nowhere, { CONVEX_URL: "https://a.convex.cloud" })).toBe("https://a.convex.cloud");
  });

  it("derives the url from a dev deployment name", () => {
    expect(resolveConvexUrl(nowhere, { CONVEX_DEPLOYMENT: "dev:example-deployment-123" })).toBe(
      "https://example-deployment-123.convex.cloud",
    );
  });

  it("derives it from a prod deployment name too", () => {
    expect(resolveConvexUrl(nowhere, { CONVEX_DEPLOYMENT: "prod:calm-otter-1" })).toBe(
      "https://calm-otter-1.convex.cloud",
    );
  });

  it("returns null rather than a malformed url when nothing resolves", () => {
    expect(resolveConvexUrl(nowhere, {})).toBeNull();
    expect(resolveConvexUrl(nowhere, { CONVEX_DEPLOYMENT: "example-deployment-123" })).toBeNull();
  });
});

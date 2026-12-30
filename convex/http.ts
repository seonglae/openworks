import { stripTrackingFromText, stripTrackingParams } from "@openworks/core";
import { CAPTURE_TYPES, type CaptureKind } from "@openworks/domain";
import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { exchangeNotionCode } from "./connectors";

// Only the deployment needs the workspace key. Check both settings before
// accepting bytes so a disabled connection cannot leave an orphaned upload.
function ingestKey(request: Request) {
  const secret = process.env.SCREENSHOT_INGEST_SECRET;
  const key = process.env.OPENWORKS_SERVICE_KEY;
  if (!secret || !key) return new Response("ingest disabled", { status: 503 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("unauthorized", { status: 401 });
  }
  return key;
}

function captureType(kind: unknown): CaptureKind | undefined {
  return kind === "screenshot" ? "article" : CAPTURE_TYPES.find((type) => type === kind);
}

const ingestShare = httpAction(async (ctx, request) => {
  const serviceKey = ingestKey(request);
  if (serviceKey instanceof Response) return serviceKey;
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || !("type" in body)) return new Response("invalid share", { status: 400 });
  const type = captureType(body.type);
  const link = "url" in body ? body.url : "";
  const text = "content" in body ? body.content : "";
  if (!type || typeof link !== "string" || typeof text !== "string" || !(link.trim() || text.trim())) {
    return new Response("expected a type and a link or text", { status: 400 });
  }

  const url = stripTrackingParams(link.trim());
  if (url && !isWebLink(url)) return new Response("invalid link", { status: 400 });
  const content = stripTrackingFromText(text.trim());
  const id = request.headers.get("X-Share-Id");
  const result = await ctx.runMutation(internal.share.capture, {
    serviceKey,
    type,
    url,
    content,
    shareId: id ? `share:${id}` : undefined,
  });
  return Response.json(result);
});

function isWebLink(value: string) {
  if (!/^https?:\/\/\S+$/i.test(value)) return false;
  try {
    const link = new URL(value);
    return !link.username && !link.password;
  } catch {
    return false;
  }
}

const ingestScreenshot = httpAction(async (ctx, request) => {
  const serviceKey = ingestKey(request);
  if (serviceKey instanceof Response) return serviceKey;
  const type = captureType(request.headers.get("X-Openworks-Kind") ?? "screenshot");
  if (!type) return new Response("invalid image type", { status: 400 });
  const image = await request.blob();
  if (!image.size) return new Response("empty body", { status: 400 });
  const id = request.headers.get("X-Screenshot-Id");
  const contentType = request.headers.get("content-type") ?? "application/octet-stream";
  const imageId = await ctx.storage.store(new Blob([image], { type: contentType }));
  const result = await ctx.runMutation(internal.share.capture, {
    serviceKey,
    type,
    url: "",
    content: "",
    imageId,
    shareId: id ? `screenshot:${id}` : undefined,
  });
  return Response.json(result);
});

// Where Notion sends the owner back after they pick pages to share. There is
// no session here: the state Notion carries back is the proof that this
// deployment started the sign-in, and it works once. Every outcome but a
// forged or stale state returns to the page the sign-in began on, with
// `connector=` saying how it went, since an error page would strand the owner
// outside the app.
const notionCallback = httpAction(async (ctx, request) => {
  const params = new URL(request.url).searchParams;
  const state = params.get("state");
  const returnTo = state
    ? await ctx.runMutation(internal.connectors.consumeState, { provider: "notion", state })
    : null;
  if (!returnTo) return new Response("unknown or expired sign-in", { status: 400 });
  const back = (outcome: string) => {
    const url = new URL(returnTo);
    url.searchParams.set("connector", outcome);
    return new Response(null, { status: 302, headers: { Location: url.toString() } });
  };
  const code = params.get("code");
  if (!code) return back("notion-denied");
  try {
    await ctx.runMutation(internal.connectors.saveNotion, { auth: "oauth", ...(await exchangeNotionCode(code)) });
  } catch {
    return back("notion-error");
  }
  return back("notion");
});

const http = httpRouter();
http.route({ path: "/share", method: "POST", handler: ingestShare });
http.route({ path: "/screenshot", method: "POST", handler: ingestScreenshot });
http.route({ path: "/oauth/notion/callback", method: "GET", handler: notionCallback });
export default http;

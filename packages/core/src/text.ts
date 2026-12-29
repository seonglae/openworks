// Cutting a JavaScript string cuts UTF-16 code units, so a cut that lands
// between the halves of a surrogate pair leaves a lone surrogate. Convex's
// response serializer rejects those outright ("unexpected end of hex escape"),
// which took down newsletter search for any page holding an emoji at the
// boundary. A trailing low surrogate is already complete: its high half is
// inside the slice.
export function truncateSafe(text: string, max: number): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

const TRACKING_PARAM = /^(?:utm_.*|gclid|fbclid|mc_cid|mc_eid|ck_subscriber_id|igsh|igshid|ref|source|s|r)$/i;

// Decode only the names. Re-encoding the rest can change signed URLs, repeated
// parameters and fragments that contain a second query.
export function stripTrackingParams(url: string): string {
  const query = url.indexOf("?");
  const hash = url.indexOf("#");
  if (query < 0 || (hash >= 0 && hash < query)) return url;

  const fields = url.slice(query + 1, hash < 0 ? undefined : hash).split("&");
  const atRoot = /^https?:\/\/[^/]+\/?$/i.test(url.slice(0, query));
  const hasTab = fields.some((field) => field.startsWith("tab="));
  const kept = fields.filter((field) => {
    let key = field.split("=", 1)[0];
    try {
      key = decodeURIComponent(key);
    } catch {
      return true;
    }
    // A site search can use /?s=, and a tab's source filter selects content.
    if ((key === "s" && atRoot) || (key === "source" && hasTab)) return true;
    return !TRACKING_PARAM.test(key);
  });
  if (kept.length === fields.length) return url;
  const search = kept.join("&");
  return url.slice(0, query) + (search ? `?${search}` : "") + (hash < 0 ? "" : url.slice(hash));
}

export function stripTrackingFromText(text: string): string {
  return text.replace(/https?:\/\/[^\s<>"']+?(?=[\s<>"']|,https?:\/\/|$)/gi, (match) => {
    // Keep punctuation after the link even if its last parameter disappears.
    const url = match.replace(/[.,!;:)?\]]+$/, "");
    return stripTrackingParams(url) + match.slice(url.length);
  });
}

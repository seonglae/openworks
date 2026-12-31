import { useState } from "react";
import { ConvexError } from "convex/values";
import { useUiText } from "./useUiText.ts";

export type OpenNotion = (apply: () => Promise<{ url: string } | null>) => Promise<void>;

export function NotionFailure({ error, fallback }: { error: unknown; fallback?: string }) {
  const { t } = useUiText();
  const data = error instanceof ConvexError ? error.data : null;
  if (
    data?.code !== "duplicatePage" ||
    typeof data.message !== "string" ||
    typeof data.url !== "string" ||
    !data.url.startsWith("https://")
  )
    return fallback ?? t("notionFailed");
  return (
    <>
      {data.message}{" "}
      <a className="underline" target="_blank" rel="noreferrer" href={data.url}>
        {t("openNotion")}
      </a>
    </>
  );
}

export function useNotionTab() {
  const { t } = useUiText();
  const [fallback, setFallback] = useState<string | null>(null);

  // Only the click can open a tab. The address of the new block arrives later.
  const openNotion: OpenNotion = async (apply) => {
    setFallback(null);
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    try {
      const result = await apply();
      if (!result?.url) tab?.close();
      else if (!tab || tab.closed) setFallback(result.url);
      else tab.location.href = result.url;
    } catch (error) {
      tab?.close();
      throw error;
    }
  };

  const notionLink = fallback && (
    <a className="block py-2 text-sm text-rust underline" target="_blank" rel="noreferrer" href={fallback}>
      {t("openNotion")}
    </a>
  );
  return { openNotion, notionLink };
}

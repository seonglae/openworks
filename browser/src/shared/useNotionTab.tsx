import { useState } from "react";
import { useUiText } from "./useUiText.ts";

export type OpenNotion = (apply: () => Promise<{ url: string } | null>) => Promise<void>;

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

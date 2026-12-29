import { createContext, useContext } from "react";
import { uiLabel, type UiLabelKey, type UiLanguage } from "@openworks/domain";

// Share the shell's cached language instead of subscribing once per row and badge.
export const UiLanguageContext = createContext<UiLanguage>("en");

export function useUiText() {
  const lang = useContext(UiLanguageContext);
  const t = (key: UiLabelKey, value?: string | number) => {
    const label = uiLabel(key, lang);
    return value === undefined ? label : label.replace("{value}", () => String(value));
  };
  return { lang, t };
}

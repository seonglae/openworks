import { useState } from "react";
import type { Doc } from "../../../convex/_generated/dataModel";
import { Md } from "../components/markdown";
import { useUiText } from "./useUiText.ts";

type Picture = NonNullable<Doc<"jobs">["figure"]>;

export function StoryPicture({ picture, compact = false }: { picture: Picture; compact?: boolean }) {
  const { t } = useUiText();
  const [failed, setFailed] = useState(false);
  const { url, width, height, caption } = picture;
  if (failed) return null;
  return (
    <figure className={compact ? "min-w-0" : "my-3"}>
      <a href={url} aria-label={t("viewPicture")} target="_blank" rel="noreferrer" className="block cursor-zoom-in">
        <img
          src={url}
          alt={caption ?? ""}
          width={width}
          height={height}
          loading="lazy"
          referrerPolicy="no-referrer"
          className={`mx-auto h-auto max-w-full rounded-lg object-contain ${compact ? "max-h-[32dvh]" : ""}`}
          onError={() => setFailed(true)}
        />
      </a>
      {caption && (
        <figcaption className="mt-1.5 text-sm text-ink-3">
          <Md>{caption}</Md>
        </figcaption>
      )}
    </figure>
  );
}

import { useMutation } from "convex/react";
import { useEffect, useState, type ReactNode } from "react";
import { api } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { useUiText } from "../shared/useUiText";

export type DeclinedScreenshot = {
  jobId: Id<"jobs">;
  title: string;
  saved: Promise<boolean>;
};

const button = "rounded-full border border-rule px-3 py-1.5 text-sm hover:border-ink-3 disabled:opacity-50";

export function ScreenshotReview({
  job,
  images,
  children,
  onDecline,
  onClose,
  onUnarchive,
}: {
  job: Doc<"jobs">;
  images?: string[];
  children: ReactNode;
  onDecline?: (entry: DeclinedScreenshot) => void;
  onClose: () => void;
  onUnarchive?: (jobId: Id<"jobs">) => void;
}) {
  const { lang, t } = useUiText();
  const decide = useMutation(api.jobs.decideIntake);
  const discard = useMutation(api.jobs.discardIntake);
  const [type, setType] = useState<"article" | "paper">("article");
  const [busy, setBusy] = useState<"approve" | "decline" | "delete" | null>(null);
  const [failed, setFailed] = useState(false);
  const [broken, setBroken] = useState<string>();
  const jobId = job._id;
  const title = job.title || t("uploadedScreenshot");
  const image = images?.[0];

  const review = async (action: "approve" | "decline" | "delete") => {
    if (busy || (action === "delete" && !window.confirm(t("deleteScreenshot")))) return;
    setBusy(action);
    setFailed(false);
    try {
      if (action === "decline") {
        const saved = decide({ jobId, approve: false }).then(
          (result) => result === "declined",
          () => false,
        );
        onDecline?.({ jobId, title, saved });
        if (!(await saved)) {
          setFailed(true);
          return;
        }
      } else if (action === "delete") {
        await discard({ jobId });
      } else {
        await decide({ jobId, approve: true, type });
      }
      onClose();
    } catch {
      setFailed(true);
    } finally {
      setBusy(null);
    }
  };

  if (busy === "decline") return null;
  return (
    <div className="flex flex-col gap-3 px-2 py-4 sm:flex-row sm:items-center sm:gap-6">
      <div className="overflow-hidden rounded-xl border border-rule bg-paper-warm sm:w-1/2">
        {images === undefined ? (
          <div className="h-48 animate-pulse bg-ink/[0.07]" aria-label={t("loading")} />
        ) : image && image !== broken ? (
          <a href={image} target="_blank" rel="noopener noreferrer" aria-label={t("viewPicture")}>
            <img
              className="max-h-72 w-full object-cover object-top"
              src={image}
              alt={title}
              onError={() => setBroken(image)}
            />
          </a>
        ) : (
          <p className="p-6 text-center text-sm text-ink-3">{t("screenshotUnavailable")}</p>
        )}
      </div>
      <div className="min-w-0 flex-1 space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <strong className="truncate">{title}</strong>
          {children}
          <span className="mono text-xs text-ink-3">
            {new Date(job.createdAt).toLocaleString(lang, { dateStyle: "medium", timeStyle: "short" })}
          </span>
        </div>
        {job.archived ? (
          <button className={button} onClick={() => onUnarchive?.(jobId)}>
            {t("unarchive")}
          </button>
        ) : (
          <fieldset disabled={!!busy} className="space-y-3">
            <div className="inline-flex rounded-full bg-ink/5 p-1">
              {(["article", "paper"] as const).map((kind) => (
                <button
                  key={kind}
                  aria-pressed={type === kind}
                  onClick={() => setType(kind)}
                  className="rounded-full px-4 py-1 text-sm text-ink-3 aria-pressed:bg-paper aria-pressed:text-ink aria-pressed:shadow-sm"
                >
                  {t(kind)}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <button className={`${button} bg-ink text-paper`} onClick={() => review("approve")}>
                {t("approve")}
              </button>
              <button className={button} onClick={() => review("decline")}>
                {t("decline")}
              </button>
              <button className={`${button} text-rust`} onClick={() => review("delete")}>
                {t("delete")}
              </button>
            </div>
          </fieldset>
        )}
        {failed && (
          <p className="text-sm text-rust" role="alert">
            {t("decisionFailed")}
          </p>
        )}
      </div>
    </div>
  );
}

// The list drops the row as soon as Convex commits its archive.
export function ScreenshotUndo({ entry, close }: { entry: DeclinedScreenshot; close: () => void }) {
  const { t } = useUiText();
  const unarchive = useMutation(api.jobs.unarchive);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    void entry.saved.then((saved) => {
      if (!saved) close();
    });
  }, [entry, close]);
  const undo = async () => {
    setBusy(true);
    try {
      // A quick Undo must never reach the server before its decline.
      if (await entry.saved) await unarchive({ jobId: entry.jobId });
      close();
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };
  return (
    <div className="panel sticky top-2 z-20 mb-3 flex flex-wrap items-center gap-2 text-sm">
      <span className="min-w-0 flex-1 truncate" role="status">
        {t("declinedScreenshot", entry.title)}
      </span>
      {failed && (
        <span role="alert" className="text-rust">
          {t("decisionFailed")}
        </span>
      )}
      <button className={button} onClick={undo} disabled={busy}>
        {t("undo")}
      </button>
      <button className={button} onClick={close}>
        {t("close")}
      </button>
    </div>
  );
}

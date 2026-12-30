// Keep list state in the shell so switching between Dashboard and PRs
// doesn't repeat the same GitHub requests.
import { useState, useCallback, useEffect, useRef } from "react";
import { useAction } from "convex/react";
import { api } from "../../../convex/_generated/api";

export type PR = {
  id: number;
  repo: string;
  repoUrl: string;
  number: number;
  title: string;
  url: string;
  author: string;
  authorAvatar: string;
  labels: string[];
  draft: boolean;
  createdAt: string;
  updatedAt: string;
  comments: number;
  checksPass: number;
  checksTotal: number;
  checksState: "success" | "failure" | "pending" | "none" | "loading";
  detailsUnavailable?: boolean;
  mergeable: boolean | null;
  behindBy: number;
  changedFiles: number;
  commits: number;
  additions: number;
  deletions: number;
  branch: string;
};

type Checks = {
  checksPass: number;
  checksTotal: number;
  checksState: string;
  mergeable?: boolean;
  mergeableState?: string;
};

export function usePRData() {
  const fetchPRs = useAction(api.github.listOpenPRs);
  const fetchPRDetails = useAction(api.github.listPRDetails);
  const getChecks = useAction(api.github.getChecks);
  const [grouped, setGrouped] = useState<Record<string, PR[]> | null>(() => {
    try {
      const cached = localStorage.getItem("cache:github:openPRs");
      return cached ? (JSON.parse(cached) as Record<string, PR[]>) : null;
    } catch {
      return null;
    }
  });
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<"list" | "details" | null>(null);
  const [checks, setChecks] = useState<Record<number, Checks>>({});
  const requested = useRef(new Set<number>());
  const fetching = useRef(false);

  const load = useCallback(async () => {
    if (fetching.current) return;
    fetching.current = true;
    setError(null);
    setLoading(true);
    let data: Record<string, PR[]> | null = null;
    try {
      data = (await fetchPRs({})) as Record<string, PR[]>;
    } catch (e) {
      console.error(e);
    }
    // Even a failed refresh supersedes checks and details still in flight.
    requested.current = new Set();
    setChecks({});
    setGrouped(data);
    setLoaded(!!data);
    setError(data ? null : "list");
    fetching.current = false;
    setLoading(false);
    // Second pass, after the list is on screen: mergeable / diffstat / branch
    // each cost a per-PR request against GitHub, and none of them is worth
    // holding the list back for.
    if (!data) return;
    const current = requested.current;
    const prs = Object.values(data)
      .flat()
      .map((p) => ({ repo: p.repo, number: p.number }));
    if (prs.length === 0) return;
    try {
      const details = await fetchPRDetails({ prs });
      if (current !== requested.current) return;
      const byKey = new Map(details.map((d) => [`${d.repo}#${d.number}`, d]));
      setGrouped((prev) => {
        if (!prev) return prev;
        const next: Record<string, PR[]> = {};
        for (const [repo, list] of Object.entries(prev)) {
          next[repo] = list.map((p) => {
            const d = byKey.get(`${p.repo}#${p.number}`);
            return d ? { ...p, ...d } : p;
          });
        }
        return next;
      });
    } catch (e) {
      if (current === requested.current) setError("details");
      console.error(e);
    }
  }, [fetchPRs, fetchPRDetails]);

  // The PR tab needs checks for expanded repos. Dashboard needs the whole
  // queue. Share requests across both, with a fresh set on each list refresh.
  const loadChecks = useCallback(
    (prs: PR[]) => {
      const current = requested.current;
      let cancelled = false;
      async function fetchMissing() {
        const missing = prs.filter((pr) => !current.has(pr.id));
        while (missing.length && !cancelled) {
          const batch = missing.splice(0, 8);
          for (const pr of batch) current.add(pr.id);
          const results = await Promise.all(
            batch.map(async ({ repo, number, id }) => {
              try {
                return [id, await getChecks({ repo, number })] as const;
              } catch {
                return [id, { checksPass: 0, checksTotal: 0, checksState: "unavailable" }] as const;
              }
            }),
          );
          if (current !== requested.current) return;
          setChecks((prev) => ({ ...prev, ...Object.fromEntries(results) }));
        }
      }
      void fetchMissing();
      return () => {
        cancelled = true;
      };
    },
    [getChecks],
  );

  useEffect(() => {
    if (!grouped) return;
    try {
      localStorage.setItem("cache:github:openPRs", JSON.stringify(grouped));
    } catch {}
  }, [grouped]);

  const removePR = useCallback((repo: string, prId: number) => {
    setGrouped((prev) => {
      if (!prev) return prev;
      const updated = { ...prev };
      if (updated[repo]) {
        updated[repo] = updated[repo].filter((p) => p.id !== prId);
        if (updated[repo].length === 0) delete updated[repo];
      }
      return updated;
    });
  }, []);

  return { grouped, loading, loaded, error, load, removePR, checks, setChecks, loadChecks };
}

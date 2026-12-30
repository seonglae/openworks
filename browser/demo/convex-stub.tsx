import type { ReactNode } from "react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { paginated, queries } from "./fixtures";

// The demo build swaps this in for `convex/react`, so the app runs with no
// deployment behind it. Every hook the shell and the views use is answered
// from fixtures keyed by the function name the `api` proxy resolves to, which
// is the same trick the component tests use. Anything not in the fixture map
// returns undefined, which every view already treats as "still loading" and
// renders its own empty state for.

export function useQuery(ref: FunctionReference<"query">, args?: unknown) {
  if (args === "skip") return undefined;
  const fixture = queries[getFunctionName(ref)];
  return typeof fixture === "function" ? fixture(args) : fixture;
}

export function usePaginatedQuery(ref: FunctionReference<"query">, args?: unknown) {
  const fixture = paginated[getFunctionName(ref)];
  const results = args === "skip" ? [] : typeof fixture === "function" ? fixture(args) : (fixture ?? []);
  return { results, status: "Exhausted", isLoading: false, loadMore: () => {} };
}

const noop = async () => undefined;
const noPullRequests = async () => ({});

export const useMutation = () => noop;
export const useAction = (ref: never) => (getFunctionName(ref) === "github:listOpenPRs" ? noPullRequests : noop);
export const useConvex = () => ({ query: noop, mutation: noop, action: noop });
export const useConvexAuth = () => ({ isLoading: false, isAuthenticated: true });

export function ConvexProvider({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

export class ConvexReactClient {}

import { render, screen } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  const queries: Record<string, unknown> = {
    "settings:whoami": { authenticated: true, isOwner: true },
    "research:listByKind": [{ _id: "r1", slug: "clouds", title: "Cloud cover", kind: "own", phase: "ideation" }],
    "comments:listForTarget": [{ _id: "c1", body: "First observation", authorId: "reader", createdAt: 1 }],
  };
  const noop = async () => undefined;
  return {
    ConvexReactClient: class {},
    ConvexProvider: ({ children }: PropsWithChildren) => children,
    useQuery: (ref: never, args: unknown) => (args === "skip" ? undefined : queries[getFunctionName(ref)]),
    useMutation: () => noop,
    useAction: () => noop,
    usePaginatedQuery: () => ({ results: [], status: "Exhausted" }),
  };
});
vi.mock("convex/react-clerk", () => ({ ConvexProviderWithClerk: ({ children }: PropsWithChildren) => children }));
vi.mock("@clerk/clerk-react", () => ({
  ClerkProvider: ({ children }: PropsWithChildren) => <div data-testid="clerk">{children}</div>,
  SignedIn: ({ children }: PropsWithChildren) => children,
  SignedOut: () => null,
  SignInButton: () => null,
  UserButton: () => <button>Account</button>,
  useAuth: vi.fn(),
}));
vi.mock("../src/DrawingsView", () => ({ DrawingsView: () => null }));
vi.mock("../src/AutomationRunner", () => ({ default: () => null }));
// Let Testing Library clean up the root created by the browser entry point.
vi.mock("react-dom/client", () => ({ createRoot: () => ({ render }) }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function openProject(host: string, serviceKey: string, dev = true) {
  vi.resetModules();
  vi.spyOn(location, "hostname", "get").mockReturnValue(host);
  vi.stubEnv("DEV", dev);
  vi.stubEnv("VITE_CONVEX_URL", "https://workspace.test");
  vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", "pk_test_browser");
  vi.stubEnv("VITE_OPENWORKS_SERVICE_KEY", serviceKey);
  window.history.replaceState(null, "", "/?research=clouds");
  await import("../src/main");
}

it.each(["localhost", "127.0.0.1", "[::1]"])("opens %s with both keys and keeps comments read-only", async (host) => {
  await openProject(host, "local-key");
  expect(screen.getByText("First observation")).toBeVisible();
  expect(screen.queryByTestId("clerk")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Account" })).not.toBeInTheDocument();
  expect(screen.getByText(/Comments are read-only/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "reply" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "post" })).not.toBeInTheDocument();
});

it.each([
  { mode: "without the service key", host: "localhost", serviceKey: "", dev: true },
  { mode: "away from loopback", host: "workspace.test", serviceKey: "local-key", dev: true },
  { mode: "in production", host: "localhost", serviceKey: "local-key", dev: false },
])("keeps account and comment controls inside Clerk $mode", async ({ host, serviceKey, dev }) => {
  await openProject(host, serviceKey, dev);
  expect(screen.getByTestId("clerk")).toContainElement(screen.getByRole("button", { name: "Account" }));
  expect(screen.getByRole("button", { name: "reply" })).toBeVisible();
  expect(screen.getByRole("button", { name: "post" })).toBeVisible();
});

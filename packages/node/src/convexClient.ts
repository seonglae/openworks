export type ConvexResult = { status: string; value?: unknown; errorMessage?: string };

export type ConvexClientOptions = {
  // null when no deployment URL could be resolved, which sends every call
  // through cliFallback instead.
  url: string | null;
  serviceKey?: string;
  timeoutMs: number;
  // Used when url is null. Each worker spawns the convex CLI differently, so
  // the caller supplies it.
  cliFallback: (fn: string, args: unknown) => Promise<unknown>;
  // Shared with a caller's other transport so one path's discovery primes the
  // other's, saving a probe request per function.
  kindCache?: Map<string, string>;
  fetchImpl?: typeof fetch;
};

// The server says this when the path exists but was called on the wrong
// endpoint. It is the only error that means "try another kind".
const WRONG_KIND = /defined as (Query|Mutation|Action)/i;

const safeWrites = new Set(["jobs:setContent", "jobs:setProvider", "summaries:setProviderForJob"]);
class GatewayError extends Error {}

function transient(error: unknown) {
  const err = error as NodeJS.ErrnoException & { cause?: { code?: string } };
  return (
    error instanceof GatewayError ||
    err?.name === "AbortError" ||
    err?.name === "TimeoutError" ||
    (err?.name === "TypeError" && /^(fetch failed|failed to fetch)$/i.test(err.message)) ||
    /^(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|EPIPE|UND_ERR_(?:SOCKET|CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT))$/.test(
      err?.cause?.code ?? err?.code ?? "",
    )
  );
}

// Share the cooldown across clients. Only one waiter tests recovery, even
// when a whole sweep was in flight when the connection dropped.
class Recovery {
  private next = 0;
  private probe?: Promise<void>;

  async attempt<T>(request: () => Promise<T>) {
    while (this.probe) await this.probe;
    let finish: (() => void) | undefined;
    if (this.next) {
      this.probe = new Promise<void>((resolve) => {
        finish = resolve;
      });
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, this.next - Date.now())));
    }
    try {
      const result = await request();
      if (finish) this.next = 0;
      return result;
    } catch (error) {
      if (transient(error)) this.next = Date.now() + 1000;
      else if (finish) this.next = 0;
      throw error;
    } finally {
      if (finish) {
        this.probe = undefined;
        finish();
      }
    }
  }
}
const recoveries = new Map<string, Recovery>();

async function readResponse(fn: string, response: Response) {
  let data: ConvexResult | undefined;
  try {
    data = (await response.json()) as ConvexResult;
  } catch (e) {
    if (!(e instanceof SyntaxError) || response.status < 400) throw e;
  }
  if (data?.status === "success" && !(response.status >= 400)) return data.value ?? null;
  const message = data?.errorMessage ?? `HTTP ${response.status}`;
  // 560 denotes a handler failure. Treat auth, validation and missing
  // functions as permanent even through a proxy that returns 500.
  const permanent =
    /\b(?:auth|unauthorized|unauthenticated|forbidden|authentication|authorization|ArgumentValidationError|validation)\b|could not find (?:public )?function/i;
  const temporary =
    response.status >= 500 && response.status !== 560 && !WRONG_KIND.test(message) && !permanent.test(message);
  throw new (temporary ? GatewayError : Error)(`${fn}: ${message}`);
}

export function createConvexClient(opts: ConvexClientOptions) {
  const kindOf = opts.kindCache ?? new Map<string, string>();
  const doFetch = opts.fetchImpl ?? fetch;
  const url = opts.url?.replace(/\/+$/, "");
  const recovery = recoveries.get(url ?? "") ?? new Recovery();
  if (url) recoveries.set(url, recovery);

  return async function convex(fn: string, args: Record<string, unknown> = {}): Promise<unknown> {
    const withKey = opts.serviceKey && args.serviceKey == null ? { ...args, serviceKey: opts.serviceKey } : args;
    if (!url) return opts.cliFallback(fn, withKey);
    const body = JSON.stringify({ path: fn, args: withKey, format: "json" });
    let kind = kindOf.get(fn) ?? "query";
    const tried = new Set<string>();
    let retried = false;
    for (;;) {
      tried.add(kind);
      try {
        const value = await recovery.attempt(async () => {
          const response = await doFetch(`${url}/api/${kind}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
            signal: AbortSignal.timeout(opts.timeoutMs),
          });
          return readResponse(fn, response);
        });
        kindOf.set(fn, kind);
        return value;
      } catch (error) {
        if (transient(error)) {
          const safe = kind === "query" || (kind === "mutation" && safeWrites.has(fn));
          if (retried || !safe || /(?:^|:)claim/i.test(fn)) throw error;
          retried = true;
          continue;
        }
        const actual = error instanceof Error && error.message.match(WRONG_KIND)?.[1]?.toLowerCase();
        if (!actual || tried.has(actual)) throw error;
        kind = actual;
        kindOf.set(fn, kind);
      }
    }
  };
}

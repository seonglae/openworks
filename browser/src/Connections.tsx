import { useAction, useMutation, useQuery } from "convex/react";
import { Check, Loader2, Plug, RefreshCw, Trash2 } from "lucide-react";
import { useState } from "react";
import {
  connectorsFor,
  normalizeNewsletterSender,
  type ConnectorDirection,
  type ConnectorType,
  type UiLanguage,
} from "@openworks/domain";
import { api } from "../../convex/_generated/api";
import { ConnectorIcon } from "./ConnectorIcons";

// Each connector type's own way in: Notion through its sign-in or a pasted
// token, a vault by its folder, Gmail and GitHub through the CLI the worker
// runs. Settings and the onboarding draw the same cards.

export const OUTPUT_LANGUAGES = [
  { code: "en", label: "English" },
  { code: "ko", label: "한국어" },
  { code: "ja", label: "日本語" },
  { code: "zh", label: "中文" },
];

const WORDS = {
  ko: {
    signIn: "Notion으로 로그인",
    noOAuth: "Notion 로그인은 아직 준비되지 않았어요. 아래 integration token으로 연결하세요.",
    tokenHint: "Notion Developer portal에서 internal connection을 만들고, 쓸 페이지에 추가하세요",
    connect: "연결",
    save: "저장",
    disconnect: "연결 해제",
    deploymentToken: "배포 토큰",
    rootHint: "이 페이지 아래에서만 수정을 제안해요.",
    clearRoot: "루트 해제",
    language: "제안 언어",
    pageName: "페이지 이름",
    search: "검색",
    noPages: "검색 결과가 없어요. 페이지 접근 권한을 확인하세요.",
    saveFailed: "설정을 저장하지 못했어요.",
    excluded: "쓰기에서 제외한 페이지",
    excludeHint:
      "제외한 페이지도 읽을 수 있어요. 데이터베이스를 제외하면 새 페이지 추가만 막아요. 기존 페이지와 하위 페이지는 따로 제외하세요.",
    page: "페이지 또는 데이터베이스 URL이나 ID",
    exclude: "제외",
    allow: "쓰기 허용",
    useEnv: "NOTION_TOKEN 사용",
    now: "지금",
    envSwitch: "다른 방법으로 연결",
    vaultHint: "worker가 도는 컴퓨터에 있는 vault 폴더",
    check: "확인",
    install: "설치",
    ghLogin: "GitHub 로그인",
    sender: "뉴스레터 발신자",
    addSender: "발신자 추가",
    removeSender: "삭제",
    intakeOff: "자동 수집이 꺼져 있어요.",
    intakeHint:
      "추가한 발신자에게서 새로 온 메일 중 읽지 않은 메일을 에이전트가 확인해요. 뉴스레터만 목록에 추가하고 읽음으로 표시해요.",
    invalidSender: "이름 없이 이메일 주소 하나만 입력하세요.",
    removeFailed: "발신자를 삭제하지 못했어요. 다시 시도하세요.",
    alwaysOn: "항상 켜짐",
    connected: "연결됨",
    connectOnly: "연결됨 · 읽기/쓰기 준비 중",
    notConnected: "연결 안 됨",
    checking: "확인 중",
    failed: "확인 실패",
    iphone: "iPhone에서 앱에 로그인하면 여기 바로 연결됨으로 바뀝니다.",
    lastUpload: "마지막 스크린샷",
    title: "연결 · Connections",
    sub: "어디서 들어오고 어디로 나가는지",
    input: "Input · 들어오는 것",
    output: "Output · 나가는 것",
  },
  en: {
    signIn: "Sign in with Notion",
    noOAuth: "Notion sign-in is not set up yet. Connect with an integration token below.",
    tokenHint: "Make an internal connection in Notion's Developer portal and add it to the pages it should write to",
    connect: "Connect",
    save: "Save",
    disconnect: "Disconnect",
    deploymentToken: "Deployment token",
    rootHint: "Suggest inserts only on pages under this one.",
    clearRoot: "Clear root",
    language: "Suggestion language",
    pageName: "Page name",
    search: "Search",
    noPages: "No pages found. Check page access in Notion.",
    saveFailed: "Could not save these settings.",
    excluded: "Excluded pages",
    excludeHint:
      "Openworks can still read excluded pages. Excluding a database stops Openworks from creating pages there. Exclude existing pages and subpages separately.",
    page: "Page or database URL or ID",
    exclude: "Exclude",
    allow: "Allow writes",
    useEnv: "Use NOTION_TOKEN",
    now: "Now",
    envSwitch: "Connect another way",
    vaultHint: "The vault's folder on the computer where the worker runs",
    check: "Check",
    install: "Install",
    ghLogin: "Sign in to GitHub",
    sender: "Newsletter sender",
    addSender: "Add sender",
    removeSender: "Remove",
    intakeOff: "Automatic intake is off.",
    intakeHint:
      "An agent checks new unread mail from each address you add. Only newsletter editions join the queue and get marked as read.",
    invalidSender: "Enter one email address without a display name.",
    removeFailed: "Could not remove this sender. Try again.",
    alwaysOn: "Always on",
    connected: "Connected",
    connectOnly: "Connected · read and write coming",
    notConnected: "Not connected",
    checking: "Checking",
    failed: "Check failed",
    iphone: "Sign in to the iPhone app and this shows as connected right away.",
    lastUpload: "Last screenshot",
    title: "Connections",
    sub: "where content comes in and where it goes",
    input: "Input",
    output: "Output",
  },
};

type Tone = "on" | "off" | "busy" | "bad";

const TONE: Record<Tone, string> = {
  on: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  off: "bg-ink/5 text-ink-3",
  busy: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  bad: "bg-red-500/15 text-red-700 dark:text-red-300",
};

function Pill({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return <span className={`mono text-[11px] rounded-full px-2 py-0.5 ${TONE[tone]}`}>{children}</span>;
}

const button =
  "mono text-[11px] rounded-full px-2.5 py-1 border border-ink/15 text-ink-2 hover:text-ink hover:border-ink/30 disabled:text-ink-4 flex items-center gap-1";

function Field({
  label,
  placeholder,
  action,
  onSubmit,
  secret,
}: {
  label?: string;
  placeholder: string;
  action: string;
  onSubmit: (value: string) => Promise<unknown>;
  secret?: boolean;
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (!value.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(value.trim());
      setValue("");
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^.*Uncaught Error: /, "").split("\n")[0] : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <input
          aria-label={label}
          type={secret ? "password" : "text"}
          value={value}
          placeholder={placeholder}
          autoComplete="off"
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void submit()}
          className="flex-1 min-w-0 rounded-lg bg-paper-warm/40 border border-ink/10 px-2 py-1 mono text-[12px] text-ink outline-none focus:border-ink/40"
        />
        <button onClick={() => void submit()} disabled={busy || !value.trim()} className={button}>
          {busy ? <Loader2 size={11} className="animate-spin" /> : <Plug size={11} />}
          {action}
        </button>
      </div>
      {error && <div className="text-[12px] text-red-600 dark:text-red-400">{error}</div>}
    </div>
  );
}

function NotionConnect({ returnTo, lang }: { returnTo: string; lang: UiLanguage }) {
  const t = WORDS[lang];
  const rows = useQuery(api.connectors.list, {});
  const row = rows?.find((r) => r.type === "notion");
  const hasEnv = useQuery(api.connectors.hasEnvNotion, row ? "skip" : {});
  const adopt = useMutation(api.connectors.adoptEnvNotion);
  const [envError, setEnvError] = useState<string>();
  const begin = useAction(api.connectors.beginNotionOAuth);
  const paste = useAction(api.connectors.connectNotionToken);
  const setConfig = useMutation(api.connectors.setNotionConfig);
  const setExclusion = useMutation(api.connectors.setNotionExclusion);
  const search = useAction(api.notion.searchPages);
  const [pages, setPages] = useState<{ id: string; name: string }[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const remove = useMutation(api.connectors.remove);
  const [noOAuth, setNoOAuth] = useState(false);
  const [starting, setStarting] = useState(false);

  const signIn = async () => {
    setStarting(true);
    const started = await begin({ returnTo }).catch(() => null);
    if (started) window.location.assign(started.url);
    else {
      setNoOAuth(true);
      setStarting(false);
    }
  };

  const connect = (
    <div className="space-y-2">
      {hasEnv && !row && (
        <button className={button} onClick={() => void adopt({}).catch((e) => setEnvError(String(e)))}>
          <Plug size={11} />
          {t.useEnv}
        </button>
      )}
      {envError && (
        <div role="alert" className="text-[12px] text-red-600 dark:text-red-400">
          {envError}
        </div>
      )}
      <button onClick={() => void signIn()} disabled={starting} className={button}>
        {starting ? <Loader2 size={11} className="animate-spin" /> : <Plug size={11} />}
        {t.signIn}
      </button>
      {noOAuth && <div className="text-[12px] text-ink-3">{t.noOAuth}</div>}
      <Labelled label="Integration token" hint={t.tokenHint}>
        <Field placeholder="ntn_…" action={t.connect} secret onSubmit={(token) => paste({ token })} />
      </Labelled>
    </div>
  );

  if (!row) return connect;
  const disconnect = (
    <button onClick={() => void remove({ id: row._id })} className={`${button} ml-auto`}>
      <Trash2 size={11} /> {t.disconnect}
    </button>
  );
  if (row.status !== "connected")
    return (
      <div className="space-y-2">
        {disconnect}
        {connect}
      </div>
    );
  const excluded = row.config?.excludePages ?? [];
  const save = async (request: Promise<unknown>) => {
    setSaving(true);
    setFailed(false);
    try {
      await request;
      setPages(null);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-[13px] text-ink-2">
        <Check size={13} className="text-emerald-600" />
        {row.name}
        <span className="mono text-[11px] text-ink-4">
          {row.auth === "env" ? t.deploymentToken : row.auth === "oauth" ? "OAuth" : "integration token"}
        </span>
        {disconnect}
      </div>
      <Labelled
        label="Root page ID"
        hint={row.config?.rootPageId ? `${t.now}: ${row.config.rootPageId} · ${t.rootHint}` : t.rootHint}
      >
        <Field placeholder="page id" action={t.save} onSubmit={(rootPageId) => setConfig({ rootPageId })} />
        {row.config?.rootPageId && (
          <button className={button} disabled={saving} onClick={() => void save(setConfig({ rootPageId: "" }))}>
            {t.clearRoot}
          </button>
        )}
      </Labelled>
      <label className="flex items-center justify-between gap-2 text-[13px] text-ink-2">
        {t.language}
        <select
          value={row.config?.language || "en"}
          disabled={saving}
          onChange={(e) => void save(setConfig({ language: e.target.value }))}
          className="rounded-lg bg-paper-warm/40 border border-ink/10 px-2 py-1 text-ink"
        >
          {OUTPUT_LANGUAGES.map(({ code, label }) => (
            <option key={code} value={code}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <Labelled label={t.excluded} hint={t.excludeHint}>
        <Field placeholder={t.page} action={t.exclude} onSubmit={(page) => setExclusion({ page, excluded: true })} />
        {excluded.map(({ id, name }) => (
          <div key={id} className="flex items-center gap-2 text-[13px] text-ink-2">
            <span className="min-w-0 flex-1 truncate" title={id}>
              {name}
            </span>
            <button
              className={button}
              aria-label={`${t.allow} · ${name}`}
              disabled={saving}
              onClick={() => void save(setExclusion({ page: id, excluded: false }))}
            >
              {t.allow}
            </button>
          </div>
        ))}
        <Field
          placeholder={t.pageName}
          action={t.search}
          onSubmit={async (query) => {
            setPages(null);
            const matches = await search({ query });
            const key = (id: string) => id.replace(/-/g, "").toLowerCase();
            const blocked = new Set(excluded.map((page) => key(page.id)));
            setPages(matches.filter((m) => !blocked.has(key(m.id))).map((m) => ({ id: m.id, name: m.title })));
          }}
        />
        {pages?.map((page) => (
          <button
            key={page.id}
            className={button}
            disabled={saving}
            onClick={() => void save(setExclusion({ page: page.id, name: page.name, excluded: true }))}
          >
            {t.exclude} {page.name}
          </button>
        ))}
        {pages?.length === 0 && <p className="text-xs text-ink-3">{t.noPages}</p>}
      </Labelled>
      {failed && (
        <p role="alert" className="text-xs text-rust">
          {t.saveFailed}
        </p>
      )}
      {row.auth === "env" && (
        <details className="text-[12px] text-ink-3">
          <summary className="cursor-pointer hover:text-ink">{t.envSwitch}</summary>
          <div className="mt-2">{connect}</div>
        </details>
      )}
    </div>
  );
}

function ObsidianConnect({ lang }: { lang: UiLanguage }) {
  const t = WORDS[lang];
  const rows = useQuery(api.connectors.list, {});
  const add = useMutation(api.connectors.addObsidian);
  const remove = useMutation(api.connectors.remove);
  const vaults = rows?.filter((r) => r.type === "obsidian") ?? [];
  return (
    <div className="space-y-2">
      {vaults.map((r) => (
        <div key={r._id} className="flex items-center gap-2 text-[13px] text-ink-2">
          {r.status === "connected" ? (
            <Check size={13} className="text-emerald-600" />
          ) : r.status === "checking" ? (
            <Loader2 size={13} className="animate-spin text-ink-3" />
          ) : null}
          <span className="truncate">{r.config?.vaultPath}</span>
          {r.status === "error" && <span className="text-[12px] text-red-600 dark:text-red-400">{r.error}</span>}
          <button onClick={() => void remove({ id: r._id })} className={`${button} ml-auto`} aria-label="Remove vault">
            <Trash2 size={11} />
          </button>
        </div>
      ))}
      <Labelled label="Vault folder" hint={t.vaultHint}>
        <Field placeholder="~/Documents/Vault" action={t.connect} onSubmit={(vaultPath) => add({ vaultPath })} />
      </Labelled>
    </div>
  );
}

function NewsletterSenders({ lang }: { lang: UiLanguage }) {
  const t = WORDS[lang];
  const settings = useQuery(api.settings.get, {});
  const save = useMutation(api.settings.setNewsletterSender);
  const [failed, setFailed] = useState(false);
  if (!settings) return null;
  const senders = settings.newsletterIntake ?? [];
  const add = async (input: string) => {
    setFailed(false);
    const sender = normalizeNewsletterSender(input);
    if (!sender) throw new Error(t.invalidSender);
    await save({ sender, enabled: true });
  };
  const remove = async (sender: string) => {
    setFailed(false);
    try {
      await save({ sender, enabled: false });
    } catch {
      setFailed(true);
    }
  };
  return (
    <div className="space-y-2 pt-2">
      <Labelled label={t.sender} hint={senders.length ? t.intakeHint : t.intakeOff + " " + t.intakeHint}>
        <Field label={t.sender} placeholder="editor@example.org" action={t.addSender} onSubmit={add} />
      </Labelled>
      {senders.map(({ sender }) => (
        <div key={sender} className="flex items-center justify-between gap-2">
          <span className="mono text-[12px] text-ink-2 break-all">{sender}</span>
          <button className={button} onClick={() => void remove(sender)} aria-label={t.removeSender + " " + sender}>
            <Trash2 size={11} /> {t.removeSender}
          </button>
        </div>
      ))}
      {failed && (
        <div role="alert" className="text-[12px] text-red-600 dark:text-red-400">
          {t.removeFailed}
        </div>
      )}
    </div>
  );
}

function CliConnect({ cli, lang }: { cli: "gh" | "gws"; lang: UiLanguage }) {
  const t = WORDS[lang];
  const verifyKind = cli === "gh" ? "verify_gh" : "verify_gws";
  const latest = useQuery(api.setup.latestByKind, { kind: verifyKind });
  const request = useMutation(api.setup.request);
  const running = latest?.status === "pending" || latest?.status === "running";
  const result = latest?.result ? (JSON.parse(latest.result) as { installed?: boolean }) : null;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={() => void request({ kind: verifyKind })} disabled={running} className={button}>
          {running ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
          {t.check}
        </button>
        {result?.installed === false && (
          <button
            onClick={() => void request({ kind: cli === "gh" ? "install_gh" : "install_gws" })}
            disabled={running}
            className={button}
          >
            {t.install}
          </button>
        )}
        {cli === "gh" && (
          <button onClick={() => void request({ kind: "oauth_gh" })} disabled={running} className={button}>
            {t.ghLogin}
          </button>
        )}
      </div>
    </div>
  );
}

function Labelled({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <div className="mono text-[11px] uppercase tracking-wider text-ink-4">{label}</div>
      {children}
      <div className="text-[12px] text-ink-4">{hint}</div>
    </div>
  );
}

// The phones signed in, and when the last screenshot came; how to connect one
// when there is none.
function PhoneStatus({ lang }: { lang: UiLanguage }) {
  const t = WORDS[lang];
  const phone = useQuery(api.connectors.devices, {});
  if (!phone) return null;
  if (phone.devices.length === 0 && !phone.lastUpload) return <div className="text-[12px] text-ink-3">{t.iphone}</div>;
  return (
    <div className="space-y-1 text-[13px] text-ink-2">
      {phone.devices.map((d, i) => (
        <div key={i} className="flex items-center gap-2">
          <Check size={13} className="text-emerald-600" />
          {d.label}
        </div>
      ))}
      {phone.lastUpload && (
        <div className="text-[12px] text-ink-3">
          {t.lastUpload} · {new Date(phone.lastUpload).toLocaleString(lang === "ko" ? "ko-KR" : "en-GB")}
        </div>
      )}
    </div>
  );
}

// A connector's mark on a tile, the same in Settings and the onboarding.
export function ConnectorBadge({ type }: { type: string }) {
  return (
    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-ink/10 bg-paper text-ink">
      <ConnectorIcon type={type} size={17} />
    </span>
  );
}

// Whether a type is connected, from wherever its state lives: its row, the
// CLI login the worker last verified, or nothing to connect at all.
export function useConnectorState(lang: UiLanguage): (type: ConnectorType) => { tone: Tone; label: string } {
  const t = WORDS[lang];
  const rows = useQuery(api.connectors.list, {});
  const settings = useQuery(api.settings.get, {});
  const phone = useQuery(api.connectors.devices, {});
  return (type) => {
    if (type.auth.includes("none")) return { tone: "on", label: t.alwaysOn };
    if (type.key === "iphone") {
      const device = phone?.devices[0];
      if (device) return { tone: "on", label: `${t.connected} · ${device.label}` };
      return phone?.lastUpload ? { tone: "on", label: t.connected } : { tone: "off", label: t.notConnected };
    }
    if (type.key === "gmail" || type.key === "github") {
      const cli = type.key === "gmail" ? settings?.google : settings?.github;
      return cli?.loggedIn ? { tone: "on", label: t.connected } : { tone: "off", label: t.notConnected };
    }
    const mine = rows?.filter((r) => r.type === type.key) ?? [];
    if (mine.some((r) => r.status === "connected"))
      return { tone: "on", label: type.connectOnly ? t.connectOnly : t.connected };
    if (mine.some((r) => r.status === "checking")) return { tone: "busy", label: t.checking };
    if (mine.some((r) => r.status === "error")) return { tone: "bad", label: t.failed };
    return { tone: "off", label: t.notConnected };
  };
}

export function ConnectorCard({
  type,
  lang,
  returnTo,
  direction,
  open: initiallyOpen = false,
}: {
  type: ConnectorType;
  lang: UiLanguage;
  returnTo: string;
  direction?: ConnectorDirection;
  open?: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const state = useConnectorState(lang)(type);
  const body =
    type.key === "notion" ? (
      <NotionConnect returnTo={returnTo} lang={lang} />
    ) : type.key === "obsidian" ? (
      <ObsidianConnect lang={lang} />
    ) : type.key === "gmail" ? (
      <>
        <CliConnect cli="gws" lang={lang} />
        {direction !== "output" && <NewsletterSenders lang={lang} />}
      </>
    ) : type.key === "github" ? (
      <CliConnect cli="gh" lang={lang} />
    ) : type.key === "iphone" ? (
      <PhoneStatus lang={lang} />
    ) : null;
  return (
    <div className="rounded-xl border border-ink/10 bg-paper/60">
      <button
        onClick={() => setOpen((o) => !o)}
        disabled={!body}
        className="w-full flex items-center gap-3 px-3 py-2.5 text-left"
      >
        <ConnectorBadge type={type.key} />
        <div className="flex-1 min-w-0">
          <div className="text-[14px] text-ink">{type.label}</div>
          <div className="text-[12px] text-ink-3 truncate">{type.blurb[lang]}</div>
        </div>
        <Pill tone={state.tone}>{state.label}</Pill>
      </button>
      {open && body && <div className="px-3 pb-3 pt-1 border-t border-ink/5">{body}</div>}
    </div>
  );
}

export function ConnectionsSection({ lang }: { lang: UiLanguage }) {
  const t = WORDS[lang];
  const returnTo = `${window.location.origin}${window.location.pathname}?settings=connections`;
  const group = (direction: ConnectorDirection, title: string) => (
    <div className="space-y-2">
      <div className="mono text-[11px] uppercase tracking-wider text-ink-4">{title}</div>
      {connectorsFor(direction).map((t) => (
        <ConnectorCard key={`${direction}:${t.key}`} type={t} lang={lang} returnTo={returnTo} direction={direction} />
      ))}
    </div>
  );
  return (
    <div className="px-3 py-3 border-b border-ink/10 space-y-3">
      <div>
        <div className="serif text-sm text-ink">{t.title}</div>
        <div className="mono text-[11px] text-ink-4">{t.sub}</div>
      </div>
      {group("input", t.input)}
      {group("output", t.output)}
    </div>
  );
}

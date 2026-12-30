import { disconnect, layout, removeNode, type WorkflowDocument } from "@openworks/workflow";
import { useMutation, useQuery } from "convex/react";
import { useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { uiLabel, type UiLanguage } from "@openworks/domain";
import { Attachments } from "./workflows/Attachments";
import { Canvas } from "./workflows/Canvas";
import {
  action,
  insert,
  keepFields,
  kinds,
  newWorkflow,
  problemsFor,
  readDocument,
  type Edit,
  type Fields,
  type Selection,
} from "./workflows/editor";
import { Inspector } from "./workflows/Inspector";
import { resultsFor, RunForm, RunInspector } from "./workflows/Runs";

const row =
  "block w-full rounded-lg px-2 py-1.5 text-left text-[13px] text-ink-2 hover:bg-paper-warm aria-pressed:bg-rust-dim aria-pressed:text-ink";

type Parent = { runId: Id<"workflowRuns">; selection: Selection };
export type WorkflowsHandle = { confirmDiscard: () => boolean };

export function WorkflowsView({ lang = "en", ref }: { lang?: UiLanguage; ref?: Ref<WorkflowsHandle> }) {
  const [slug, setSlug] = useState(() => new URLSearchParams(window.location.search).get("workflow") || undefined);
  const [draft, setDraft] = useState<WorkflowDocument>();
  const [fields, setFields] = useState<Fields>({});
  const [selection, select] = useState<Selection>({});
  const [runId, setRunId] = useState<Id<"workflowRuns">>();
  const [parents, setParents] = useState<Parent[]>([]);
  const [enteringInputs, setEnteringInputs] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState("");
  const [arrangement, setArrangement] = useState(0);
  // A new workflow has no get subscription until its first save resolves.
  const [saved, setSaved] = useState<{ doc: WorkflowDocument; version: number }>();

  const workflows = useQuery(api.workflows.list, {});
  const connectors = useQuery(api.connectors.list, {});
  const workflow = useQuery(api.workflows.get, slug ? { slug } : "skip");
  const runs = useQuery(api.workflows.listRuns, slug ? { slug } : "skip");
  const run = useQuery(api.workflows.getRun, runId ? { runId } : "skip");
  const save = useMutation(api.workflows.save);
  const archive = useMutation(api.workflows.archive);
  const startRun = useMutation(api.workflows.startRun);
  const cancelRun = useMutation(api.workflows.cancelRun);

  const raw = workflow?.doc;
  const runDoc = run?.doc;
  const loaded = useMemo(() => (raw ? readDocument(raw) : undefined), [raw]);
  const snapshot = useMemo(() => (runDoc ? readDocument(runDoc) : undefined), [runDoc]);
  const latest = saved && saved.version > (workflow?.version ?? 0) ? saved.doc : loaded;
  const doc = runId ? snapshot : (draft ?? latest);
  const results = useMemo(() => (run && snapshot ? resultsFor(snapshot, run) : undefined), [run, snapshot]);
  const problems = useMemo(
    () => (doc && !runId ? problemsFor(doc, fields, workflows, connectors) : []),
    [doc, runId, fields, workflows, connectors],
  );
  const editing = !runId && !enteringInputs;

  function confirmDiscard() {
    return !draft || window.confirm("Discard unsaved workflow changes?");
  }
  useImperativeHandle(ref, () => ({ confirmDiscard }));

  function viewRun(id?: Id<"workflowRuns">, trail: Parent[] = []) {
    setParents(trail);
    setRunId(id);
    setEnteringInputs(false);
    setError("");
  }

  function open(next?: string, create = false) {
    if (!confirmDiscard()) return;
    setSlug(next);
    setSaved(undefined);
    setDraft(create ? newWorkflow() : undefined);
    setFields({});
    select(create ? { nodeId: "agent" } : {});
    viewRun();
  }

  const edit: Edit = (next, field) => {
    setDraft(next);
    setFields((prev) => keepFields(next, field ? { ...prev, [field.key]: field } : prev));
    setError("");
  };

  function remove() {
    if (!doc || !editing || busy) return;
    if (selection.nodeId) edit(removeNode(doc, selection.nodeId));
    if (selection.edgeId !== undefined) edit(disconnect(doc, selection.edgeId));
    select({});
  }

  async function perform(operation: () => Promise<void>) {
    // A second submission before the buttons disable would start another run
    // or create a duplicate version.
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await operation();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="flex justify-center" style={{ marginInline: "var(--bleed)" }}>
      <div
        className="panel anim d2 grid min-w-0 gap-5 lg:grid-cols-[12rem_minmax(0,1fr)_20rem]"
        style={{
          width:
            "min(calc(100vw - var(--rail-w) - 2rem - env(safe-area-inset-left) - env(safe-area-inset-right)), 100rem)",
        }}
      >
        <aside className="min-w-0 space-y-4 lg:max-h-[80vh] lg:overflow-y-auto">
          <div>
            <h2 className="label mb-2">{uiLabel("workflows", lang)}</h2>
            <button className={action} disabled={busy} onClick={() => open(undefined, true)}>
              New workflow
            </button>
          </div>
          <div className="max-h-44 overflow-y-auto lg:max-h-none">
            {!workflows && <p className="text-[12px] text-ink-3">Loading…</p>}
            {workflows?.map((item) => (
              <button
                key={item.slug}
                className={row}
                disabled={busy}
                aria-pressed={slug === item.slug}
                onClick={() => (slug === item.slug ? viewRun() : open(item.slug))}
              >
                {item.name}
              </button>
            ))}
          </div>
          {slug && (
            <div>
              <h3 className="label mb-1">Runs</h3>
              {!runs?.length && <p className="text-[12px] text-ink-3">{runs ? "No runs yet." : "Loading…"}</p>}
              <div className="max-h-36 overflow-y-auto lg:max-h-none">
                {runs?.map((item) => (
                  <button
                    key={item._id}
                    className={row}
                    disabled={busy}
                    aria-pressed={runId === item._id}
                    onClick={() => viewRun(item._id)}
                  >
                    {item.status} <span className="mono text-[12px] text-ink-4">v{item.version}</span>
                    <time className="block text-[12px] text-ink-3">{new Date(item.createdAt).toLocaleString()}</time>
                  </button>
                ))}
              </div>
            </div>
          )}
        </aside>

        <section className="min-w-0">
          {runId && (
            <div className="flex flex-wrap items-center gap-3">
              <button className={action} disabled={busy} onClick={() => viewRun()}>
                Back to editor
              </button>
              {parents.length > 0 && (
                <button
                  className={action}
                  disabled={busy}
                  onClick={() => {
                    const parent = parents.at(-1)!;
                    viewRun(parent.runId, parents.slice(0, -1));
                    select(parent.selection);
                  }}
                >
                  Back to parent run
                </button>
              )}
              {run && (
                <span className="mono text-[12px]">
                  {snapshot?.name} · {run.status} v{run.version}
                </span>
              )}
              {run?.status === "running" && (
                <button
                  className={action}
                  disabled={busy}
                  onClick={() =>
                    perform(async () => {
                      await cancelRun({ runId });
                    })
                  }
                >
                  Cancel run
                </button>
              )}
            </div>
          )}
          {run?.reason && <p className="text-[12px] text-ink-3">{run.reason}</p>}
          {doc && !runId && (
            <div className="flex flex-wrap items-center gap-3">
              <button
                className={`droplet px-3 py-1.5 ${action}`}
                disabled={busy || !draft || !!problems.length}
                onClick={() =>
                  perform(async () => {
                    const { slug, version } = await save({ doc: JSON.stringify(doc) });
                    setSlug(slug);
                    setSaved({ doc, version });
                    setDraft(undefined);
                    setFields({});
                  })
                }
              >
                Save
              </button>
              <button
                className={action}
                disabled={busy || !slug || !!draft || !!problems.length}
                onClick={() => setEnteringInputs(!enteringInputs)}
              >
                {enteringInputs ? "Close form" : "Run"}
              </button>
              {editing && (
                <button
                  className={action}
                  disabled={busy}
                  onClick={() => {
                    edit(layout(doc, { direction: "down" }));
                    setArrangement((n) => n + 1);
                  }}
                >
                  Arrange
                </button>
              )}
              <span className="mono text-[12px] text-ink-4">
                {draft ? "Unsaved" : `v${Math.max(workflow?.version ?? 0, saved?.version ?? 0)}`}
              </span>
              {slug && !draft && editing && (
                <button
                  className={`ml-auto ${action}`}
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm(`Archive ${doc.name}?`))
                      void perform(async () => {
                        await archive({ slug });
                        open();
                      });
                  }}
                >
                  Archive
                </button>
              )}
            </div>
          )}
          {error && (
            <p role="alert" className="mt-2 whitespace-pre-wrap text-[12px] text-decline">
              {error}
            </p>
          )}
          {doc ? (
            <>
              {editing && (
                <div role="group" aria-label="Add node" className="mt-3 flex flex-wrap items-center gap-3">
                  <span className="label">Add</span>
                  {kinds.map((kind) => (
                    <button
                      key={kind}
                      disabled={busy}
                      className={action}
                      aria-label={`Add ${kind}`}
                      onClick={() => {
                        const next = insert(doc, kind);
                        edit(next);
                        select({ nodeId: next.nodes.at(-1)?.id });
                      }}
                    >
                      {kind}
                    </button>
                  ))}
                </div>
              )}
              <Canvas
                key={`${runId ?? doc.id}-${arrangement}-${doc.nodes.length}`}
                doc={doc}
                selection={selection}
                select={select}
                problems={problems}
                edit={editing && !busy ? edit : undefined}
                remove={remove}
                results={results}
              />
              {!!problems.length && (
                <ul aria-label="Validation problems" className="space-y-1 text-[12px] text-decline">
                  {problems.map(({ nodeId, edgeId, message }, i) => {
                    const edge = edgeId === undefined ? undefined : doc.edges.find((e) => e.id === edgeId);
                    return (
                      <li key={i}>
                        <button className="text-left hover:underline" onClick={() => select({ nodeId, edgeId })}>
                          <span className="mono">{edge ? `${edge.from} to ${edge.to}` : (nodeId ?? "Workflow")}</span>{" "}
                          {message}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          ) : (
            <p className="py-12 text-center text-[12px] text-ink-3">
              {!slug
                ? "Choose a workflow or create one."
                : (runId ? run : workflow) === null
                  ? "Unavailable."
                  : "Loading…"}
            </p>
          )}
        </section>

        {doc &&
          (results ? (
            <RunInspector
              doc={doc}
              selection={selection}
              results={results}
              openChild={(childId) => {
                if (!runId || busy) return;
                viewRun(childId, [...parents, { runId, selection }]);
                select({});
              }}
            />
          ) : enteringInputs && slug ? (
            <RunForm
              doc={doc}
              busy={busy}
              start={(inputs) =>
                perform(async () => {
                  const { runId } = await startRun({ slug, inputs });
                  viewRun(runId);
                })
              }
            />
          ) : (
            <fieldset disabled={busy} className="min-w-0 lg:max-h-[80vh] lg:overflow-y-auto">
              <Inspector
                key={doc.id}
                doc={doc}
                fields={fields}
                selection={selection}
                edit={edit}
                remove={remove}
                workflows={workflows ?? []}
                connectors={connectors ?? []}
              />
              {slug && <Attachments key={slug} slug={slug} perform={perform} />}
            </fieldset>
          ))}
      </div>
    </div>
  );
}

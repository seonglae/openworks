import {
  AGENT_EVENT_TYPES,
  agentTargetTypes,
  agentWorkflow,
  type AgentEventType,
  type SubscriptionScope,
  SUBSCRIPTION_SCOPES,
} from "@openworks/domain";
import { useMutation, useQuery } from "convex/react";
import { useMemo, useState } from "react";
import { api } from "../../../../convex/_generated/api";
import { action, field } from "./editor";

export function Attachments({
  slug,
  perform,
}: {
  slug: string;
  perform: (operation: () => Promise<void>) => Promise<void>;
}) {
  const subscriptions = useQuery(api.agentSubscriptions.listAll, {});
  const subscribe = useMutation(api.agentSubscriptions.subscribe);
  const unsubscribe = useMutation(api.agentSubscriptions.unsubscribe);
  const attached = useMemo(() => subscriptions?.filter((s) => agentWorkflow(s.config) === slug), [subscriptions, slug]);
  const [eventType, setEventType] = useState<AgentEventType>("entity.created");
  const [target, setTarget] = useState("");
  const [scope, setScope] = useState<SubscriptionScope>("global");
  const [scopeId, setScopeId] = useState("");
  const targets = agentTargetTypes(eventType);
  const job = eventType === "job.summarized";

  return (
    <section aria-label="Attached to" className="mt-5 space-y-3 text-[12px] text-ink-2">
      <h3 className="label">Attached to</h3>
      {!attached?.length && <p className="text-ink-3">{attached ? "No attachments yet." : "Loading…"}</p>}
      {attached?.map((s) => (
        <div key={s._id} className="flex items-baseline justify-between gap-2">
          <div className="min-w-0 break-words">
            <p className="mono">
              {s.eventType} · {s.targetType ?? "any"}
            </p>
            <p className="text-ink-3">
              {s.scope} {s.scopeId} · {s.agentId}
              {!s.enabled && " (disabled)"}
            </p>
          </div>
          <button
            className={action}
            aria-label={`Remove ${s.eventType} for ${s.targetType ?? "any"} in ${s.scopeId ?? s.scope} (${s.agentId})`}
            onClick={() =>
              perform(async () => {
                await unsubscribe({ id: s._id });
              })
            }
          >
            Remove
          </button>
        </div>
      ))}
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          void perform(async () => {
            await subscribe({
              agentId: `workflow:${slug}`,
              config: JSON.stringify({ workflow: slug }),
              eventType,
              targetType: targets.find((type) => type === target),
              scope,
              scopeId: scope === "global" ? undefined : scopeId.trim(),
            });
          });
        }}
      >
        <label className="block">
          Event type
          <select
            className={field}
            value={eventType}
            onChange={(e) => {
              setEventType(e.target.value as AgentEventType);
              setTarget("");
              if (e.target.value === "job.summarized") setScope("global");
            }}
          >
            {AGENT_EVENT_TYPES.map((event) => (
              <option key={event}>{event}</option>
            ))}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label>
            Target type
            <select className={field} value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">Any</option>
              {targets.map((type) => (
                <option key={type}>{type}</option>
              ))}
            </select>
          </label>
          <label>
            Scope
            <select
              className={field}
              disabled={job}
              value={scope}
              onChange={(e) => {
                setScope(e.target.value as SubscriptionScope);
                setScopeId("");
              }}
            >
              {SUBSCRIPTION_SCOPES.filter((s) => !job || s === "global").map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
        </div>
        {scope !== "global" && (
          <label className="block">
            {scope === "project" ? "Project slug" : "Workspace slug"}
            <input className={field} required value={scopeId} onChange={(e) => setScopeId(e.target.value)} />
          </label>
        )}
        <p className="text-ink-3">
          Events supply prompt, triggerType, triggerEntityType, triggerEntityKey, projectSlug and agentId.
          {job && " Jobs also supply title, url and type."}
          {" Declare the fields you use in Inputs."}
        </p>
        <button className={action} type="submit" disabled={scope !== "global" && !scopeId.trim()}>
          Attach
        </button>
      </form>
    </section>
  );
}

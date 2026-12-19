import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ActorStopped, type ProviderName } from "./actor.mts";

export type AgentRoomCommand = (args: string[], stdin?: string) => Promise<string>;
const execute = promisify(execFile);

async function agentroom(args: string[], stdin?: string, timeout?: number): Promise<string> {
  // Snapshots include the entire conversation. Keep the brief off the command line.
  const result = execute("agentroom", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout,
  });
  if (stdin) {
    // An absent binary or a rejected command can close the pipe before the write.
    result.child.stdin?.on("error", () => {}).end(stdin);
  }
  return (await result).stdout;
}

async function engine(run: AgentRoomCommand, method: string, params?: object) {
  return JSON.parse(await run(["engine"], JSON.stringify({ method, params })));
}

// A hung room host must not block other providers' heartbeats. Only the
// readiness probe has a deadline.
const probeRoomHost: AgentRoomCommand = (args, stdin) => agentroom(args, stdin, 5_000);

export async function roomHostReady(run: AgentRoomCommand = probeRoomHost): Promise<boolean> {
  try {
    const reply = await engine(run, "catalog");
    return reply.kind === "catalog" && reply.api_version === 1;
  } catch {
    // execFile resolves the binary on this worker's PATH. A missing CLI or
    // offline node only disables rooms, leaving single-shot providers usable.
    return false;
  }
}

type RoomOptions = {
  roomId: string;
  roomName: string;
  participants: { provider: ProviderName; count: number; role?: "lead" }[];
  brief: string;
  outputKind: "text" | "json";
  cwd: string;
  stillWanted: () => Promise<boolean>;
};
type Seat = { seat_id: string; display_name: string; status: string; state?: string };
// Field names follow agentroom-proto's RoomEvent, which is what `engine` serializes.
type RoomEvent = {
  id: string;
  speaker: { instance_id?: string };
  body: { kind?: string; type?: string; text?: string };
};
type Snapshot = { seats: Seat[]; events: RoomEvent[] };
type Participant = { name: string; id: string; lead: boolean };

function protocol(lead: string, output: RoomOptions["outputKind"], handoff = false) {
  const result = output === "json" ? "the result as valid JSON without code fences" : "the result";
  return `Work together in this room. ${lead} is the ${handoff ? "new " : ""}lead. Only the lead ends the step by posting one message starting with FINAL: followed by ${result}.`;
}

function unavailable(seat: Seat | undefined) {
  return !seat || [seat.status, seat.state].some((value) => /^(left|detached|gone|failed|stopped)$/i.test(value ?? ""));
}

export async function runWorkflowRoom(options: RoomOptions, command?: AgentRoomCommand): Promise<string> {
  const run = command ?? agentroom;
  const { roomId, roomName, participants, brief, outputKind, cwd, stillWanted } = options;
  const room = { room_id: roomId };
  const snapshot = async (): Promise<Snapshot> => engine(run, "snapshot", room);
  const seats: Participant[] = [];
  const lost = new Set<string>();
  const seen = new Set<string>();

  async function checkClaim() {
    // A failed read, as for an agent step, isn't evidence of a lost claim.
    if ((await stillWanted().catch(() => true)) === false) throw new ActorStopped();
  }

  async function identifySeats() {
    const missing = seats.filter((seat) => !seat.id);
    if (!missing.length) return;
    const roster = (await snapshot()).seats;
    for (const seat of missing) seat.id = roster.find((s) => s.display_name === seat.name)?.seat_id ?? "";
  }

  async function say(text: string) {
    const to = seats.filter((seat) => !lost.has(seat.id)).map((seat) => seat.id);
    const reply = await engine(run, "say", { ...room, text, to });
    if (!reply.event?.id) throw new Error("AgentRoom did not return a message ID");
    return reply.event.id as string;
  }

  await checkClaim();
  // Ordinary room creation can start a node. Check again immediately before
  // using the CLI, even if the last heartbeat advertised a live host.
  if (!(await roomHostReady(command))) throw new Error("AgentRoom engine v1 is unavailable");
  await run(["room", "create", "--id", roomId, "--auto-join", "explicit", "--cwd", cwd, "--", roomName]);
  try {
    const counts = new Map<ProviderName, number>();
    for (const { provider, count, role } of participants) {
      for (let i = 0; i < count; i++) {
        await checkClaim();
        const number = (counts.get(provider) ?? 0) + 1;
        counts.set(provider, number);
        const name = `${provider}-${number}`;
        const seat = { name, id: "", lead: role === "lead" };
        // Keep the name even if the spawn reply is lost after the node took the seat.
        seats.push(seat);
        const reply = JSON.parse(await run(["spawn", roomId, `${provider}-acp`, "--name", name, "--cwd", cwd]));
        seat.id = reply.seat?.seat_id ?? reply.seat_id ?? "";
      }
    }
    await identifySeats();
    if (seats.some((seat) => !seat.id)) throw new Error("AgentRoom did not return all spawned seats");
    const first = Math.max(
      0,
      seats.findIndex((seat) => seat.lead),
    );
    const order = [...seats.slice(first), ...seats.slice(0, first)];
    let lead = order[0];
    await checkClaim();
    let after = await say(`${brief}\n\n${protocol(lead.name, outputKind)}`);
    while (true) {
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      await checkClaim();
      const { events, seats: roster } = await snapshot();
      // An early FINAL doesn't become valid on promotion, even if the
      // announcement is later retracted. Failures during spawn still count.
      const announcement = events.findIndex((event) => event.id === after);
      for (const [index, event] of events.entries()) {
        if (seen.has(event.id)) continue;
        seen.add(event.id);
        const id = event.speaker.instance_id;
        if (!id || lost.has(id)) continue;
        const { text } = event.body;
        const kind = event.body.kind ?? event.body.type;
        if (kind === "leave" || (kind === "status" && /\b(failed|stopped)\b/i.test(text ?? ""))) lost.add(id);
        if (index > announcement && id === lead.id && kind === "say" && text?.startsWith("FINAL:"))
          return text.slice(6).trim();
      }
      for (const seat of seats) if (unavailable(roster.find((s) => s.seat_id === seat.id))) lost.add(seat.id);
      if (!lost.has(lead.id)) continue;
      const next = order.find((seat) => !lost.has(seat.id));
      if (!next) throw new Error("All room participants are gone without a FINAL message");
      lead = next;
      after = await say(protocol(lead.name, outputKind, true));
    }
  } finally {
    // Remove only our seats and leave the conversation available to the owner.
    await identifySeats().catch((error) => console.warn(`[worker] room ${roomId} roster:`, error));
    for (const { id } of seats) {
      if (!id) continue;
      await engine(run, "room_remove", { ...room, seat_id: id }).catch((error) =>
        console.warn(`[worker] room ${roomId} remove ${id}:`, error),
      );
    }
  }
}

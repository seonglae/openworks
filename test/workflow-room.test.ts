import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActorStopped } from "../scripts/actor.mts";
import { roomHostReady, runWorkflowRoom, type AgentRoomCommand } from "../scripts/workflow-room.mts";

const options: Parameters<typeof runWorkflowRoom>[0] = {
  roomName: "Review / run / discuss",
  roomId: "room-1",
  participants: [
    { provider: "codex", count: 2 },
    { provider: "claude", count: 1, role: "lead" },
    { provider: "antigravity", count: 1 },
  ],
  brief: "Discuss the paper",
  outputKind: "json",
  cwd: "/work tree",
  stillWanted: async () => true,
};

function fakeRoom() {
  const seats = new Map<string, { seat_id: string; display_name: string; status: string }>();
  const posts: { text: string; to: string[] }[] = [];
  const events: unknown[] = [];
  let nextEvent = 0;
  const removed: string[] = [];
  const id = (name: string) => "id-" + name;
  function emit(name: string, text: string, kind = "say") {
    const speaker = name ? { kind: "agent", instance_id: id(name) } : { kind: "user" };
    const event = { id: String(nextEvent++), speaker, body: { kind, text } };
    events.push(event);
    return event;
  }
  const command = vi.fn<AgentRoomCommand>(async (args, stdin) => {
    if (args[0] === "room" && args[1] === "create") return "{}";
    if (args[0] === "spawn") {
      const name = args[4];
      const seat = { seat_id: id(name), display_name: name, status: "active" };
      seats.set(name, seat);
      return JSON.stringify({ kind: "spawned", seat });
    }
    expect(args).toEqual(["engine"]);
    const { method, params } = JSON.parse(stdin!);
    if (method === "catalog") return JSON.stringify({ kind: "catalog", api_version: 1 });
    expect(params.room_id).toBe(options.roomId);
    switch (method) {
      case "say":
        posts.push(params);
        return JSON.stringify({ kind: "event", event: emit("", params.text) });
      case "snapshot":
        return JSON.stringify({ kind: "snapshot", seats: [...seats.values()], events });
      case "room_remove":
        removed.push(params.seat_id);
        return '{"kind":"seat"}';
      default:
        throw new Error("Unexpected method " + method);
    }
  });
  return { command, emit, removed, seats, posts, id, events };
}

describe("room host probe", () => {
  it("requires an executable CLI and an engine catalog at version 1", async () => {
    const command = vi
      .fn<AgentRoomCommand>()
      .mockRejectedValueOnce(new Error("ENOENT"))
      .mockResolvedValueOnce("invalid")
      .mockResolvedValueOnce('{"kind":"catalog","api_version":2}')
      .mockResolvedValueOnce('{"kind":"catalog","api_version":1}');
    for (const expected of [false, false, false, true]) expect(await roomHostReady(command)).toBe(expected);
    expect(command).toHaveBeenCalledWith(["engine"], '{"method":"catalog"}');
  });
});

describe("workflow room", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const tick = () => vi.advanceTimersByTimeAsync(3_000);

  it("does not create a room when the node disappeared after the heartbeat", async () => {
    const command = vi.fn<AgentRoomCommand>().mockRejectedValue(new Error("node offline"));
    await expect(runWorkflowRoom(options, command)).rejects.toThrow("engine v1 is unavailable");
    expect(command).toHaveBeenCalledExactlyOnceWith(["engine"], '{"method":"catalog"}');
  });

  it("spawns every seat, sends one addressed brief and waits for the lead's own FINAL message", async () => {
    const room = fakeRoom();
    const result = runWorkflowRoom(options, room.command);
    await vi.advanceTimersByTimeAsync(0);
    const names = ["codex-1", "codex-2", "claude-1", "antigravity-1"];
    const commands = room.command.mock.calls.map(([args]) => args);
    expect(commands[1]).toEqual([
      "room",
      "create",
      "--id",
      options.roomId,
      "--auto-join",
      "explicit",
      "--cwd",
      options.cwd,
      "--",
      options.roomName,
    ]);
    expect(commands.filter(([cmd]) => cmd === "spawn")).toEqual(
      names.map((name) => ["spawn", options.roomId, name.split("-")[0] + "-acp", "--name", name, "--cwd", options.cwd]),
    );
    expect(room.posts).toMatchObject([{ to: names.map(room.id), text: expect.stringContaining(options.brief) }]);
    expect(room.posts[0].text).toContain("claude-1 is the lead");
    expect(room.posts[0].text).toContain("FINAL: followed by the result as valid JSON");
    room.emit("codex-1", "FINAL: wrong");
    room.emit("claude-1", "Draft FINAL: wrong");
    room.emit("claude-1", "FINAL: wrong", "think");
    room.emit("", "FINAL: wrong");
    await tick();
    expect(room.removed).toEqual([]);
    room.emit("claude-1", 'FINAL: {"answer":42}');
    await tick();
    expect(await result).toBe('{"answer":42}');
    expect(room.posts).toHaveLength(1);
    expect(room.removed).toEqual(names.map(room.id));
  });

  it.each(["gone", "failed", "stopped", "detached"])(
    "hands off a %s lead without accepting a pre-promotion FINAL",
    async (state) => {
      const room = fakeRoom();
      const result = runWorkflowRoom({ ...options, outputKind: "text" }, room.command);
      await vi.advanceTimersByTimeAsync(0);
      room.emit("antigravity-1", "FINAL: premature");
      if (state === "gone") room.seats.delete("claude-1");
      else if (state === "failed") room.emit("claude-1", "ACP failed", "status");
      else room.seats.get("claude-1")!.status = state;
      await tick();
      expect(room.posts[1].text).toContain("antigravity-1 is the new lead");
      expect(room.posts[1].text).not.toContain(options.brief);
      expect(room.posts[1].to).not.toContain(room.id("claude-1"));
      if (state === "gone") room.events.pop();
      room.emit("claude-1", "FINAL: late");
      await tick();
      expect(room.removed).toEqual([]);
      room.emit("antigravity-1", "FINAL:\nDone");
      await tick();
      expect(await result).toBe("Done");
      expect(room.removed).toHaveLength(4);
    },
  );

  it("observes failures during startup and skips seats that already stopped when handing off", async () => {
    const room = fakeRoom();
    const command: AgentRoomCommand = async (args, stdin) => {
      const result = await room.command(args, stdin);
      if (args[0] === "spawn" && args[4] === "claude-1") room.emit("claude-1", "failed", "status");
      return result;
    };
    const result = runWorkflowRoom(options, command);
    await vi.advanceTimersByTimeAsync(0);
    room.emit("antigravity-1", "stopped", "status");
    await tick();
    expect(room.posts[1].text).toContain("codex-1 is the new lead");
    expect(room.posts[1].to).toEqual(["id-codex-1", "id-codex-2"]);
    room.emit("codex-1", "FINAL: true");
    await tick();
    expect(await result).toBe("true");
  });

  it("defaults to the first seat and fails once all participants are gone", async () => {
    const room = fakeRoom();
    const participants = [{ provider: "codex" as const, count: 2 }];
    const result = expect(runWorkflowRoom({ ...options, participants }, room.command)).rejects.toThrow(
      "All room participants are gone without a FINAL",
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(room.posts[0].text).toContain("codex-1 is the lead");
    room.seats.clear();
    await tick();
    await result;
    expect(room.removed).toEqual(["id-codex-1", "id-codex-2"]);
  });

  it("stops between polls when ownership changes and removes every spawned seat", async () => {
    const room = fakeRoom();
    const stillWanted = vi.fn(async () => true);
    const result = expect(runWorkflowRoom({ ...options, stillWanted }, room.command)).rejects.toBeInstanceOf(
      ActorStopped,
    );
    await tick();
    stillWanted.mockResolvedValue(false);
    await tick();
    await result;
    expect(room.removed).toHaveLength(4);
    expect(room.command.mock.calls.filter(([, input]) => input?.includes('"snapshot"'))).toHaveLength(1);
  });

  it("cleans up a partial spawn even when the node took the seat but the response was lost", async () => {
    const room = fakeRoom();
    const command: AgentRoomCommand = async (args, stdin) => {
      const result = await room.command(args, stdin);
      if (args[4] === "codex-2") throw new Error("lost response");
      return result;
    };
    await expect(runWorkflowRoom(options, command)).rejects.toThrow("lost response");
    expect(room.posts).toEqual([]);
    expect(room.removed).toEqual(["id-codex-1", "id-codex-2"]);
  });
});

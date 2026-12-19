import { describe, expect, it } from "vitest";
import {
  CONNECTOR_OPERATIONS,
  connectorOperation,
  connectorParamError,
  connectorType,
  renderedConnectorParams,
} from "../src/index.ts";

describe("workflow connector operations", () => {
  it("offers only the implemented directions and runs them on the connector's host", () => {
    expect(
      CONNECTOR_OPERATIONS.map(({ connector, direction, operation, runsOn }) => [
        connector,
        direction,
        operation,
        runsOn,
      ]),
    ).toEqual([
      ["notion", "source", "readPage", "cloud"],
      ["notion", "sink", "append", "cloud"],
      ["notion", "sink", "createPage", "cloud"],
      ["obsidian", "source", "readNote", "worker"],
      ["obsidian", "sink", "writeNote", "worker"],
      ["openworks", "sink", "memo", "cloud"],
    ]);
    for (const op of CONNECTOR_OPERATIONS) {
      if (op.connector !== "openworks") {
        const type = connectorType(op.connector)!;
        expect(op.runsOn).toBe(type.runsOn);
        expect(type.directions).toContain(op.direction === "source" ? "input" : "output");
      }
      expect(connectorOperation(op.connector, op.direction, op.operation)).toEqual(op);
      expect(
        connectorOperation(op.connector, op.direction === "source" ? "sink" : "source", op.operation),
      ).toBeUndefined();
    }
    expect(connectorOperation("gmail", "source", "readPage")).toBeUndefined();
  });

  it("requires exactly the declared string fields and checks mode again after rendering", () => {
    const write = connectorOperation("obsidian", "sink", "writeNote")!;
    const params = { path: "{{inputs.file}}", markdown: "{{nodes.draft.output}}", mode: "append" };
    expect(connectorParamError(write, params)).toBeUndefined();
    expect(connectorParamError(write, { ...params, mode: "replace" })).toBeUndefined();
    expect(connectorParamError(write, { ...params, mode: "overwrite" })).toMatch(/replace or append/);
    expect(connectorParamError(write, { ...params, vaultPath: "/elsewhere" })).toMatch(/vaultPath/);
    for (const path of [null, [], {}, false, 7, " "])
      expect(connectorParamError(write, { ...params, path })).toMatch(/path/);
    expect(connectorParamError(write, { path: "note.md" })).toMatch(/markdown/);
    expect(connectorParamError(write, [])).toMatch(/object/);
    const templated = { ...params, mode: "{{inputs.mode}}" };
    expect(connectorParamError(write, templated)).toBeUndefined();
    expect(() => renderedConnectorParams(write, JSON.stringify(templated))).toThrow(/mode/);
  });
});

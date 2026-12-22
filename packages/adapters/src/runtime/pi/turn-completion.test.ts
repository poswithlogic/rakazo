import { describe, expect, it } from "vitest";
import { TurnCompletionGate } from "./turn-completion.js";

describe("runtime turn completion", () => {
  it("resumes only the checkpointed recovery read once and clears settled admission", () => {
    const read = { readOnly: true, readOnlyVetted: true };
    const gate = new TurnCompletionGate();
    gate.beforeTool({});
    gate.finish({ toolResults: false });
    expect(gate.beforeTool(read, "pending-read")).toBe(true);
    expect(gate.beforeTool(read, "pending-read")).toBe(false);
    expect(new TurnCompletionGate(gate.snapshot()).beforeTool(read, "pending-read")).toBe(false);
    const resumed = new TurnCompletionGate(gate.snapshot(), ["pending-read"]);
    expect(resumed.beforeTool(read, "another-read")).toBe(false);
    expect(resumed.beforeTool({ readOnly: false }, "pending-read")).toBe(false);
    expect(resumed.beforeTool(read, "pending-read")).toBe(true);
    expect(resumed.beforeTool(read, "pending-read")).toBe(false);
    resumed.record("pending-read", { error: "lookup unavailable" });
    expect(new TurnCompletionGate(resumed.snapshot()).beforeTool(read, "pending-read")).toBe(false);
  });
  it("preserves the completion attempt limit across process handback", () => {
    const gate = new TurnCompletionGate();
    gate.recordCompletionAttempts(1);
    const resumed = new TurnCompletionGate(gate.snapshot());
    resumed.recordCompletionAttempts(1);
    expect(resumed.completionExhausted).toBe(true);
    expect(resumed.beforeTool({ readOnly: false })).toBe(false);
    expect(resumed.finish({ toolResults: true })).toBe("stop");
    expect(resumed.finish({ toolResults: true, paused: true })).toBe("allow");
    expect(() => new TurnCompletionGate({ ...gate.snapshot(), completionAttempts: -1 })).toThrow();
  });
  it("leaves ordinary answers alone and rejects fabricated completion evidence", () => {
    const gate = new TurnCompletionGate();
    expect(gate.finish({ toolResults: false })).toBe("allow");
    gate.beforeTool({});
    expect(gate.canComplete("done", ["made-up"])).toBe(false);
    gate.record("failed-dry-run", { error: "Missing Atavya key" });
    expect(gate.canComplete("done", ["failed-dry-run"])).toBe(false);
    expect(gate.finish({ toolResults: false })).toBe("recover");
  });
  it("allows one vetted lookup after a failed dry run without replaying a side effect", () => {
    const gate = new TurnCompletionGate();
    gate.beforeTool({});
    gate.record("dry-run", { error: "Missing Atavya key" });
    expect(gate.finish({ toolResults: false })).toBe("recover");
    expect(gate.beforeTool({ readOnly: false })).toBe(false);
    expect(gate.beforeTool({ readOnly: true })).toBe(false);
    expect(gate.beforeTool({ readOnly: true, readOnlyVetted: true })).toBe(true);
    gate.record("lookup", { value: "verified result" });
    expect(gate.beforeTool({ readOnly: true, readOnlyVetted: true })).toBe(false);
    expect(gate.canComplete("done", ["lookup"])).toBe(true);
    expect(gate.canComplete("stop", [])).toBe(true);
  });
  it.each(["aborted", "paused", "uncertain"] as const)(
    "does not continue across %s",
    (boundary) => {
      const gate = new TurnCompletionGate();
      gate.beforeTool({});
      expect(gate.finish({ toolResults: false, [boundary]: true })).toBe("allow");
      expect(gate.snapshot().recoveryUsed).toBe(false);
    },
  );
  it("counts only runtime-backed pending work as continuation", () => {
    const gate = new TurnCompletionGate();
    gate.beforeTool({});
    expect(gate.finish({ toolResults: false, pending: true })).toBe("continue");
    expect(gate.snapshot().recoveryUsed).toBe(false);
    expect(gate.finish({ toolResults: false })).toBe("recover");
    expect(gate.finish({ toolResults: false })).toBe("stop");
  });
  it("preserves exhaustion across checkpoints and bounds repeated tool attempts", () => {
    const gate = new TurnCompletionGate();
    gate.beforeTool({});
    gate.finish({ toolResults: false });
    gate.beforeTool({ toolDiscovery: true });
    const resumed = new TurnCompletionGate(gate.snapshot());
    expect(resumed.beforeTool({ toolDiscovery: true })).toBe(false);
    expect(resumed.finish({ toolResults: true })).toBe("allow");
    expect(resumed.finish({ toolResults: true })).toBe("stop");
    expect(() => new TurnCompletionGate({ recoveryUsed: "false" })).toThrow();
  });
  it.each([
    { code: 1 },
    { details: { isError: true } },
    { details: { skipped: true } },
    { running: true },
  ])("does not credit unsuccessful or unfinished result %j", (result) => {
    const gate = new TurnCompletionGate();
    gate.beforeTool({});
    gate.record("call", result);
    expect(gate.canComplete("done", ["call"])).toBe(false);
  });
});

import type { AgentRunRequest, AgentRuntimeEvent } from "@rakazo/adapter-kit";
import { expect, it, vi } from "vitest";
import { PiAgentRuntime } from "./pi-runtime.js";
import { COMPLETION_STOPPED_REPLY } from "./turn-completion.prompt.js";

function reply(text: string, name?: string, args: unknown = {}, id = "call-1") {
  const delta = name
    ? {
        role: "assistant",
        tool_calls: [
          { index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } },
        ],
      }
    : { role: "assistant", content: text };
  return new Response(
    `data: ${JSON.stringify({ id: "fixture", choices: [{ index: 0, delta, finish_reason: name ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
}

async function run(
  replies: Array<() => Response>,
  executeTool: NonNullable<AgentRunRequest["executeTool"]> = vi.fn(async () => ({ found: true })),
  signal: AbortSignal = AbortSignal.timeout(15_000),
  overrides: Partial<AgentRunRequest> = {},
) {
  let calls = 0;
  const requests: string[] = [];
  const runtime = new PiAgentRuntime({
    modelFetch: async (_input, init) => {
      requests.push(String(init?.body ?? ""));
      const next = replies[calls++];
      if (!next) throw new Error("Unexpected extra model turn");
      return next();
    },
  });
  const request: AgentRunRequest = {
    botId: "completion-bot",
    threadId: "completion-thread",
    runId: `completion-${Math.random()}`,
    prompt: "Look up the task.",
    instructions: "Use the tools.",
    history: [],
    tools: [
      {
        name: "lookup",
        description: "Look up a task",
        inputSchema: { type: "object", properties: {} },
        readOnly: true,
        readOnlyVetted: true,
      },
    ],
    executeTool,
    model: {
      provider: "openai-compatible",
      id: "fixture",
      baseUrl: "http://127.0.0.1:9/v1",
      allowPrivateEndpoint: true,
      contextWindow: 128_000,
      maxTokens: 1024,
    },
    ...overrides,
  };
  const events: AgentRuntimeEvent[] = [];
  for await (const event of runtime.run(request, { signal })) events.push(event);
  return { events, calls, executeTool, requests };
}

it("leaves ordinary Q&A at one model turn", async () => {
  const result = await run([() => reply("Hello.")]);
  expect(result.calls).toBe(1);
  expect(result.events.at(-1)).toEqual({ type: "done", text: "Hello." });
});

it("executes the pending recovery read after checkpoint handback without granting another read", async () => {
  const controller = new AbortController();
  let checkpoint = "";
  const executeTool = vi.fn(async () => ({ found: true }));
  const runId = "checkpointed-recovery";
  await expect(
    run(
      [
        () => reply("", "lookup", {}, "first-read"),
        () => reply("I will check once more."),
        () => reply("", "lookup", {}, "recovery-read"),
      ],
      executeTool,
      controller.signal,
      {
        runId,
        onCheckpoint: async (capture) => {
          const candidate = capture();
          if (JSON.parse(candidate).completionGate?.recoveryUsed) {
            checkpoint = candidate;
            controller.abort();
          }
        },
      },
    ),
  ).rejects.toThrow();
  expect(checkpoint).not.toBe("");
  expect(executeTool).toHaveBeenCalledTimes(1);
  const resumed = await run(
    [
      () => reply("", "lookup", {}, "extra-read"),
      () =>
        reply(
          "",
          "runtime_finish_turn",
          {
            status: "done",
            evidence: ["recovery-read"],
            reply: "Lookup verified.",
          },
          "finish",
        ),
    ],
    executeTool,
    AbortSignal.timeout(15_000),
    { runId, turnCheckpoint: checkpoint },
  );
  expect(executeTool).toHaveBeenCalledTimes(2);
  expect(resumed.calls).toBe(2);
  expect(resumed.events.at(-1)).toMatchObject({ type: "done", text: "Lookup verified." });
});

it.each([
  { status: "done", evidence: ["invented"], reply: "False success." },
  { status: "invalid" },
])("bounds repeated rejected completion calls: %j", async (arguments_) => {
  const result = await run([
    () => reply("", "runtime_finish_turn", arguments_, "invalid-1"),
    () => reply("", "runtime_finish_turn", arguments_, "invalid-2"),
  ]);
  expect(result.calls).toBe(2);
  expect(result.executeTool).not.toHaveBeenCalled();
  expect(result.events.at(-1)).toEqual({ type: "done", text: COMPLETION_STOPPED_REPLY });
});

it("does not request a recovery turn after owner cancellation", async () => {
  const controller = new AbortController();
  const modelReply = vi.fn(() => reply("", "lookup"));
  const executeTool = vi.fn(async () => {
    controller.abort();
    return { found: true };
  });
  await expect(run([modelReply], executeTool, controller.signal)).rejects.toThrow();
  expect(modelReply).toHaveBeenCalledTimes(1);
  expect(executeTool).toHaveBeenCalledTimes(1);
});

it("rejects fabricated receipts and accepts an explicit stop", async () => {
  const result = await run([
    () =>
      reply("", "runtime_finish_turn", {
        status: "done",
        evidence: ["invented"],
        reply: "Unverified success.",
      }),
    () =>
      reply(
        "",
        "runtime_finish_turn",
        { status: "stop", evidence: [], reply: "Stopped: no verified task result." },
        "stop-1",
      ),
  ]);
  expect(result.calls).toBe(2);
  expect(result.events.at(-1)).toEqual({ type: "done", text: "Stopped: no verified task result." });
  expect(result.events).not.toContainEqual({ type: "text", text: "Unverified success." });
});

it("delivers a runtime-backed shell result before accepting verified completion", async () => {
  const executeTool = vi.fn<NonNullable<AgentRunRequest["executeTool"]>>(
    async (_name, _args, _id, _route, observer) => {
      observer?.onShellStillRunning?.(
        Promise.resolve({ stdout: "job finished", stderr: "", code: 0 }),
      );
      return { running: true, code: null };
    },
  );
  const result = await run(
    [
      () => reply("", "lookup"),
      () =>
        reply(
          "",
          "runtime_finish_turn",
          { status: "done", evidence: ["call-1"], reply: "Shell result received; stopping here." },
          "stop-2",
        ),
    ],
    executeTool,
  );
  expect(result.calls).toBe(2);
  expect(executeTool).toHaveBeenCalledTimes(1);
  expect(result.events.at(-1)).toEqual({
    type: "done",
    text: "Shell result received; stopping here.",
  });
});

it("finishes with runtime-recorded successful tool evidence", async () => {
  const result = await run([
    () => reply("", "lookup"),
    () =>
      reply(
        "",
        "runtime_finish_turn",
        { status: "done", evidence: ["call-1"], reply: "Task found." },
        "finish-1",
      ),
  ]);
  expect(result.calls).toBe(2);
  expect(result.events.at(-1)).toEqual({ type: "done", text: "Task found." });
  expect(result.requests[1]).toContain("Runtime tool call ID: call-1.");
});

it("bounds a claim of background continuation without a runtime continuation", async () => {
  const result = await run([
    () => reply("", "lookup"),
    () => reply("I will keep working in the background."),
    () => reply("I am still working in the background."),
  ]);
  expect(result.calls).toBe(3);
  expect(result.executeTool).toHaveBeenCalledTimes(1);
  // Narration has already streamed; the authoritative stop is appended to it.
  expect(result.events.at(-1)).toMatchObject({
    type: "done",
    text: expect.stringContaining(`\n\n${COMPLETION_STOPPED_REPLY}`),
  });
});

it("permits one safe lookup after a failed dry run, then verifies its actual receipt", async () => {
  const executeTool = vi
    .fn()
    .mockResolvedValueOnce({ error: "Missing Atavya key for dry run" })
    .mockResolvedValueOnce({ found: true });
  const result = await run(
    [
      () => reply("", "lookup", {}, "dry-run"),
      () => reply("The dry run failed."),
      () => reply("", "lookup", {}, "safe-read"),
      () =>
        reply(
          "",
          "runtime_finish_turn",
          {
            status: "done",
            evidence: ["safe-read"],
            reply: "The lookup succeeded; the dry run remains unavailable.",
          },
          "finish-2",
        ),
    ],
    executeTool,
  );
  expect(result.calls).toBe(4);
  expect(executeTool).toHaveBeenCalledTimes(2);
  expect(result.events.at(-1)).toMatchObject({
    type: "done",
    text: expect.stringContaining("The lookup succeeded; the dry run remains unavailable."),
  });
});

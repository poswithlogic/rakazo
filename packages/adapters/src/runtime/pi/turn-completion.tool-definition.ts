import type { AgentTool } from "@earendil-works/pi-agent-core";
import { redactSecrets } from "@rakazo/core";
import { terminatingToolResult } from "../../approvals/approval-effect.js";
import { parametersFor } from "./tools/pi-runtime-tool-parameters.js";
import type { ToolHost } from "./tools/pi-runtime-tools.js";
import type { TurnCompletionGate } from "./turn-completion.js";
import { COMPLETION_EVIDENCE_REQUIRED } from "./turn-completion.prompt.js";

export function turnCompletionTool(
  host: ToolHost,
  gate: TurnCompletionGate,
  name: string,
  onComplete: (reply: string) => void,
): AgentTool {
  const definition = {
    name,
    description:
      "Finish this runtime turn with a final reply; this does not change any task status. Use done only when every requested outcome is verified, citing successful tool call IDs from result text. Otherwise use stop and state the remaining work and blocker. This tool does not schedule background work. Ordinary answers without tool work need no completion call.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["done", "stop"] },
        evidence: {
          type: "array",
          description:
            "Copy exact Runtime tool call ID values from successful tool results. Do not use tool names, summaries or invented IDs. For stop, an empty array is allowed.",
          items: { type: "string" },
          maxItems: 256,
        },
        reply: { type: "string", minLength: 1 },
      },
      required: ["status", "evidence", "reply"],
      additionalProperties: false,
    },
  };
  return {
    name,
    label: name,
    description: definition.description,
    parameters: parametersFor(definition),
    executionMode: "sequential",
    execute: async (_id, args, signal) => {
      host.signal.throwIfAborted();
      signal?.throwIfAborted();
      const input = args as Record<string, unknown>;
      if (
        host.pausePending ||
        host.pendingShells.length ||
        host.toolCallBudget.inFlight ||
        typeof input.reply !== "string" ||
        !input.reply.trim() ||
        !gate.canComplete(input.status, input.evidence)
      ) {
        return {
          content: [{ type: "text", text: COMPLETION_EVIDENCE_REQUIRED }],
          details: { isError: true },
        };
      }
      const reply = redactSecrets(input.reply, host.request.secrets ?? []);
      onComplete(reply);
      host.abortTurn();
      return terminatingToolResult(reply, {
        completion: input.status,
        evidence: input.evidence,
      });
    },
  };
}

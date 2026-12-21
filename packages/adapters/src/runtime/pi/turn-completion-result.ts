import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { isTerminatingReplyResult } from "../../approvals/approval-effect.js";
import type { ToolHost } from "./tools/pi-runtime-tools.js";
import { completionReceiptText } from "./turn-completion.prompt.js";

export function withCompletionReceipt(
  result: AgentToolResult<unknown>,
  id: string,
  host: ToolHost,
): AgentToolResult<unknown> {
  if (!host.completionGate || !id || host.pausePending || isTerminatingReplyResult(result))
    return result;
  return {
    ...result,
    content: [...result.content, { type: "text", text: completionReceiptText(id) }],
  };
}

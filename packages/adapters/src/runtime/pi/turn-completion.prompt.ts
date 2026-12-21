export const COMPLETION_RECOVERY_PROMPT =
  "The runtime has no verified completion or explicit stop for this work. Finish with the runtime completion tool. You may first make one available vetted read or tool-discovery call, through the normal permission checks. Do not retry writes or uncertain effects. A promise to continue does not start background work. Report remaining work as stopped if you cannot verify completion.";

export const COMPLETION_STOPPED_REPLY =
  "This run stopped without verified completion. No further work is scheduled by this completion check.";

export const COMPLETION_READ_REFUSED =
  "Completion recovery permits only one vetted read or discovery call. This call did not execute. Use the runtime completion tool to report verified results or an explicit stop.";

export const COMPLETION_EVIDENCE_REQUIRED =
  "Completion was not accepted. Cite successful tool call IDs for completed work, or report stop with the remaining work. Pending work and failed or skipped calls are not completion evidence.";

export function completionReceiptText(id: string): string {
  return `Runtime tool call ID: ${id}. This identifies the call; only a successful result is completion evidence.`;
}

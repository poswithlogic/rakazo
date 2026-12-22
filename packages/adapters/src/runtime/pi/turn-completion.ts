import type { ConnectorTool } from "@rakazo/adapter-kit";
import { toolResultError } from "../../runs/turn/tool-result-error.js";

export interface TurnCompletionState {
  version: 1;
  seenWork: boolean;
  recoveryUsed: boolean;
  remainingReads: number;
  recoveryTurns: number;
  completionAttempts: number;
  evidence: string[];
  pendingReadId?: string;
}

export class TurnCompletionGate {
  private state: TurnCompletionState;
  private resumedReadId?: string;

  constructor(saved?: unknown, resumingCallIds: readonly string[] = []) {
    const state = saved as TurnCompletionState | undefined;
    if (
      state &&
      (state.version !== 1 ||
        typeof state.seenWork !== "boolean" ||
        typeof state.recoveryUsed !== "boolean" ||
        ![0, 1].includes(state.remainingReads) ||
        !Number.isInteger(state.recoveryTurns) ||
        state.recoveryTurns < 0 ||
        state.recoveryTurns > 2 ||
        ![0, 1, 2].includes(state.completionAttempts ?? 0) ||
        (state.pendingReadId !== undefined &&
          (typeof state.pendingReadId !== "string" ||
            !state.pendingReadId ||
            !state.recoveryUsed ||
            state.remainingReads !== 0)) ||
        !Array.isArray(state.evidence) ||
        state.evidence.length > 256 ||
        state.evidence.some((id) => typeof id !== "string" || !id))
    ) {
      throw new Error("Unsupported turn completion checkpoint");
    }
    this.state = state
      ? {
          ...state,
          completionAttempts: state.completionAttempts ?? 0,
          evidence: [...state.evidence],
        }
      : {
          version: 1,
          seenWork: false,
          recoveryUsed: false,
          remainingReads: 1,
          recoveryTurns: 0,
          completionAttempts: 0,
          evidence: [],
        };
    this.resumedReadId = resumingCallIds.includes(state?.pendingReadId ?? "")
      ? state?.pendingReadId
      : undefined;
    this.state.pendingReadId = this.resumedReadId;
  }

  beforeTool(
    tool: Pick<
      ConnectorTool,
      "readOnly" | "readOnlyVetted" | "toolDiscovery" | "batch" | "explicitApproval"
    >,
    id?: string,
  ): boolean {
    if (this.completionExhausted) return false;
    if (this.state.recoveryUsed) {
      const safe =
        !tool.batch &&
        !tool.explicitApproval &&
        tool.readOnly !== false &&
        (tool.toolDiscovery === true || (tool.readOnly === true && tool.readOnlyVetted === true));
      if (!safe) return false;
      if (this.state.remainingReads === 0) {
        if (!id || id !== this.resumedReadId) return false;
        this.resumedReadId = undefined;
      }
      this.state.remainingReads = 0;
      this.state.pendingReadId = id;
    }
    this.state.seenWork = true;
    return true;
  }

  record(id: string, result: unknown, error?: unknown): void {
    this.state.evidence = this.state.evidence.filter((entry) => entry !== id);
    const value = result as
      | {
          details?: unknown;
          code?: unknown;
          exitCode?: unknown;
          skipped?: unknown;
          running?: unknown;
        }
      | undefined;
    const detail = (value?.details ?? value) as typeof value;
    if (id === this.state.pendingReadId && detail?.running !== true) {
      this.state.pendingReadId = undefined;
      this.resumedReadId = undefined;
    }
    const code = detail?.code ?? detail?.exitCode;
    if (
      !id ||
      error !== undefined ||
      result === undefined ||
      toolResultError(result) !== undefined ||
      detail?.skipped === true ||
      detail?.running === true ||
      (typeof code === "number" && code !== 0)
    )
      return;
    this.state.evidence.push(id);
    this.state.evidence = this.state.evidence.slice(-256);
  }

  canComplete(status: unknown, evidence: unknown): boolean {
    if (status === "stop") return true;
    return (
      status === "done" &&
      Array.isArray(evidence) &&
      (!this.state.seenWork || evidence.length > 0) &&
      evidence.every((id) => typeof id === "string" && this.state.evidence.includes(id))
    );
  }

  recordCompletionAttempts(count: number): void {
    this.state.completionAttempts = Math.min(2, this.state.completionAttempts + count);
  }

  get completionExhausted(): boolean {
    return this.state.completionAttempts === 2;
  }

  track<T>(id: string, completion: Promise<T>): Promise<T> {
    return completion.then(
      (result) => {
        this.record(id, result);
        return result;
      },
      (error) => {
        this.record(id, undefined, error);
        throw error;
      },
    );
  }

  finish(input: {
    toolResults: boolean;
    aborted?: boolean;
    paused?: boolean;
    uncertain?: boolean;
    pending?: boolean;
  }): "allow" | "continue" | "recover" | "stop" {
    if (input.aborted || input.paused || input.uncertain) return "allow";
    if (input.pending) return "continue";
    if (this.completionExhausted) return "stop";
    if (this.state.recoveryUsed) {
      this.state.recoveryTurns = Math.min(2, this.state.recoveryTurns + 1);
      return !input.toolResults || this.state.recoveryTurns === 2 ? "stop" : "allow";
    }
    if (input.toolResults || !this.state.seenWork) return "allow";
    this.state.recoveryUsed = true;
    return "recover";
  }

  snapshot(): TurnCompletionState {
    return { ...this.state, evidence: [...this.state.evidence] };
  }
}

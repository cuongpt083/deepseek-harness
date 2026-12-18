/** Minimal workflow observer vocabulary kept local now that the script-workflow seam is removed. */

import { brandString } from '@deepseek-ai/dsh-brand'
import type { Branded } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/cordis'

/** Identifies one workflow run. */
export type WorkflowRunId = Branded<'WorkflowRunId'>

/**
 * Brand a string as a {@link WorkflowRunId}.
 * @param id - raw id string.
 * @returns the same string, branded.
 */
export function WorkflowRunId(id: string): WorkflowRunId {
  return brandString<WorkflowRunId>(id)
}

/** Workflow identity carried by observer events. */
export interface WorkflowMeta {
  /** Short kebab-case workflow name. */
  name: string
  /** One-line description. */
  description: string
  /** Optional guidance on when the workflow applies. */
  whenToUse?: string
  /** Optional phase declarations. */
  phases?: readonly {
    /** Phase title. */
    title: string
    /** Optional one-line description. */
    detail?: string
    /** Optional provider override. */
    provider?: string
    /** Optional model override. */
    model?: string
  }[]
}

/** Identifying detail for a run carried by observer events. */
export interface WorkflowRunInfo {
  /** The run's id. */
  id: WorkflowRunId
  /** The run's validated meta block. */
  meta: WorkflowMeta
}

/** Settled run outcome carried by observer events. */
export interface WorkflowResultInfo {
  /** Why the run settled. */
  stopReason: 'completed' | 'cancelled' | 'error'
  /** Failure message when not completed. */
  error?: string
  /** Optional fatal code. */
  errorCode?: string
  /** Number of agent calls accepted by the run. */
  agentsStarted: number
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * A graph workflow run started.
     * @param info - the run's identity snapshot.
     * @mode emit
     */
    'workflow/start'(info: WorkflowRunInfo): void
    /**
     * A graph workflow emitted a progress line.
     * @param info - the run's identity snapshot.
     * @param message - progress message.
     * @mode emit
     */
    'workflow/log'(info: WorkflowRunInfo, message: string): void
    /**
     * A graph workflow run settled.
     * @param info - the run's identity snapshot.
     * @param result - settled run outcome.
     * @mode emit
     */
    'workflow/end'(info: WorkflowRunInfo, result: WorkflowResultInfo): void
  }
}

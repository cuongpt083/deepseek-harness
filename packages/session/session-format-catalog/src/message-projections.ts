/** Pure first-party message interpreters for detached current-format replay, including browser readers. */

import { imageOffloadProjection } from '@deepseek-ai/dsh-compaction-image-offload/projection'
import { advisorToolNoteProjection } from '@deepseek-ai/dsh-advisor/tool-note'
import { optimizerDecisionProjection } from '@deepseek-ai/dsh-context-optimizer/optimize-decision'
import { wastedDropProjection } from '@deepseek-ai/dsh-context-wasted/wasted-drop'
import type { SessionMessageProjection } from '@deepseek-ai/dsh-session/types'

/** Installed interpretation definitions; recovery listeners are mounted separately by their owning plugins. */
export const currentSessionMessageProjections: readonly SessionMessageProjection[] = [
  imageOffloadProjection,
  advisorToolNoteProjection,
  wastedDropProjection,
  optimizerDecisionProjection,
]

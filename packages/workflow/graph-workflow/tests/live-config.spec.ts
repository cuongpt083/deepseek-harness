/** Live graph-workflow configuration updates and update validation. */
import { describe, expect, it } from 'vitest'
import { createVolatile, updateVolatile } from '@deepseek-ai/cosmokit'
import type { Config } from '../src/index.ts'
import { loopHarness } from './harness.ts'

describe('graph workflow live settings', () => {
  it('reads volatile limits live and rejects a distill range conflict on update', async () => {
    const { ctx, serviceFiber } = await loopHarness([])
    const config = serviceFiber.effectiveConfig as Config
    expect(ctx.graphWorkflows.config.maxTurns).toBe(50)
    updateVolatile(config.maxTurns, createVolatile(7))
    updateVolatile(config.distill.maxSessions, createVolatile(2))
    serviceFiber.ctx.emit('loader/volatile-update', [['maxTurns'], ['distill', 'maxSessions']])
    expect(ctx.graphWorkflows.config.maxTurns).toBe(7)
    expect(ctx.graphWorkflows.config.distill.maxSessions).toBe(2)
    expect(() => serviceFiber.resolveConfig({
      enabled: true,
      workflowsRoot: 'workflows',
      distill: { toolResultMaxChars: 100, toolResultHeadChars: 80, toolResultTailChars: 30 },
    })).toThrow(/toolResultHeadChars.*toolResultTailChars/)
  })
})

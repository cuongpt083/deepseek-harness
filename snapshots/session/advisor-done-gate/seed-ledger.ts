/** Seeds an open advisor ledger before the snapshot turn starts. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-advisor'

/** Cordis plugin name. */
export const name = 'snapshot-seed-advisor-ledger'

/**
 * Append an open finding before each Agent's first step.
 * @param ctx - fixture context owning the listener.
 */
export function apply(ctx: Context): void {
  const seeded = new WeakSet<Agent>()
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    if (!seeded.has(agent)) {
      seeded.add(agent)
      agent.session.append('advisor/ledger', {
        ledger: {
          must_fix: ['Close the open item before finishing the turn.'],
          verify: [],
          do_not: [],
          pitfalls: [],
          closed: [],
        },
      })
    }
    return next()
  })
}

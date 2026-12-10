// Goal policy for the daily presets: keep automatic goal rounds from idling while background jobs run.
//
// Why the job reminder exists: since deepseek-harness d99d8afa43 the goal round
// driver waits for the subagent tree before it starts the next automatic round,
// but it does not wait for background jobs. If the model ends its turn only to
// wait for a job, the driver starts the next round at once; the model sees the
// job still running and ends the turn again, burning rounds until round-limit.
//
// Why inject at each round through agent/pre-step instead of on goal tool
// results: /goal creates goals through ctx.goals directly, so no tool result
// exists to carry a reminder. A one-shot reminder at creation is also far from
// the moment of risk and may be compacted away. Checking running jobs when each
// automatic round enters covers both entry points and adds nothing otherwise.
//
import { randomUUID } from 'node:crypto';

export const name = 'goal-policy';
export const inject = ['jobs'];

export const Config = {
  '~standard': {
    version: 1,
    vendor: name,
    validate(input) {
      if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length) {
        return { issues: [{ message: 'Expected an empty object' }] };
      }
      return { value: {} };
    },
  },
};

export function apply(ctx) {
  ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
    const decision = await next();
    if (decision.kind !== 'enter'
      || !messages.some(({ source }) => source.kind === 'goal' && source.round > 0)) return decision;
    const running = ctx.jobs.list(agent.session.id).filter(job => job.status === 'running');
    if (running.length === 0) return decision;
    const jobs = running.map(({ id, label }) => `- ${id}: ${label}`).join('\n');
    const reminder = {
      id: randomUUID(),
      role: 'user',
      content: [{
        type: 'text',
        text: 'These background jobs are still running:\n' + jobs
          + '\nIf only waiting remains, call job_output with wait: true to block on them within this turn. '
          + 'Do not end the turn just to wait: ending it immediately starts another goal round.',
      }],
      source: { kind: name },
    };
    return { ...decision, messages: [...decision.messages, reminder] };
  });
}

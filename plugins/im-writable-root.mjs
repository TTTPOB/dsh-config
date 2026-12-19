import { resolve } from 'node:path';

export const name = 'im-writable-root';

export function apply(ctx, { cwd, writableRoot }) {
  // Non-Web profiles can load the same home patch without an IM service.
  ctx.inject(['im', 'agents', 'agentPresets', 'sandboxPolicy'], scope => {
    const { im, agents, agentPresets, sandboxPolicy } = scope;
    const grants = new Map();
    function revoke(id) {
      grants.get(id)?.dispose();
      grants.delete(id);
    }
    function refresh(agent) {
      const { session } = agent;
      const record = im.sessions.get(session.id);
      if (record?.owner !== 'chat-router' || record.sessionId !== session.id) return;
      const preset = agentPresets.composedPreset(agent.ctx);
      const policy = sandboxPolicy.resolve({ session });
      if (!['assistant', 'assistant-async'].includes(preset) || record.composition.agentPreset !== preset ||
          resolve(record.composition.cwd) !== resolve(cwd) || resolve(policy.workspaceRoot) !== resolve(cwd) ||
          policy.mode !== 'workspace-write') {
        revoke(session.id);
        return;
      }
      if (grants.get(session.id)?.session === session) return;
      revoke(session.id);
      grants.set(session.id, { session, dispose: sandboxPolicy.registerWritableRoot(session, writableRoot) });
    }
    scope.on('agent/created', ({ agent }) => refresh(agent));
    scope.on('agent/disposed', ({ agent }) => {
      if (grants.get(agent.session.id)?.session === agent.session) revoke(agent.session.id);
    });
    scope.on('im/session/reset', record => revoke(record.sessionId));
    scope.on('session/event', (session, event) => {
      if (!['sandbox/mode', 'working-directory/change', 'agent-preset/selected'].includes(event.type)) return;
      const agent = agents.get(session.id);
      if (agent?.session === session) refresh(agent);
    });
    // Include live sessions when this plugin is reloaded after their creation.
    for (const record of im.sessions.list({ owner: 'chat-router' })) {
      const agent = agents.get(record.sessionId);
      if (agent) refresh(agent);
    }
  });
}
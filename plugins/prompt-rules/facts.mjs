function canReport(ctx, agent) {
  if (!agent) return false;
  const identity = ctx.get('sessionProjections')?.getProjections(agent.session, ['subagent']).values.subagent;
  return identity?.mode === 'continuable' && agent.session.isOwnSeq(identity.seq)
    && ctx.get('agents')?.get(agent.session.header.parentSession) !== undefined;
}

function teamEnabled(ctx, agent) {
  if (!agent) return false;
  try {
    return ctx.get('agentTeams')?.isEnabled(agent) ?? false;
  } catch (error) {
    if (error?.name === 'SubagentError' && error.code === 'UNAUTHORIZED') return false;
    throw error;
  }
}

export function computeFacts(ctx, context, assembled) {
  const { agent, modelSelection, scope, toolStep } = context;
  const has = name => assembled.sections.some(section => section.name === name && section.text.trim());
  const ptc = has('tools:ptc-only');
  const hasSdk = has('tools:sdk');
  const sdk = ptc && hasSdk;
  const language = hasSdk ? ctx.get('ptcRuntime')?.language : undefined;
  const ptcLanguage = language === 'typescript' || language === 'python' ? language : undefined;
  // Root declarations only expose direct calls; progressive registries also own SDK bindings.
  const definitions = ctx.get('progressiveTools')?.definitions(scope, toolStep)
    ?? toolStep?.declarations ?? ctx.tools.getAll(scope);
  const visible = new Map(definitions.map(tool => [tool.name, tool]));
  const tool = name => !ptc || sdk ? visible.get(name) : undefined;
  const props = name => tool(name)?.parameters?.properties;
  const backgroundJobs = Boolean(['bash', 'workflow'].some(name => props(name)?.run_in_background?.type === 'boolean')
    && props('job_output')?.job_id && props('job_kill')?.job_id);
  const messaging = props('send_message');
  const toolsPresent = !ptc || sdk ? [...visible.keys()] : [];
  const approval = agent && ctx.get('approval');
  return {
    provider: modelSelection?.provider ?? agent?.options?.provider,
    model: modelSelection?.model ?? agent?.options?.model,
    role: agent?.session.header.parentSession ? 'child' : 'root',
    // The string guidance historically checks for the SDK itself, independently of the PTC marker.
    executor: ptc ? 'ptc' : 'native', ptcLanguage, tsSdk: hasSdk && ptcLanguage === 'typescript', sdk,
    toolsPresent, hasTools: toolsPresent.length > 0,
    canReportToParent: Boolean(messaging?.agent && messaging.message && canReport(ctx, agent)),
    approvalNever: Boolean(approval && (approval.overrideOf(agent.session) ?? approval.config.policy ?? 'ask') === 'never'),
    teamEnabled: teamEnabled(ctx, agent), backgroundJobs,
    grepRegex: Boolean(props('grep')?.pattern),
    notifications: Boolean(backgroundJobs || tool('subagent') || messaging?.message),
  };
}

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import * as Plugin from "../plugins/prompt-rules/index.mjs";
import { verifyPtcModelTools } from "../scripts/profile-smoke-checks.mjs";

test("installed Loader selects fresh runtime capabilities without changing tools or SDK", {
  skip: !process.env.DSH_CLI_PACKAGE,
}, async t => {
  const runtime = createRequire(realpathSync(process.env.DSH_CLI_PACKAGE));
  const persona = createRequire(runtime.resolve("@deepseek-ai/dsh-persona"));
  const load = async (resolver, name) => import(pathToFileURL(resolver.resolve(name)).href);
  const { Context, Service } = await load(runtime, "@deepseek-ai/cordis");
  const { default: Loader } = await load(runtime, "@deepseek-ai/cordis-plugin-loader");
  const { default: Include } = await load(runtime, "@deepseek-ai/cordis-plugin-include");
  const { default: SystemPrompt, renderPrompt } = await load(persona, "@deepseek-ai/dsh-system-prompt");
  const { ToolStep } = await load(runtime, "@deepseek-ai/dsh-tools/pipeline");
  const { default: Tools, defineTool } = await load(runtime, "@deepseek-ai/dsh-tools");
  const resolver = createRequire(runtime.resolve("@deepseek-ai/dsh-tool-registry-ptc"));
  const { PtcRuntime } = await load(resolver, "@deepseek-ai/dsh-ptc-runtime");
  const NativeRegistry = await load(runtime, "@deepseek-ai/dsh-tool-registry-native");
  const { PtcToolRegistry } = await load(runtime, "@deepseek-ai/dsh-tool-registry-ptc");
  // Mirror the discovery service using actual, step-pinned PTC bindings.
  let active;
  function PtcRegistry(context) {
    active = new PtcToolRegistry(context, { name: "run_code", host: "bound" });
    active.mountRoot();
  }
  PtcRegistry.inject = ['tools', 'systemPrompt', 'ptcRuntime'];
  const { default: Subagents, SUBAGENT_DESCRIPTOR_VERSION } = await load(runtime, "@deepseek-ai/dsh-subagent");
  class AssemblyRuntime extends PtcRuntime {
    language = "typescript";
    isolation = "test";
    run() { throw new Error("No code execution in assembly tests"); }
  }
  class DirectoryFixture extends Service {
    constructor(ctx) { super(ctx, "workingDirectory"); }
  }
  const directory = mkdtempSync(join(tmpdir(), "runtime-guidance-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(Loader);
  for (const id of ['session-store', 'session-data-persisted', 'session-projection']) {
    const { default: plugin } = await import(pathToFileURL(runtime.resolve('@deepseek-ai/dsh-' + id)).href);
    await ctx.plugin(plugin);
  }
  await ctx.plugin(SystemPrompt, { includeHarnessIdentity: false });
  await ctx.plugin(Tools);
  await ctx.plugin(NativeRegistry).await();
  await ctx.plugin(AssemblyRuntime);
  for (const id of ['llm', 'agent', 'agent-loop']) {
    await ctx.plugin((await load(runtime, '@deepseek-ai/dsh-' + id)).default).await();
  }
  ctx.provide('progressiveTools', {
    definitions: (scope, step) => active?.declaredBy(step) ? active.bindings(scope, step) : step.declarations,
  });
  await ctx.plugin(DirectoryFixture);
  await ctx.plugin(Subagents, {});
  const disposers = {};
  function register(name, parameters = {}) {
    disposers[name] = ctx.tools.register(defineTool({
      name, description: "Fixture " + name, parameters,
      output: { schema: { type: "string" }, render: (_args, value) => [{ type: "text", text: value }] },
      execute() { throw new Error("No tool execution in assembly tests"); },
    }));
  }
  register("edit");
  register("bash", { run_in_background: { type: "boolean" } });
  for (const name of ["job_output", "job_kill"]) register(name, { job_id: { type: "string", required: true } });
  register("send_message", { agent: { type: "string", required: true }, message: { type: "string", required: true } });
  async function agent(sessionId, meta = {}, options = {}) {
    const handle = await ctx.agents.create({ sessionId, meta, ...options,
      agentOptions: { provider: "same-mocked-provider", model: "mock" } });
    return handle.agent;
  }
  const root = await agent("root-named-subagent");
  const child = await agent("child", { parentSession: root.id, origin: "subagent" });
  child.session.append("subagent/descriptor", { version: SUBAGENT_DESCRIPTOR_VERSION, mode: "continuable", provider: "fixture", label: "child" });
  const assemble = async (agent = root) => {
    const { sections, tools, contexts } = await ctx.systemPrompt.assemble({ scope: agent, agent, toolStep: ToolStep.capture(ctx.tools, agent) });
    return { sections, tools, contexts };
  };
  const before = await assemble();
  let childRegistry;
  async function selectRegistry(plugin) {
    await childRegistry?.dispose();
    childRegistry = await child.ctx.plugin(plugin).await();
  }
  await selectRegistry(PtcRegistry);
  const beforeTs = await assemble(child);
  await selectRegistry(NativeRegistry);
  const modulePath = new URL('../plugins/prompt-rules/index.mjs', import.meta.url);
  const yaml = join(directory, "cordis.yml");
  const wording = {
    native: 'Native tool calling', typescript: 'Promise.all', python: 'asyncio.gather',
    output: 'Output only', background: 'Background jobs', child: 'Send your report',
    sdkMessage: 'is an SDK binding here', grep: 'ripgrep', delegation: 'Delegation ownership', models: 'DSH task model routing',
  };
  writeFileSync(yaml, JSON.stringify([{ id: Plugin.name, name: modulePath.href, config: {} }]));
  const mounted = await ctx.plugin(Include, { path: pathToFileURL(yaml).href });
  const isRuntime = row => row.name === 'dsh-config:runtime-tooling-guidance' || row.name.startsWith('dsh-config:runtime-tooling-guidance:');
  const guidance = assembly => assembly.sections.filter(isRuntime).map(row => row.text).join('\n\n');
  function selected(assembly, keys) {
    const text = guidance(assembly);
    for (const key of Object.keys(wording)) assert.equal(text.includes(wording[key]), keys.includes(key), key + " in " + text);
    assert.equal(assembly.sections.filter(row => row.name === 'dsh-config:runtime-tooling-guidance').length, keys.length ? 1 : 0);
  }
  const native = await assemble();
  selected(native, ["native", "background"]);
  assert.throws(() => verifyPtcModelTools("fixture", ctx.tools.getAll(root), native, []), /PTC transport/);
  assert.deepEqual(native.tools, before.tools);
  assert.deepEqual(native.sections.filter(row => !isRuntime(row)), before.sections);
  selected(await assemble(child), ["native", "background", "child"]);
  for (let i = 0; i < 3; i++) assert.deepEqual(await assemble(), native);
  await selectRegistry(PtcRegistry);
  const ts = await assemble(child);
  selected(ts, ["typescript", "output", "background", "child", "sdkMessage"]);
  verifyPtcModelTools("fixture", active.bindings(child), ts, []);
  assert.deepEqual(ts.tools.map(row => row.name), ["run_code"]);
  assert.deepEqual(ts.tools, beforeTs.tools);
  assert.deepEqual(ts.sections.filter(row => !isRuntime(row) && row.name !== 'dsh-config:ptc-string-guidance'), beforeTs.sections);
  assert.ok(ts.sections.find(row => row.name === "tools:sdk").text.includes("send_message"));
  assert.deepEqual(await assemble(child), ts);
  await selectRegistry(NativeRegistry);
  selected(await assemble(child), ["native", "background", "child"]);
  const descriptor = mode => ({ version: SUBAGENT_DESCRIPTOR_VERSION, mode, provider: "fixture", label: "fixture" });
  const oneShot = await agent("one-shot", { parentSession: root.id, origin: "subagent" });
  oneShot.session.append("subagent/descriptor", descriptor("one-shot"));
  selected(await assemble(oneShot), ["native", "background"]);
  const orphan = await agent("orphan", { parentSession: "unreachable", origin: "subagent" });
  orphan.session.append("subagent/descriptor", descriptor("continuable"));
  selected(await assemble(orphan), ["native", "background"]);
  const seed = child.session.snapshotEvents();
  const inherited = await agent("fork-with-ancestor-identity", { parentSession: root.id, isSeeded: true },
    { seed, inheritedEventCount: seed.length });
  selected(await assemble(inherited), ["native", "background"]);
  const shadow = (name, parameters) => child.ctx.tools.register(defineTool({
    name, description: "Same name without the required capability", parameters,
    output: { schema: { type: "string" }, render: () => [] },
    execute() { throw new Error("No execution"); },
  }));
  const noBackgroundParameter = shadow("bash", {});
  selected(await assemble(child), ["native", "background", "child"]);
  noBackgroundParameter();
  const noJobId = shadow("job_output", {});
  selected(await assemble(child), ["native", "background", "child"]);
  noJobId();
  const messageOnlyTools = child.ctx.tools.restrict({ deny: ["bash", "job_output", "job_kill"] });
  selected(await assemble(child), ["native", "background", "child"]);
  messageOnlyTools();
  register("grep", { pattern: { type: "string", required: true } });
  for (const [registry, expected] of [[NativeRegistry, ["native"]], [PtcRegistry, ["typescript", "output"]]]) {
    await selectRegistry(registry);
    const keys = [...expected, "background", "child", ...(registry === PtcRegistry ? ["sdkMessage"] : [])];
    selected(await assemble(child), [...keys, "grep"]);
    const restrictGrep = child.ctx.tools.restrict({ deny: ["grep"] });
    selected(await assemble(child), keys);
    restrictGrep();
  }
  disposers.grep();
  delete disposers.grep;
  await selectRegistry(NativeRegistry);
  const noMessagingParameters = shadow("send_message", {});
  selected(await assemble(child), ["native", "background"]);
  noMessagingParameters();
  const hideBackground = child.ctx.tools.restrict({ deny: ["bash"] });
  selected(await assemble(child), ["native", "background", "child"]);
  hideBackground();
  const restrict = child.ctx.tools.restrict({ deny: ["job_kill", "send_message"] });
  selected(await assemble(child), ["native"]);
  await selectRegistry(PtcRegistry);
  selected(await assemble(child), ["typescript", "output"]);
  await selectRegistry(NativeRegistry);
  register("subagent");
  selected(await assemble(child), ["native", "background", "delegation", "models"]);
  await selectRegistry(PtcRegistry);
  selected(await assemble(child), ["typescript", "output", "background", "delegation", "models"]);
  const hideSubagent = child.ctx.tools.restrict({ deny: ["subagent"] });
  selected(await assemble(child), ["typescript", "output"]);
  hideSubagent();
  await selectRegistry(NativeRegistry);
  disposers.subagent();
  delete disposers.subagent;
  restrict();
  const complete = child.ctx.systemPrompt.section({ name: "complete", order: 0, complete: true, interpolate: false, text: "authoritative" });
  assert.equal(renderPrompt(await assemble(child)), "authoritative");
  complete();
  const hideSdk = child.ctx.on("system-prompt/assemble", async (_assembly, _context, next) => {
    const value = await next();
    return { ...value, sections: value.sections.filter(row => row.name !== "tools:sdk") };
  });
  await selectRegistry(PtcRegistry);
  selected(await assemble(child), []);
  hideSdk(); await selectRegistry(NativeRegistry);
  const hideAll = root.ctx.tools.restrict({ deny: Object.keys(disposers) });
  selected(await assemble(), []);
  hideAll();
  await mounted.dispose();
  assert.deepEqual(await assemble(), before);
  selected(await assemble(child), []);
});

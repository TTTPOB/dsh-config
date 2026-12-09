import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, realpathSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import * as Plugin from "../plugins/runtime-tooling-guidance.mjs";
import { verifyPtcModelTools } from "../scripts/profile-smoke-checks.mjs";

test("validates only supported literal wording overrides", () => {
  const validate = Plugin.Config["~standard"].validate;
  assert.deepEqual(validate({}).value.text, Plugin.DEFAULT_TEXT);
  for (const key of Object.keys(Plugin.DEFAULT_TEXT)) {
    const text = { [key]: "{{literal}}" };
    assert.equal(validate({ text }).value.text[key], text[key]);
  }
  assert.equal(validate({ text: { modelNotes: "machine route" } }).value.text.modelNotes, "machine route");
  for (const input of [null, [], { text: null }, { text: "x" }, { text: { typo: "x" } },
    { text: { native: " " } }, { text: { child: 1 } }, { text: { modelNotes: " " } }, { rules: [] }]) assert.ok(validate(input).issues);
});

test("parent reporting requires name-based messaging and follows the PTC SDK", async () => {
  let hook;
  let section;
  const child = { session: { header: { parentSession: "parent" }, isOwnSeq: seq => seq === 4 } };
  let properties;
  const services = {
    agents: { get: id => id === "parent" ? {} : undefined },
    sessionProjections: { snapshot: () => ({ values: { subagent: { mode: "continuable", seq: 4 } } }) },
    ptcRuntime: { language: "typescript" },
  };
  const text = { child: "fixture parent report", sdkMessage: "fixture SDK note", childBlocked: "fixture blocker report" };
  Plugin.apply({
    effect: callback => callback(),
    on: (_event, handler) => { hook = handler; },
    systemPrompt: { getSectionOrder: () => 0, section: value => { section = value; } },
    tools: { schemas: () => [{ name: "send_message", parameters: { properties } }] },
    get: name => services[name],
  }, Plugin.Config["~standard"].validate({ text }).value);
  async function assemble(agent, ptc) {
    const sections = [section, ...(ptc ? [{ name: "tools:ptc-only", text: "PTC" }, { name: "tools:sdk", text: "SDK" }] : [])];
    const result = await hook({}, { agent }, async () => ({ sections }));
    return result.sections.find(row => row.name === Plugin.SECTION)?.text ?? "";
  }
  properties = { agent: { type: "string" }, message: { type: "string" } };
  const native = await assemble(child, false);
  assert.ok(native.includes(text.child));
  assert.ok(!native.includes(text.sdkMessage));
  assert.ok((await assemble(child, true)).endsWith(text.child + "\n\n" + text.sdkMessage));
  assert.ok(!(await assemble(undefined, true)).includes(text.child));
  let override;
  services.approval = { config: { policy: "ask" }, overrideOf: () => override };
  assert.ok(!(await assemble(child, true)).includes(text.childBlocked));
  override = "never";
  assert.ok((await assemble(child, true)).endsWith(text.sdkMessage + "\n\n" + text.childBlocked));
  assert.ok(!(await assemble(undefined, true)).includes(text.childBlocked));
  delete services.approval;
  properties = { agent_id: properties.agent, message: properties.message };
  assert.ok(!(await assemble(child, true)).includes(text.child));
});

test("grep wording follows scoped visibility in Native and PTC", async () => {
  const restricted = {}, ordinary = {};
  const text = { grep: "Fixture-specific search guidance" };
  let hook, section;
  let grep = { name: "grep", parameters: { properties: { pattern: { type: "string" } } } };
  Plugin.apply({
    effect: callback => callback(),
    on: (_event, handler) => { hook = handler; },
    systemPrompt: { getSectionOrder: () => 0, section: value => { section = value; } },
    tools: { schemas: scope => scope === restricted ? [] : [grep] },
    get: () => undefined,
  }, Plugin.Config["~standard"].validate({ text }).value);
  async function assemble(scope, mode) {
    const sections = [section];
    if (mode !== "native") sections.push({ name: "tools:ptc-only", text: "PTC" });
    if (mode === "sdk") sections.push({ name: "tools:sdk", text: "SDK" });
    const result = await hook({}, { scope }, async () => ({ sections }));
    return result.sections.find(row => row.name === Plugin.SECTION)?.text ?? "";
  }
  for (const mode of ["native", "sdk"]) {
    assert.ok((await assemble(ordinary, mode)).includes(text.grep));
    assert.ok(!(await assemble(restricted, mode)).includes(text.grep));
  }
  assert.ok(!(await assemble(ordinary, "ptc-without-sdk")).includes(text.grep));
  grep = { ...grep, parameters: { properties: {} } };
  assert.ok(!(await assemble(ordinary, "native")).includes(text.grep));
});

test("delegation and model routing overrides follow subagent visibility", async () => {
  const text = { delegation: "Fixture delegation", models: "Fixture model routing", modelNotes: "Fixture local route" };
  let hook, section;
  Plugin.apply({
    effect: callback => callback(),
    on: (_event, handler) => { hook = handler; },
    systemPrompt: { getSectionOrder: () => 0, section: value => { section = value; } },
    tools: { schemas: (_scope, visible) => visible.map(name => ({ name })) },
    get: () => undefined,
  }, Plugin.Config["~standard"].validate({ text }).value);
  async function selected(mode, tools, expected) {
    const sections = [section];
    if (mode !== "native") sections.push({ name: "tools:ptc-only", text: "PTC" });
    if (mode === "sdk") sections.push({ name: "tools:sdk", text: "SDK" });
    const result = await hook({}, { toolSet: tools }, async () => ({ sections }));
    const guidance = result.sections.find(row => row.name === Plugin.SECTION)?.text ?? "";
    for (const [key, override] of Object.entries(text)) {
      assert.equal(guidance.includes(override), expected.includes(key), `${key}: ${mode} / ${tools}`);
      if (Object.hasOwn(Plugin.DEFAULT_TEXT, key)) {
        assert.ok(!guidance.includes(Plugin.DEFAULT_TEXT[key]), `${key} default must not leak into an override`);
      }
    }
    return guidance;
  }
  for (const mode of ["native", "sdk"]) {
    const guidance = await selected(mode, ["subagent"], ["delegation", "models", "modelNotes"]);
    assert.ok(guidance.endsWith(text.models + "\n\n" + text.modelNotes), "machine notes follow the shared routing");
    await selected(mode, ["subagent_fork", "list_subagent_models"], []);
  }
  await selected("ptc-without-sdk", ["subagent"], []);
});

test("model routing ends with the shared default when a machine has no notes", async () => {
  let hook, section;
  Plugin.apply({
    effect: callback => callback(),
    on: (_event, handler) => { hook = handler; },
    systemPrompt: { getSectionOrder: () => 0, section: value => { section = value; } },
    tools: { schemas: () => [{ name: "subagent" }] },
    get: () => undefined,
  }, Plugin.Config["~standard"].validate({}).value);
  const result = await hook({}, {}, async () => ({ sections: [section] }));
  assert.ok(result.sections.find(row => row.name === Plugin.SECTION).text.endsWith(Plugin.DEFAULT_TEXT.models));
});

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
  const { createScope } = await load(persona, "@deepseek-ai/dsh-scope");
  const { default: Tools, defineTool } = await load(runtime, "@deepseek-ai/dsh-tools");
  const resolver = createRequire(runtime.resolve("@deepseek-ai/dsh-tool-executor-ptc"));
  const { PtcRuntime } = await load(resolver, "@deepseek-ai/dsh-ptc-runtime");
  const NativeExecutor = pathToFileURL(runtime.resolve("@deepseek-ai/dsh-tool-executor-native")).href;
  const PtcExecutor = pathToFileURL(runtime.resolve("@deepseek-ai/dsh-tool-executor-ptc")).href;
  const { default: Agents } = await load(runtime, "@deepseek-ai/dsh-agent");
  const { default: Sessions } = await load(runtime, "@deepseek-ai/dsh-session");
  const subagentResolver = createRequire(runtime.resolve("@deepseek-ai/dsh-subagent"));
  const { default: SessionProjections } = await load(subagentResolver, "@deepseek-ai/dsh-session-projection");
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
  async function mountExecutor(context, module) {
    const path = join(directory, module === NativeExecutor ? "native.yml" : "ptc.yml");
    writeFileSync(path, JSON.stringify([{ id: "fixture-executor", name: module }]));
    return context.plugin(Include, { path: pathToFileURL(path).href });
  }
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(Loader);
  await ctx.plugin(SystemPrompt, { includeHarnessIdentity: false });
  await ctx.plugin(Tools);
  await mountExecutor(ctx, NativeExecutor);
  await ctx.plugin(AssemblyRuntime);
  await ctx.plugin(Sessions);
  await ctx.plugin(Agents);
  await ctx.plugin(SessionProjections);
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
  // Agent handles and model options are fixtures; no Host or model request is started.
  async function agent(id, header = {}, options = {}) {
    const key = {};
    let scope;
    await ctx.plugin(Object.assign(inner => { scope = createScope(inner, key); }, { inject: ["systemPrompt", "tools"] }));
    const session = ctx.sessions.create(id, { meta: header, ...options });
    return { id, ctx: scope.ctx, scope, key, session, options: { provider: "same-mocked-provider", model: "mock" } };
  }
  const root = await agent("root-named-subagent");
  await ctx.agents.enter(root, undefined);
  const child = await agent("child", { parentSession: root.id, origin: "subagent" });
  await ctx.agents.enter(child, root);
  child.session.append("subagent/descriptor", { version: SUBAGENT_DESCRIPTOR_VERSION, mode: "continuable", provider: "fixture", label: "child" });
  const assemble = (agent = root) => ctx.systemPrompt.assemble({ scope: agent.key, agent });
  const before = await assemble();
  let childExecutor;
  async function selectExecutor(plugin) {
    await childExecutor?.dispose();
    childExecutor = await mountExecutor(child.ctx, plugin);
  }
  await selectExecutor(PtcExecutor);
  const beforeTs = await assemble(child);
  ctx.ptcRuntime.language = "python";
  const beforePython = await assemble(child);
  ctx.ptcRuntime.language = "typescript";
  await selectExecutor(NativeExecutor);
  const modulePath = join(directory, "runtime-tooling-guidance.mjs");
  copyFileSync(new URL("../plugins/runtime-tooling-guidance.mjs", import.meta.url), modulePath);
  const yaml = join(directory, "cordis.yml");
  const wording = Object.fromEntries(Object.keys(Plugin.DEFAULT_TEXT).map(key => [key, "selected:" + key + " {{literal}}"]));
  writeFileSync(yaml, JSON.stringify([{ id: Plugin.name, name: pathToFileURL(modulePath).href, config: { text: wording } }]));
  const mounted = await ctx.plugin(Include, { path: pathToFileURL(yaml).href });
  const guidance = assembly => assembly.sections.find(row => row.name === Plugin.SECTION)?.text ?? "";
  function selected(assembly, keys) {
    const text = guidance(assembly);
    for (const key of Object.keys(wording)) assert.equal(text.includes(wording[key]), keys.includes(key), key + " in " + text);
    assert.equal(assembly.sections.filter(row => row.name === Plugin.SECTION).length, keys.length ? 1 : 0);
  }
  const native = await assemble();
  selected(native, ["native", "background"]);
  assert.throws(() => verifyPtcModelTools("fixture", ctx.tools.schemas(root.key), native, []), /PTC transport/);
  assert.deepEqual(native.tools, before.tools);
  assert.deepEqual(native.sections.filter(row => row.name !== Plugin.SECTION), before.sections);
  selected(await assemble(child), ["native", "background", "child"]);
  for (let i = 0; i < 3; i++) assert.deepEqual(await assemble(), native);
  await selectExecutor(PtcExecutor);
  const ts = await assemble(child);
  selected(ts, ["typescript", "output", "background", "child", "sdkMessage"]);
  verifyPtcModelTools("fixture", ctx.tools.schemas(child.key), ts, []);
  assert.deepEqual(ts.tools.map(row => row.name), ["run_code"]);
  assert.deepEqual(ts.tools, beforeTs.tools);
  assert.deepEqual(ts.sections.filter(row => row.name !== Plugin.SECTION), beforeTs.sections);
  assert.ok(ts.sections.find(row => row.name === "tools:sdk").text.includes("send_message"));
  ctx.ptcRuntime.language = "python";
  const python = await assemble(child);
  selected(python, ["python", "output", "background", "child", "sdkMessage"]);
  assert.ok(!guidance(python).includes("Promise.all"));
  assert.deepEqual(python.tools, beforePython.tools);
  assert.deepEqual(python.sections.filter(row => row.name !== Plugin.SECTION), beforePython.sections);
  ctx.ptcRuntime.language = "typescript";
  assert.deepEqual(await assemble(child), ts);
  await selectExecutor(NativeExecutor);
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
  const grep = shadow("grep", { pattern: { type: "string", required: true } });
  for (const [executor, expected] of [[NativeExecutor, ["native"]], [PtcExecutor, ["typescript", "output"]]]) {
    await selectExecutor(executor);
    const keys = [...expected, "background", "child", ...(executor === PtcExecutor ? ["sdkMessage"] : [])];
    selected(await assemble(child), [...keys, "grep"]);
    const restrictGrep = child.ctx.tools.restrict({ deny: ["grep"] });
    selected(await assemble(child), keys);
    restrictGrep();
  }
  grep();
  await selectExecutor(NativeExecutor);
  const noMessagingParameters = shadow("send_message", {});
  selected(await assemble(child), ["native", "background"]);
  noMessagingParameters();
  const hideBackground = child.ctx.tools.restrict({ deny: ["bash"] });
  selected(await assemble(child), ["native", "background", "child"]);
  hideBackground();
  const restrict = child.ctx.tools.restrict({ deny: ["job_kill", "send_message"] });
  selected(await assemble(child), ["native"]);
  await selectExecutor(PtcExecutor);
  selected(await assemble(child), ["typescript", "output"]);
  await selectExecutor(NativeExecutor);
  register("subagent");
  selected(await assemble(child), ["native", "background", "delegation", "models"]);
  await selectExecutor(PtcExecutor);
  selected(await assemble(child), ["typescript", "output", "background", "delegation", "models"]);
  const hideSubagent = child.ctx.tools.restrict({ deny: ["subagent"] });
  selected(await assemble(child), ["typescript", "output"]);
  hideSubagent();
  await selectExecutor(NativeExecutor);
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
  await selectExecutor(PtcExecutor);
  selected(await assemble(child), []);
  hideSdk(); await selectExecutor(NativeExecutor);
  const hideAll = root.ctx.tools.restrict({ deny: Object.keys(disposers) });
  selected(await assemble(), []);
  hideAll();
  await mounted.dispose();
  assert.deepEqual(await assemble(), before);
  selected(await assemble(child), []);
});

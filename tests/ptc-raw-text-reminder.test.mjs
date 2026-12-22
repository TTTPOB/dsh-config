import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, copyFileSync, writeFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import * as Plugin from "../plugins/ptc-raw-text-reminder.mjs";

const defaults = Plugin.Config["~standard"].validate({}).value;
const complexValue = "first line of the report\nsecond line of the report\nthird line of the report";
const complex = `const text = ${JSON.stringify(complexValue)};`;
const detect = code => Plugin.detectComplexText(code);

function listener(config = defaults) {
  let hook;
  Plugin.apply({ ptcRuntime: { language: "fixture" }, on(name, fn) { assert.equal(name, "tools/post-execute"); hook = fn; } }, config);
  return hook;
}
const exec = code => ({ name: "run_code", arguments: { code } });
const success = { value: "ok", content: [{ type: "text", text: "ok" }] };
const failure = text => ({ isError: true, error: { message: text }, content: [{ type: "text", text }] });

function wrap(run, config = defaults) {
  const runtime = { language: "typescript", executionInstructions: "Keep this policy.", programFormat: "function-body", run };
  let dispose;
  Plugin.apply({ ptcRuntime: runtime, effect(setup) { dispose = setup(); }, on() {} }, config);
  return { runtime, dispose };
}

test("raw values preserve interpolation text, structural newlines and suffix positions", async () => {
  const { runtime } = wrap(({ program }) => program);
  for (const eol of ["\n", "\r\n"]) {
    for (const text of ["", "_T2_", "_T22", "  _T2a", "@<<TAG", "end\\", '"\' ${notEvaluated} `', "a\r\nb\n", "\u2028\u2029\r", "/*"]) {
      const source = "return @<<_T2" + eol + text + (text.endsWith("\r") ? "\r\n" : eol) + " \t_T2;";
      const program = await runtime.run({ program: source });
      assert.equal(Function(program)(), text);
      const lines = code => code.split(/\r\n|[\r\n\u2028\u2029]/);
      assert.equal(lines(program).length, lines(source).length);
      assert.equal(lines(program).at(-1).indexOf(";"), lines(source).at(-1).indexOf(";"));
    }
    assert.equal(Function(await runtime.run({ program: "return @<<X" + eol + "X" }))(), "");
  }
});

test("code resumes after division and inside template expressions, not inside other tokens", async () => {
  const { runtime } = wrap(spec => spec);
  const untouched = { program: '/* @<< */ const r = /@<<X/; const s = "@<<Y"; // @<<\n`@<<Z`; @decorator class A {}' };
  assert.equal(await runtime.run(untouched), untouched);
  const spec = Object.freeze({
    program: 'const n = @<<X\n4\nX / 2; return [n, `@<<Z ${@<<Y\nhi\nY.toUpperCase()}`, @<<Z\nz\nZ]',
    bindings: [], signal: new AbortController().signal, stateOwner: {}, timeoutMs: 500,
  });
  const { program, ...rest } = await runtime.run(spec);
  assert.deepEqual(Function(program)(), [2, "@<<Z HI", "z"]);
  for (const [key, value] of Object.entries(rest)) assert.equal(value, spec[key]);
  assert.deepEqual({ ...rest, program: spec.program }, spec);
  const asi = await runtime.run({ program: "return\n@<<T\nignored\nT" });
  assert.equal(Function(asi.program)(), undefined);
});

test("invalid raw syntax points at the opener without invoking the runtime", async () => {
  const { runtime } = wrap(() => assert.fail("invalid code executed"));
  for (const raw of ["@<<1A\nx", "@<<A \nx", "@<<A\nx\nAB"]) {
    const { output, error } = await runtime.run({ program: "// header\r\n  " + raw });
    assert.deepEqual(output, []);
    assert.equal(error.kind, "exception");
    assert.ok(error.message.startsWith("SyntaxError at 2:3:"));
    assert.ok(error.message.endsWith("  2 |   " + raw.split("\n")[0] + "\n    |   ^"));
  }
});

test("unload restores own properties, disabled mode and runtime failures are transparent", async () => {
  const failure = { output: [], error: { kind: "exception", message: "business error" } };
  const run = () => failure;
  const { runtime, dispose } = wrap(run);
  const disabled = wrap(run, { ...defaults, enabled: false }).runtime;
  assert.equal(disabled.run, run);
  assert.equal(await runtime.run({ program: "throw Error(@<<E\nbusiness error\nE)" }), failure);
  assert.ok(runtime.executionInstructions.includes(disabled.executionInstructions));
  dispose();
  assert.deepEqual(runtime, disabled);
});

test("configuration defaults and validation", () => {
  assert.deepEqual(defaults, Plugin.DEFAULTS);
  const validate = Plugin.Config["~standard"].validate;
  for (const input of [null, [], { unknown: true }, { enabled: 1 }, { newlineEscapeThreshold: 0 }, { escapedQuoteLengthThreshold: 1.5 }, { successText: " " }, { rawFailureText: "  " }]) assert.ok(validate(input).issues);
  assert.equal(validate({ enabled: false, failureText: "custom", rawFailureText: "custom-raw" }).value.failureText, "custom");
  assert.equal(validate({ rawFailureText: "custom-raw" }).value.rawFailureText, "custom-raw");
  assert.equal(Plugin.detectComplexText(complex, { ...defaults, newlineEscapeThreshold: 3 }).length, 0);
  assert.equal(Plugin.detectComplexText('"a\\\"b"', { ...defaults, escapedQuoteLengthThreshold: 3 }).length, 1);
});

test("rejects an invalid minimum newline text length", () => {
  const validate = Plugin.Config["~standard"].validate;
  assert.ok(validate({ minNewlineTextLength: 0 }).issues);
});

test("does not remind for short escaped newline separators", async () => {
  const code = "['a', 'b'].join('\\n---\\n')";
  const downstream = { kind: "accept" };
  assert.equal(await listener()(exec(code), success, async () => downstream), downstream);
  const syntaxError = await listener()(exec(code), failure("SyntaxError: Unexpected token"), async () => downstream);
  assert.equal(syntaxError.additionalContexts[0].content[0].text, defaults.failureText);
  assert.equal(Plugin.detectComplexText(code, { ...defaults, minNewlineTextLength: 3 }).length, 1);
  assert.equal(Plugin.detectComplexText(code, { ...defaults, minNewlineTextLength: 4 }).length, 0);
});

test("does not flag short newline-joined separators", () => {
  const code = '["", "=====", ""].join("\\n")';
  assert.equal(detect(code).length, 0);
  assert.equal(Plugin.detectComplexText(code, { ...defaults, minNewlineTextLength: 5 }).length, 1);
  assert.equal(Plugin.detectComplexText(code, { ...defaults, minNewlineTextLength: 6 }).length, 0);
});

test("detects each escaped-text idiom with decoded values and source lines", () => {
  assert.deepEqual(detect("\n" + complex).map(({ line, value }) => ({ line, value })), [{ line: 2, value: complexValue }]);
  assert.equal(detect('"' + "a".repeat(81) + '\\"b"').length, 1);
  assert.equal(detect("'" + "a".repeat(81) + "\\'b'").length, 1);
  assert.equal(detect('`a\\`b`')[0].value, "a`b");
  assert.equal(detect('`a\\${b}`')[0].value, "a${b}");
  assert.equal(detect('["first line of the report", "second line",].join("\\n")')[0].value, "first line of the report\nsecond line");
  assert.equal(detect("['first line of the report', 'second line'].join('\\n')")[0].value, "first line of the report\nsecond line");
  assert.equal(detect('String.raw`a\\n`')[0].value, "a\\n");
  assert.equal(detect('String /* gap */ . raw`hi`').length, 1);
});

test("ignores ordinary literals, comments, regexes and existing raw literals", () => {
  for (const code of [
    '"short"', '"a\\nb"', '"a\\\\nb\\\\nc"', '"a\\\"b"',
    '// ' + complex + '\nreturn 1;', '/* String.raw`hi` */',
    'const regex = /a\\nb\\nc/;', 'const regex = /@<<X/;',
    'const literal = "@<<X";', '// @<<X\n' + complex,
    'const text = @<<X\n' + complex + '\nX;',
    'const text = @<<X\n`` and ```` and String.raw`hi`\nX;',
    '[value, "second line of the report"].join("\\n")', '["first line of the report", "second line"].join(",")',
  ]) {
    const expected = code.startsWith('// @') ? 1 : 0;
    assert.equal(detect(code).length, expected, code);
  }
  const raw = '@<<X\r\nhello\nX;\n' + complex;
  assert.equal(detect(raw)[0].line, 4);
});

test("decodes common escapes without executing expressions", () => {
  assert.equal(Plugin.decodeLiteral('"\\n\\t\\r\\\\\\\"\\\'\\`\\x41\\u0042\\u{1f600}"'), "\n\t\r\\\"'`AB😀");
  for (const code of ['"\\q"', '"\\xGG"', '"\\u{110000}"', '`a${code}`', '"unterminated']) assert.equal(Plugin.decodeLiteral(code), undefined);
  assert.equal(detect('["\\q", "second line of the report"].join("\\n")')[0].value, undefined);
});

test("masks only complete named headers and resumes detection immediately after an indented closing tag", () => {
  for (const newline of ["\n", "\r\n"]) {
    const code = ["const s = @<<_T2", " _T2_", "_T2X", complex, "  \t_T2; " + complex].join(newline);
    assert.deepEqual(detect(code).map(hit => [hit.line, hit.start]), [[5, code.lastIndexOf(JSON.stringify(complexValue))]]);
    assert.deepEqual(detect("@<<T" + newline + complex + newline + "T"), []);
  }
  for (const prefix of ["// @<<T", "/* @<<T\n */", "'@<<T'", "/@<<T/", "@<<1bad", "@<<T "]) {
    assert.equal(detect(prefix + "\n" + complex).length, 1, prefix);
  }
});

test("named previews round-trip collisions, structural newlines and bounded excerpts", () => {
  for (const value of ["", "plain", "  END;\nEND_,", "END\r\nEND_\r\nEND__", "a\n", "a\r", "a\r\nb", "a\nb\nc\nd", "a".repeat(301)]) {
    const preview = Plugin.renderRawLiteral(value);
    const [, , body, marker] = /^@<<([A-Za-z_]\w*)\n([\s\S]*?)\r?\n\1(\n\(truncated\))?$/.exec(preview);
    assert.ok(Plugin.hasRawLiteralAttempt(preview));
    assert.equal(body, value.split("\n").slice(0, 3).join("\n").slice(0, 300));
    assert.equal(Boolean(marker), body !== value);
  }
});

test("uncertain decoding skips the preview and failure snippets stay bounded", async () => {
  const call = exec('"\\qfirst line of the report\\n\\n"');
  const accepted = await listener()(call, success, async () => ({ kind: "accept" }));
  assert.equal(accepted.additionalContexts[0].content[0].text.includes("\n"), false);
  const preserved = { id: "downstream" };
  const blocked = { kind: "block", feedback: [{ type: "text", text: "blocked" }], additionalContexts: [preserved] };
  const result = await listener()(exec('"' + "a".repeat(100) + '\\n\\n"'), failure("ENOENT"), async () => blocked);
  assert.equal(result.kind, "block");
  assert.equal(result.feedback, blocked.feedback);
  assert.equal(result.additionalContexts[0], preserved);
  const message = result.additionalContexts[1].content[0].text;
  assert.equal(message.slice(message.indexOf("Line 1: ") + 8).length, 80);
  assert.match(Plugin.renderRawLiteral("a\rb\rc\rd"), /\na\rb\rc\n/);
});

test("root-only and enabled filtering always delegates exactly once", async () => {
  for (const [call, config] of [
    [{ ...exec(complex), parent: Symbol("parent") }, defaults],
    [{ ...exec(complex), name: "write" }, defaults],
    [exec("return 1;"), defaults], [exec(complex), { ...defaults, enabled: false }],
  ]) {
    let calls = 0;
    const decision = { kind: "accept" };
    assert.equal(await listener(config)(call, success, async () => { calls++; return decision; }), decision);
    assert.equal(calls, 1);
  }
});

test("success preserves accept/block decisions and contexts, adds valid fresh messages every time", async () => {
  for (const downstream of [
    { kind: "accept", value: "replacement", additionalContexts: [{ id: "existing" }] },
    { kind: "accept", content: [{ type: "text", text: "replacement" }] },
    { kind: "block", feedback: [{ type: "text", text: "blocked" }], additionalContexts: [{ id: "existing" }] },
  ]) {
    const hook = listener();
    const invoke = () => hook(exec(complex + '\nString.raw`hi`'), success, async () => downstream);
    const result = await invoke();
    const { additionalContexts, ...decision } = result;
    const { additionalContexts: old, ...expected } = downstream;
    assert.deepEqual(decision, expected);
    assert.deepEqual(additionalContexts.slice(0, -1), old ?? []);
    const message = additionalContexts.at(-1);
    assert.match(message.id, /^[\da-f-]{36}$/);
    assert.equal(message.role, "user");
    assert.deepEqual(message.source, { kind: Plugin.name });
    assert.equal(message.content[0].type, "text");
    assert.ok(message.content[0].text.includes('succeeded; do not rerun it. Line 1'));
    assert.ok(message.content[0].text.includes(Plugin.renderRawLiteral(complexValue)));
    assert.ok(message.content[0].text.includes('1 additional hits.'));
    assert.notEqual((await invoke()).additionalContexts.at(-1).id, message.id);
  }
});

test("detects raw literal attempts only in code positions", () => {
  for (const code of [
    "const s = @<<TAG\nbody\nTAG", "@<<bad-tag",
    "await tools.write({ content: @<<TEXT\nunterminated",
  ]) {
    assert.equal(Plugin.hasRawLiteralAttempt(code), true, code);
  }
  for (const code of [
    "return 1;", "// @<<X", "'@<<X'", "/@<<X/",
    "const s = '@<<T';", "/* @<<T */ return 1;", "const r = /@<<T/;",
    "@decorator class A {}",
  ]) {
    assert.equal(Plugin.hasRawLiteralAttempt(code), false, code);
  }
});

test("failure syntax formats trigger; raw failures route to rawFailureText and unrelated failures only trigger for complex code", async () => {
  for (const text of ['SyntaxError: Unexpected token', 'SyntaxError at 2:4: Unexpected token', 'code run failed (exception): SyntaxError at 2:4: Unexpected token', 'strip error\nLocation (JavaScript parse, approximate):\nline']) {
    const result = await listener()(exec('return 1;'), failure(text), async () => ({ kind: "accept" }));
    assert.equal(result.additionalContexts[0].content[0].text, defaults.failureText);
  }
  const unterminated = await listener()(exec(complex + "\nconst x = @<<T\nunfinished"), failure("SyntaxError at 2:11: Unterminated raw string literal"), async () => ({ kind: "accept" }));
  assert.equal(unterminated.additionalContexts[0].content[0].text, defaults.rawFailureText);
  assert.equal(unterminated.additionalContexts[0].content[0].text.includes("\n"), false);

  for (const [code, err] of [
    ["const x = @<<END\nbody\nEND;", "SyntaxError at 1:11: Unexpected token"],
    ["await tools.write({ content: @<<EOF\nbody\nEOF });", "SyntaxError at 3:1: Expected ',', got 'export'"],
    ["const x = @<<bad-tag", "SyntaxError at 1:11: Expected ident"],
    ["const x = @<<TAG\ntrailing", "strip error\nLocation (JavaScript parse, approximate):\nline"],
  ]) {
    const result = await listener()(exec(code), failure(err), async () => ({ kind: "accept" }));
    assert.equal(result.additionalContexts[0].content[0].text, defaults.rawFailureText, code);
  }

  // Raw-looking text inside a string literal or comment does not switch a non-raw syntax error to rawFailureText.
  for (const code of ['const s = "@<<T"; (', "// @<<T\n("]) {
    const result = await listener()(exec(code), failure("SyntaxError: Unexpected end of input"), async () => ({ kind: "accept" }));
    assert.equal(result.additionalContexts[0].content[0].text, defaults.failureText, code);
  }

  // Runtime errors with an unrelated raw literal still point at the remaining complex escaped string.
  const runtimeMixed = await listener()(exec("const ok = @<<T\nok\nT;\n" + complex), failure("ENOENT"), async () => ({ kind: "accept" }));
  assert.ok(runtimeMixed.additionalContexts[0].content[0].text.startsWith(defaults.failureText));
  assert.match(runtimeMixed.additionalContexts[0].content[0].text, /Line 4: /);

  for (const text of ["Timeout", "ENOENT", "Missing file"]) {
    const downstream = { kind: "accept" };
    assert.equal(await listener()(exec("return 1;"), failure(text), async () => downstream), downstream);
    const result = await listener()(exec(complex), failure(text), async () => downstream);
    assert.match(result.additionalContexts[0].content[0].text, /Line 1: /);
    assert.equal(result.additionalContexts[0].content[0].text.includes("\n"), false);
  }
  const custom = await listener({ ...defaults, failureText: "custom", rawFailureText: "custom-raw" })(exec("return 1;"), failure("SyntaxError"), async () => ({ kind: "accept" }));
  assert.equal(custom.additionalContexts[0].content[0].text, "custom");
  const customRaw = await listener({ ...defaults, failureText: "custom", rawFailureText: "custom-raw" })(exec("const x = @<<T\nbad"), failure("SyntaxError at 1:11: Unterminated raw string literal"), async () => ({ kind: "accept" }));
  assert.equal(customRaw.additionalContexts[0].content[0].text, "custom-raw");
});

test("installed Loader registers and disposes hook; built-in root run_code executes once", { skip: !process.env.DSH_CLI_PACKAGE }, async t => {
  const runtime = createRequire(realpathSync(process.env.DSH_CLI_PACKAGE));
  const load = async name => import(pathToFileURL(runtime.resolve(name)).href);
  const { Context } = await load("@deepseek-ai/cordis");
  const { default: Loader } = await load("@deepseek-ai/cordis-plugin-loader");
  const { default: Include } = await load("@deepseek-ai/cordis-plugin-include");
  const { default: Tools } = await load("@deepseek-ai/dsh-tools");
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(Loader);
  for (const id of ['session-store', 'session-data-persisted', 'session-projection']) {
    const { default: plugin } = await import(pathToFileURL(runtime.resolve('@deepseek-ai/dsh-' + id)).href);
    await ctx.plugin(plugin);
  }
  const persona = createRequire(runtime.resolve("@deepseek-ai/dsh-persona"));
  const { default: SystemPrompt } = await import(pathToFileURL(persona.resolve("@deepseek-ai/dsh-system-prompt")).href);
  await ctx.plugin(SystemPrompt, {});
  const ptcResolver = createRequire(runtime.resolve("@deepseek-ai/dsh-tool-registry-ptc"));
  const { PtcRuntime } = await import(pathToFileURL(ptcResolver.resolve("@deepseek-ai/dsh-ptc-runtime")).href);
  const PtcRegistry = pathToFileURL(runtime.resolve("@deepseek-ai/dsh-tool-registry-ptc")).href;
  let executions = 0;
  let seen;
  class FixtureRuntime extends PtcRuntime {
    language = "typescript";
    isolation = "test";
    resolve(request) { return { ...request, cwd: process.cwd(), timeoutMs: null }; }
    async run(spec) { executions++; seen = spec.program; return { output: [{ type: "text", text: "test output" }] }; }
  }
  const dir = mkdtempSync(join(tmpdir(), "ptc-reminder-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await ctx.plugin(FixtureRuntime);
  await ctx.plugin(Tools);
  const registryYaml = join(dir, "ptc.yml");
  writeFileSync(registryYaml, JSON.stringify([{ id: "fixture-registry", name: PtcRegistry }]));
  await ctx.plugin(Include, { path: pathToFileURL(registryYaml).href });
  const modulePath = join(dir, "ptc-raw-text-reminder.mjs");
  copyFileSync(new URL("../plugins/ptc-raw-text-reminder.mjs", import.meta.url), modulePath);
  const yaml = join(dir, "cordis.yml");
  writeFileSync(yaml, JSON.stringify([{ id: Plugin.name, name: pathToFileURL(modulePath).href, config: {} }]));
  const mounted = await ctx.plugin(Include, { path: pathToFileURL(yaml).href });
  const run = code => ctx.tools.execute({
    calls: [{ type: "tool-call", id: "fixture-call", name: "run_code", arguments: JSON.stringify({ code, description: "Fixture execution" }) }],
    signal: new AbortController().signal,
  });
  const batch = await run(complex);
  assert.equal(batch.results[0].result.isError, false, JSON.stringify(batch.results[0].result.content));
  assert.deepEqual(batch.results[0].result.value, { logs: ["test output"] });
  assert.equal(batch.additionalContexts.length, 1);
  assert.ok(batch.additionalContexts[0].content[0].text.includes("do not rerun it"));
  assert.equal(executions, 1);

  const source = "const x = @<<TAG\nhello\nTAG;";
  const raw = await run(source);
  assert.equal(raw.results[0].result.isError, false);
  assert.equal(Function(seen + " return x;")(), "hello");
  assert.equal(raw.additionalContexts.length, 0);
  const rawFailed = await run("const x = @<<TAG\nunfinished");
  assert.equal(rawFailed.results[0].result.isError, true);
  assert.equal(rawFailed.additionalContexts[0].content[0].text, defaults.rawFailureText);
  assert.equal(executions, 2);

  await mounted.dispose();
  assert.equal((await run(source + complex)).additionalContexts.length, 0);
  assert.equal(seen, source + complex);
  assert.equal(executions, 3);
});

for (const mode of [
  { executionMode: "per-call" },
  { executionMode: "persistent-in-memory", replScoped: false },
  { executionMode: "persistent-in-memory", replScoped: true },
  { executionMode: "vm-script", disableNodeApi: true },
]) {
  test(`Node PTC executes raw text and restores the provider: ${JSON.stringify(mode)}`, { skip: !process.env.DSH_CLI_PACKAGE }, async t => {
    const require = createRequire(realpathSync(process.env.DSH_CLI_PACKAGE));
    const load = name => import(pathToFileURL(require.resolve("@deepseek-ai/" + name)).href);
    const { Context } = await load("cordis");
    const ctx = new Context();
    t.after(() => ctx.fiber.dispose());
    for (const id of ["session-store", "fs-local", "subprocess-local", "sandbox-local", "session-data-persisted", "session-projection", "sandbox-policy", "ptc-runtime-node", "system-prompt", "tools"]) {
      const config = id === "ptc-runtime-node" ? mode : id === "sandbox-policy" ? { mode: "danger-full-access" } : {};
      await ctx.plugin((await load("dsh-" + id)).default, config);
    }
    const runtime = ctx.ptcRuntime;
    const before = runtime.executionInstructions;
    const run = program => runtime.run(runtime.resolve({ program, bindings: [] }));
    const program = 'const s: string = @<<END\r\n${noEval} `a` \\path\r\nEND_X\r\n  END; inspect(s);';
    assert.equal((await run(program)).error?.kind, "exception");
    const fiber = await ctx.plugin(Plugin, {});
    assert.ok(runtime.executionInstructions.includes("@<<"));
    assert.ok(!runtime.executionInstructions.includes("never as one template literal"));
    const result = await run(program);
    assert.ifError(result.error);
    assert.deepEqual(result.output, [{ type: "text", text: "${noEval} `a` \\path\r\nEND_X\n" }]);
    const broken = 'const t = @<<X\nbody\nX; const bad = ;';
    const failed = await run(broken);
    assert.match(failed.error.message, /SyntaxError at 3:16: .*\n  3 \| X; const bad = ;/);
    const invalid = 'const n: number = ;';
    const { error } = await run(invalid);
    assert.ok(error.message.startsWith(`SyntaxError at 1:${invalid.length}:`), error.message);
    assert.ok(error.message.includes("  1 | " + invalid));
    await fiber.dispose();
    assert.equal(runtime.executionInstructions, before);
    assert.equal((await run(program)).error?.kind, "exception");
  });
}

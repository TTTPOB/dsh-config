import assert from "node:assert/strict";
import test from "node:test";
import * as plugin from "../plugins/github-gh-reminder.mjs";

function fixture() {
  const pending = [], visible = [];
  const agent = {
    inbox: { nextStep: pending }, session: { deriveMessages: () => visible },
    inject(message) { pending.push(message); },
  };
  let post;
  plugin.apply({ on(event, handler) {
    assert.equal(event, "tools/post-execute");
    post = handler;
  } });
  async function call(url, options = {}, isError = false, decision = { kind: "accept" }) {
    const exec = { name: "web_fetch", arguments: { url }, agent, ...options };
    assert.equal(await post(exec, { isError }, async () => decision), decision);
  }
  return { agent, pending, visible, call };
}

test("only GitHub HTTP fetches inspect history", async () => {
  const { agent, pending, call } = fixture();
  agent.session.deriveMessages = () => assert.fail("unrelated call scanned history");
  await call("https://github.com", { name: "bash" });
  await call("https://github.com", {}, false, { kind: "block", feedback: [] });
  for (const url of ["invalid", "ftp://github.com", "https://github.com.example.org", "https://example.org/github.com"]) await call(url);
  assert.equal(pending.length, 0);
});

test("native and PTC calls share one pending hint, including network failures", async () => {
  const { pending, call } = fixture();
  await call("https://api.github.com/repos/a/b", { parent: {} }, true);
  assert.equal(pending.length, 1);
  assert.deepEqual(pending[0].content, [{ type: "text", text: "hint: use gh cli" }]);
  await Promise.all([call("https://github.com"), call("https://raw.githubusercontent.com/a/b/main/file", { parent: {} })]);
  assert.equal(pending.length, 1);
});

test("only the plugin's visible message suppresses a new hint after compression", async () => {
  const { visible, pending, call } = fixture();
  await call("https://GitHub.com/a/b");
  const hint = pending.shift();
  assert.equal(hint.source.kind, plugin.name);
  visible.push(hint);
  const url = "https://raw.githubusercontent.com/a/b/main/file";
  await call(url);
  assert.equal(pending.length, 0);
  visible[0] = { ...hint, source: { kind: "summary" } };
  await call(url);
  assert.equal(pending.length, 1);
  assert.notEqual(pending[0].id, hint.id);
});

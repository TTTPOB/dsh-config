import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { apply, startBroker } from '../plugins/sqlite-broker.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-sqlite-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = join(dir, 'state', 'db.sqlite');
  const socketPath = join(dir, 'broker.sock');
  return { dir, db, socketPath, allowedDatabases: [db] };
}

async function request(path, db, statements) {
  const client = createConnection({ path });
  client.setTimeout(1_000, () => client.destroy(new Error('Broker did not reply')));
  client.setEncoding('utf8');
  client.write(`${JSON.stringify({ db, statements })}\n`);
  let data = '';
  for await (const chunk of client) data += chunk;
  assert.match(data, /^[^\n]+\n$/);
  return JSON.parse(data);
}

const schema = { sql: 'CREATE TABLE entries (id INTEGER PRIMARY KEY, value TEXT)' };
const insert = (id, value) => ({ sql: 'INSERT INTO entries VALUES (?, ?)', params: [id, value] });

function rows(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare('SELECT id, value FROM entries ORDER BY id').all().map(({ id, value }) => [id, value]);
  } finally {
    db.close();
  }
}

test('a socket round trip creates the database and commits the batch with bound parameters', async t => {
  const { dir, db, socketPath, allowedDatabases } = fixture(t);
  t.after(await startBroker({ socketPath, allowedDatabases }));
  const dbRequest = `${dir}/state/../state/db.sqlite`;
  assert.deepEqual(await request(socketPath, dbRequest, [schema, insert(1, "文'本"), insert(2, null)]), { ok: true });
  assert.deepEqual(rows(db), [[1, "文'本"], [2, null]]);
});

test('an unlisted database is rejected before its directory is created', async t => {
  const { dir, socketPath, allowedDatabases } = fixture(t);
  t.after(await startBroker({ socketPath, allowedDatabases }));
  const forbiddenDir = join(dir, 'not-allowed');
  const reply = await request(socketPath, join(forbiddenDir, 'db.sqlite'), [schema]);
  assert.equal(reply.ok, false);
  assert.match(reply.error, /not allowlisted/);
  assert.equal(existsSync(forbiddenDir), false);
});

test('a failed statement rolls back earlier writes without affecting committed rows', async t => {
  const { dir, db, socketPath, allowedDatabases } = fixture(t);
  t.after(await startBroker({ socketPath, allowedDatabases }));
  assert.deepEqual(await request(socketPath, db, [schema, insert(1, 'kept')]), { ok: true });
  const attached = join(dir, 'external.sqlite');
  for (const failure of [insert(1, 'duplicate'), { sql: 'COMMIT' }, { sql: 'ATTACH DATABASE ? AS other', params: [attached] }]) {
    const reply = await request(socketPath, db, [insert(2, 'rolled back'), failure, insert(3, 'not run')]);
    assert.equal(reply.ok, false);
    assert.ok(reply.error);
    assert.deepEqual(rows(db), [[1, 'kept']]);
  }
  assert.equal(existsSync(attached), false);
});

test('the shell environment contributor exposes the listening socket until disposal', async t => {
  const config = fixture(t);
  const disposers = [];
  let contributor;
  t.after(async () => {
    for (const dispose of disposers.splice(0).reverse()) await dispose();
  });
  await apply({
    async effect(setup) {
      for await (const dispose of setup()) disposers.push(dispose);
    },
    shellEnv: {
      register(entry) {
        contributor = entry;
        const unregister = () => { contributor = undefined; };
        disposers.push(unregister);
        return unregister;
      },
    },
  }, config);
  const env = contributor.resolve({ name: 'bash' });
  assert.ok(Object.hasOwn(contributor.variables, 'DSH_SQLITE_BROKER'));
  assert.equal(env.DSH_SQLITE_BROKER, config.socketPath);
  assert.deepEqual(await request(env.DSH_SQLITE_BROKER, config.db, [schema]), { ok: true });
  for (const dispose of disposers.splice(0).reverse()) await dispose();
  assert.equal(existsSync(config.socketPath), false);
});

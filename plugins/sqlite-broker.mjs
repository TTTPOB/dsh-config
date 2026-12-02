import { once } from 'node:events';
import { lstatSync, mkdirSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, isAbsolute, resolve } from 'node:path';
import { DatabaseSync, constants } from 'node:sqlite';

export const name = 'sqlite-broker';
export const inject = ['shellEnv'];

const absolutePath = value => typeof value === 'string' && isAbsolute(value);

export const Config = {
  '~standard': {
    version: 1,
    vendor: name,
    validate(input) {
      if (!Array.isArray(input?.allowedDatabases) || !input.allowedDatabases.length
        || !input.allowedDatabases.every(absolutePath)) {
        return { issues: [{ path: ['allowedDatabases'], message: 'Expected a nonempty list of absolute database paths' }] };
      }
      return { value: input };
    },
  },
};

function executeBatch(line, allowedDatabases) {
  const request = JSON.parse(line);
  if (!absolutePath(request?.db)) throw new Error('Expected an absolute database path');
  const dbPath = resolve(request.db);
  if (!allowedDatabases.has(dbPath)) throw new Error(`Database is not allowlisted: ${dbPath}`);
  if (!Array.isArray(request.statements) || !request.statements.every(statement =>
    typeof statement?.sql === 'string' && (statement.params === undefined || (
      Array.isArray(statement.params) && statement.params.every(value =>
        value === null || typeof value === 'number' || typeof value === 'string'
      )
    ))
  )) throw new Error('Expected SQL statements with optional arrays of null, number or string parameters');

  mkdirSync(dirname(dbPath), { recursive: true });
  // The lock wait blocks the Host event loop, so keep it short.
  const db = new DatabaseSync(dbPath, { timeout: 1000 });
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      // Only the broker may control the transaction or open other database files.
      db.setAuthorizer(action => action === constants.SQLITE_ATTACH || action === constants.SQLITE_TRANSACTION
        ? constants.SQLITE_DENY : constants.SQLITE_OK);
      try {
        for (const { sql, params = [] } of request.statements) {
          const statement = db.prepare(sql);
          // prepare() compiles only the first statement; reject the rest instead of skipping it.
          if (sql.slice(statement.sourceSQL.length).trim()) throw new Error(`Expected one SQL statement: ${sql}`);
          statement.run(...params);
        }
      } finally {
        db.setAuthorizer(null);
      }
      db.exec('COMMIT');
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    db.close();
  }
}

export async function startBroker({ socketPath, allowedDatabases }) {
  const allowed = new Set(allowedDatabases.map(db => resolve(db)));
  if (lstatSync(socketPath, { throwIfNoEntry: false })?.isSocket()) unlinkSync(socketPath);

  const sockets = new Set();
  const server = createServer({ allowHalfOpen: true }, socket => {
    sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => sockets.delete(socket));
    socket.setEncoding('utf8');
    let input = '';
    function reply(response) {
      socket.end(`${JSON.stringify(response)}\n`);
      socket.destroySoon();
    }
    function read(chunk) {
      input += chunk;
      const newline = input.indexOf('\n');
      if (newline < 0) return;
      socket.off('data', read);
      socket.off('end', incomplete);
      try {
        executeBatch(input.slice(0, newline), allowed);
      } catch (error) {
        reply({ ok: false, error: error.message });
        return;
      }
      reply({ ok: true });
    }
    const incomplete = () => reply({ ok: false, error: 'Expected one newline-terminated JSON request' });
    socket.on('data', read);
    socket.once('end', incomplete);
  });
  await once(server.listen(socketPath), 'listening');
  return () => {
    // Node unlinks the Unix socket it bound when the server closes.
    const closed = new Promise((done, fail) => server.close(error => error ? fail(error) : done()));
    for (const socket of sockets) socket.destroy();
    return closed;
  };
}

export async function apply(ctx, config) {
  const runtimeDir = process.env.XDG_RUNTIME_DIR;
  if (!absolutePath(runtimeDir)) throw new Error('sqlite-broker requires an absolute XDG_RUNTIME_DIR');
  // The Host PID keeps concurrent Hosts from replacing each other's socket.
  const socketPath = resolve(runtimeDir, `dsh-sqlite-broker-${process.pid}.sock`);
  await ctx.effect(async function* () {
    yield await startBroker({ socketPath, allowedDatabases: config.allowedDatabases });
    ctx.shellEnv.register({
      name,
      variables: { DSH_SQLITE_BROKER: { description: 'Local SQLite write broker socket path' } },
      resolve: () => ({ DSH_SQLITE_BROKER: socketPath }),
    });
  }, 'sqlite-broker: serve socket');
}

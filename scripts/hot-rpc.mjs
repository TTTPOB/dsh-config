import childProcess from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

function query(command, args) {
  const result = childProcess.spawnSync(command, args, { encoding: 'utf8', timeout: 10000 });
  return result.status === 0 ? result.stdout.trim() : '';
}

// The launch token belongs to a process, not to the persistent browser signing key.
function discover(home) {
  const service = process.env.DSH_SERVICE || 'dsh-web.service';
  const status = query('systemctl', ['--user', 'show', '--property=MainPID,InvocationID', '--', service]);
  const pid = status.match(/^MainPID=([1-9]\d*)$/m)?.[1];
  const invocation = status.match(/^InvocationID=([0-9a-f]{32})$/m)?.[1];
  if (!pid || !invocation) throw new Error('No active DSH Web user service; check DSH_SERVICE or set DSH_HOT_URL');

  const env = fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0');
  const variable = key => env.find(v => v.startsWith(`${key}=`))?.slice(key.length + 1);
  const root = variable('DSH_HOME') || (variable('HOME') && join(variable('HOME'), '.dsh'));
  if (!root || !isAbsolute(root) || !isAbsolute(home) || resolve(root) !== resolve(home)) {
    throw new Error('DSH Web service does not match the target DSH_HOME');
  }

  const args = ['--no-pager', '--output=cat', '--grep=^dsh web: https?://', '-n', '1', `_SYSTEMD_INVOCATION_ID=${invocation}`];
  const startup = flags => query('journalctl', [...flags, ...args]).match(/^dsh web: (https?:\/\/\S+)$/)?.[1];
  const url = startup(['--user']) ?? startup([]);
  if (!url) throw new Error('No DSH Web startup URL in the current service journal; set DSH_HOT_URL');
  return url;
}

function localEntry(value) {
  const entry = URL.parse(value);
  if (!entry || !['http:', 'https:'].includes(entry.protocol) || !['127.0.0.1', '[::1]', 'localhost'].includes(entry.hostname)
    || entry.username || entry.password || entry.pathname !== '/' || entry.hash
    || entry.searchParams.size !== 1 || !entry.searchParams.get('token')) {
    throw new Error('Expected a loopback DSH Web startup URL with a token');
  }
  entry.pathname = '/connect';
  return entry;
}

async function connect(entry) {
  const response = await fetch(entry, { redirect: 'manual', signal: AbortSignal.timeout(10000) })
    .catch(() => { throw new Error('Cannot connect to the local DSH Web service'); });
  const cookie = response.headers.getSetCookie().find(v => v.startsWith('dsh-auth-'))?.split(';', 1)[0];
  if (response.status !== 302 || !cookie) throw new Error(`DSH Web authentication failed (HTTP ${response.status})`);
  return cookie;
}

// Closing this socket releases the API peer minted by /connect, even on RPC failure.
async function openPeer(entry, cookie) {
  const endpoint = new URL('/api/remote.mux', entry);
  endpoint.protocol = entry.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(endpoint, { headers: { cookie } });
  return new Promise((accept, reject) => {
    const timer = setTimeout(() => { socket.close(); reject(new Error('DSH Web peer timed out')); }, 10000);
    socket.onopen = () => { clearTimeout(timer); accept(socket); };
    socket.onerror = () => { clearTimeout(timer); reject(new Error('Cannot open the DSH Web API peer')); };
  });
}

export function createHotRpc({ home, url = process.env.DSH_HOT_URL }) {
  let entry;
  return async (method, args = {}) => {
    if (!/^[a-z][A-Za-z0-9]*$/.test(method)) throw new Error('Invalid pluginManager method');
    entry ??= localEntry(url ?? discover(home));
    const cookie = await connect(entry);
    const socket = await openPeer(entry, cookie);
    try {
      const endpoint = `pluginManager/${method}`;
      const rpcId = randomUUID();
      const response = await fetch(new URL(`/api/${endpoint}`, entry), {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(300000),
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId, method: endpoint, payload: { args } }),
      }).catch(() => { throw new Error(`DSH Web ${method} transport failed; outcome unknown`); });
      if (!response.ok) throw new Error(`DSH Web ${method} failed (HTTP ${response.status})`);
      const message = await response.json().catch(() => null);
      if (message?.type !== 'server-response' || message.rpcId !== rpcId || typeof message.result?.ok !== 'boolean') {
        throw new Error(`Invalid DSH Web ${method} response; outcome unknown`);
      }
      if (!message.result.ok) {
        const code = message.result.error?.code;
        const detail = typeof code === 'string' && /^gateway\/[a-z-]+$/.test(code) ? ` (${code})` : '';
        throw new Error(`DSH Web rejected ${method}${detail}`);
      }
      return message.result.value;
    } finally {
      socket.close();
    }
  };
}

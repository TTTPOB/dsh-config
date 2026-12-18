import { createConnection } from 'node:net';
import { hotSocket } from '../plugins/release-updater.mjs';

export function createHotRpc({ home, profile }) {
  const path = hotSocket(home, profile);
  return request => new Promise((resolve, reject) => {
    let sent = false;
    let response = '';
    const socket = createConnection(path, () => {
      sent = true;
      socket.write(JSON.stringify(request) + '\n');
    });
    socket.setEncoding('utf8');
    let failure;
    socket.setTimeout(300000, () => {
      failure = 'timed out';
      socket.destroy();
    });
    socket.on('data', chunk => { response += chunk; });
    socket.on('error', error => { failure = error.code ?? 'connection error'; });
    socket.on('close', () => {
      if (!sent) return reject(new Error(`No release-updater socket for ${profile} (${failure ?? 'disconnected'}); check the target DSH_HOME and running Host`));
      const unknown = reason => reject(new Error(
        `${profile}/${request.name}: ${reason}; outcome unknown. Check the running Host before retrying`,
      ));
      if (failure) return unknown(failure);
      let result;
      try {
        result = JSON.parse(response);
      } catch {
        return unknown(response ? 'Invalid Release response' : 'Release socket disconnected');
      }
      if (result?.error) return reject(new Error(`${profile}/${request.name}: ${result.error}`));
      if (result?.status !== 'applied' || result.name !== request.name || result.from !== request.from || result.version !== request.version) {
        return unknown('Invalid Release response');
      }
      resolve(result);
    });
  });
}

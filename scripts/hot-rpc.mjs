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
    socket.setTimeout(300000, () => socket.destroy());
    socket.on('data', chunk => { response += chunk; });
    socket.on('error', () => socket.destroy());
    socket.on('close', () => {
      if (!sent) return reject(new Error(`No release-updater socket for ${profile}; check the target DSH_HOME and running Host`));
      let result;
      try {
        result = JSON.parse(response);
      } catch {
        return reject(new Error('Release socket disconnected; outcome unknown'));
      }
      if (result?.error) return reject(new Error(`${request.name}: ${result.error}`));
      if (result?.status !== 'applied' || result.name !== request.name || result.from !== request.from || result.version !== request.version) {
        return reject(new Error('Invalid Release response; outcome unknown'));
      }
      resolve(result);
    });
  });
}

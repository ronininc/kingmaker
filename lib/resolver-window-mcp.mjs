import { spawn } from 'node:child_process';

const maxInitializeBytes = 64 * 1024;

// The spawn owner reads the first reply on this child's private stdout.
export async function initializeResolverMcp({ executable, args, env, binding, record, onExit }) {
  const child = spawn(executable, args, { env, stdio: ['pipe', 'pipe', 'ignore'] });
  let stop;
  const exited = new Promise(resolve => {
    child.once('close', resolve);
    child.once('error', resolve);
  });
  const close = () => stop ??= (async () => {
    child.stdin.destroy();
    child.kill('SIGTERM');
    const deadline = setTimeout(() => child.kill('SIGKILL'), 2_000);
    try { await exited; } finally { clearTimeout(deadline); }
  })();
  void exited.then(onExit).catch(() => {});
  try {
    await new Promise((resolve, reject) => {
      let response = Buffer.alloc(0);
      const fail = () => reject(Error('MEDIA_RESOLVER_MCP_INITIALIZE_FAILED'));
      const deadline = setTimeout(fail, 5_000);
      const onData = data => {
        if (response.length + data.length > maxInitializeBytes) return fail();
        response = Buffer.concat([response, data]);
        const newline = response.indexOf(10);
        if (newline < 0) return;
        try {
          const reply = JSON.parse(response.subarray(0, newline));
          if (reply.jsonrpc !== '2.0' || reply.id !== 1 || reply.error ||
              reply.result?.protocolVersion !== '2024-11-05' || !reply.result?.serverInfo?.name) return fail();
          resolve();
        } catch { fail(); }
      };
      child.stdin.on('error', fail);
      child.stdout.on('error', fail);
      child.stdout.on('data', onData);
      child.once('close', fail);
      child.once('error', fail);
      exited.then(() => clearTimeout(deadline));
      child.stdin.write(JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { protocolVersion: '2024-11-05', capabilities: {},
          clientInfo: { name: 'kingmaker-resolver', version: '1' } },
      }) + '\n');
      // Leave error listeners installed for the life of the streams.
      child.stdout.once('data', function checkSettled() {
        if (response.indexOf(10) >= 0) clearTimeout(deadline);
      });
    });
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    await record({ event: 'window-mcp-session-acknowledged', binding });
    return { child, close };
  } catch (error) {
    await close();
    throw error;
  }
}

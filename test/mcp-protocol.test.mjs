import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline';

const BIN = path.resolve(import.meta.dirname, '..', 'bin', 'video-qc-mcp.mjs');

function startClient() {
  const child = spawn(process.execPath, [BIN, '--mcp'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const rl = readline.createInterface({ input: child.stdout });
  const waiters = new Map();

  rl.on('line', (line) => {
    const msg = JSON.parse(line);
    if (msg.id != null && waiters.has(msg.id)) {
      const resolve = waiters.get(msg.id);
      waiters.delete(msg.id);
      resolve(msg);
    }
  });

  let nextId = 1;
  return {
    request(method, params = {}) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${method}`)), 15000);
        waiters.set(id, (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
    },
    notify(method, params = {}) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
    },
    close() {
      rl.close();
      child.kill();
    },
  };
}

test('MCP stdio server responds cleanly to initialize, ping, tools/list, and unknown tool error', async () => {
  const client = startClient();
  try {
    const init = await client.request('initialize', { protocolVersion: '2024-11-05', clientInfo: { name: 'test' } });
    assert.equal(init.result.serverInfo.name, 'video-qc-mcp');
    assert.equal(init.result.protocolVersion, '2024-11-05');

    client.notify('notifications/initialized');

    const ping = await client.request('ping');
    assert.deepEqual(ping.result, {});

    const list = await client.request('tools/list');
    const names = list.result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      'check_loudness',
      'detect_dead_air',
      'inspect_video',
      'master_loudness',
      'render_safezone_proof',
    ]);

    const missing = await client.request('tools/call', {
      name: 'inspect_video',
      arguments: { filePath: '/nonexistent/definitely-missing.mp4' },
    });
    assert.equal(missing.result.isError, true);
    assert.match(missing.result.content[0].text, /File not found/);
  } finally {
    client.close();
  }
});

import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import { WebSocket, WebSocketServer } from 'ws';

import { handlePluginWsProxy } from '@/modules/websocket/services/plugin-websocket-proxy.service.js';

for (const code of [4409, 1011, 1000, 1005, 1006]) {
  test(`plugin proxy preserves upstream close code ${code} and reason`, { timeout: 5000 }, async (t) => {
    const upstream = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    const gateway = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    t.after(() => {
      for (const server of [gateway, upstream]) {
        for (const socket of server.clients) socket.terminate();
        server.close();
      }
    });
    await Promise.all([once(upstream, 'listening'), once(gateway, 'listening')]);
    const port = (upstream.address() as AddressInfo).port;
    gateway.on('connection', (socket) => handlePluginWsProxy(socket, '/plugin-ws/web-terminal', () => port));
    upstream.on('connection', (socket) => {
      if (code === 1006) socket.terminate();
      else if (code === 1005) socket.close();
      else socket.close(code, 'session claimed elsewhere');
    });
    const client = new WebSocket(`ws://127.0.0.1:${(gateway.address() as AddressInfo).port}`);
    t.after(() => client.terminate());
    const [actualCode, reason] = await once(client, 'close');
    assert.equal(actualCode, code === 1006 ? 1011 : code === 1005 ? 1000 : code);
    assert.equal(reason.toString(), code === 1005 || code === 1006 ? '' : 'session claimed elsewhere');
  });
}

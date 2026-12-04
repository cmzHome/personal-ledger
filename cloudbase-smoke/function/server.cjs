const { createServer } = require('node:http');

function createSmokeServer() {
  return createServer((request, response) => {
    response.setHeader('Access-Control-Allow-Origin', '*');
    response.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (request.method === 'OPTIONS') {
      response.writeHead(204);
      response.end();
      return;
    }
    if (!['GET', 'HEAD'].includes(request.method)) {
      response.setHeader('Allow', 'GET, HEAD, OPTIONS');
      response.writeHead(405);
      response.end(JSON.stringify({ error: 'Read-only smoke test' }));
      return;
    }
    const url = new URL(request.url, 'http://localhost');
    const nonce = url.searchParams.get('nonce');
    if (nonce !== null && !/^[a-zA-Z0-9-]{16,64}$/.test(nonce)) {
      response.writeHead(400);
      response.end(JSON.stringify({ error: 'Invalid probe nonce' }));
      return;
    }
    response.writeHead(200);
    response.end(request.method === 'HEAD' ? undefined : JSON.stringify({
      service: 'ledger-cloudbase-smoke', version: 1, ok: true,
      nonce, serverTime: new Date().toISOString(),
    }));
  });
}

module.exports = { createSmokeServer };

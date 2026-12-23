import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../scripts/live-check.mjs');

const good = {
  '/api/public/order-health': [200, '{"orderRequests":"open"}'],
  '/custom-orders/': [200, '<form id="order-form"></form><script src="/js/order.js"></script>'],
  '/shop/': [200, '<a href="/custom-orders/">order</a>'],
  '/sitemap.xml': [200, '<urlset><url><loc>https://x/</loc></url></urlset>']
};

async function check(overrides = {}) {
  const routes = { ...good, ...overrides };
  const seen = [];
  const server = http.createServer((request, response) => {
    seen.push(`${request.method} ${request.url}`);
    const [status, body] = routes[request.url] || [404, 'no'];
    response.writeHead(status, { 'content-type': 'text/plain' });
    response.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const result = await new Promise((resolve) => {
    const child = spawn(process.execPath, [script, url]);
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { out += chunk; });
    child.on('close', (code) => resolve({ code, out }));
  });
  server.close();
  return { ...result, seen };
}

test('passes when order health is open and the form, shop and sitemap are up, using only GET', async () => {
  const result = await check();
  assert.equal(result.code, 0, result.out);
  assert.ok(result.seen.length >= 4 && result.seen.every((line) => line.startsWith('GET ')), result.seen.join(','));
});

test('fails with ORDER_HEALTH_DOWN when the health route answers 503', async () => {
  const result = await check({ '/api/public/order-health': [503, '{"error":"Order requests are not ready."}'] });
  assert.equal(result.code, 1);
  assert.match(result.out, /NAMED STOP \[ORDER_HEALTH_DOWN\]/u);
});

test('fails when health answers 200 but not "open" or not JSON (never approved on a guess)', async () => {
  for (const body of ['<html>ok</html>', '{"orderRequests":"closed"}', '{}']) {
    const result = await check({ '/api/public/order-health': [200, body] });
    assert.equal(result.code, 1, body);
  }
});

test('fails when the order form is gone from /custom-orders/', async () => {
  const result = await check({ '/custom-orders/': [200, '<h1>hello</h1>'] });
  assert.equal(result.code, 1);
  assert.match(result.out, /ORDER_FORM_MISSING/u);
});

test('fails when the shop has no path to the form, or the sitemap is down', async () => {
  assert.match((await check({ '/shop/': [200, 'nothing'] })).out, /SHOP_NO_PATH/u);
  assert.match((await check({ '/sitemap.xml': [500, 'x'] })).out, /SITEMAP_DOWN/u);
});

test('an unreachable site is a failure, not a pass', async () => {
  const result = await new Promise((resolve) => {
    const child = spawn(process.execPath, [script, 'http://127.0.0.1:9']);
    let out = '';
    child.stderr.on('data', (chunk) => { out += chunk; });
    child.on('close', (code) => resolve({ code, out }));
  });
  assert.equal(result.code, 1);
  assert.match(result.out, /ORDER_HEALTH_DOWN/u);
});

test('no URL is a usage error', async () => {
  const code = await new Promise((resolve) => spawn(process.execPath, [script]).on('close', resolve));
  assert.equal(code, 2);
});

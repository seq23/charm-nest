// The order form's limit, on both stores: the local one and the Cloudflare one (over SQLite, shaped like D1).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalStore } from '../src/local/store.mjs';
import { CloudflareStore } from '../src/cloudflare/store.mjs';
import { createApiHandler } from '../src/core/api.mjs';
import { ORDER_LIMIT, ORDER_WINDOW_MS } from '../src/core/order-limit.mjs';

const bracelet = {
  firstName: 'TEST', contactEmail: 'test@example.com', phone: '(901) 555-0100', requestedEmployee: '', productType: 'bracelet',
  orderType: 'custom', braceletStyle: 'beaded', quantity: 1, colors: ['Pink'], fulfillmentMethod: 'pickup', shippingAddress: {}, consent: true
};

// What public/js/order.js and studio.js put on screen for a refused request.
const shown = data => (data.details || [data.error]).join(' ');

const d1 = db => ({
  prepare(sql) {
    let args = [];
    const statement = {
      bind: (...values) => { args = values; return statement; },
      first: async () => db.prepare(sql).get(...args) ?? null,
      run: async () => db.prepare(sql).run(...args),
      all: async () => ({ results: db.prepare(sql).all(...args) })
    };
    return statement;
  },
  batch: async statements => Promise.all(statements.map(s => s.run()))
});

function setup(kind) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'charmnest-'));
  const local = new LocalStore({ dbPath: path.join(dir, 'db.sqlite'), uploadsDir: path.join(dir, 'uploads') });
  local.init();
  const store = kind === 'local' ? local : new CloudflareStore({ DB: d1(local.db) });
  const handle = createApiHandler({ store, env: { APP_ENV: 'development' } });
  const send = async (address, body = bracelet) => {
    const response = await handle(new Request('http://local/api/orders', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': address },
      body: JSON.stringify(body)
    }));
    return { status: response.status, data: await response.json() };
  };
  const orders = () => local.db.prepare('SELECT COUNT(*) AS n FROM orders').get().n;
  return { local, store, send, orders };
}

for (const kind of ['local', 'cloudflare']) {
  test(`${kind}: orders from one address stop at the limit, other addresses go on, and the window reopens`, async () => {
    const { local, send, orders } = setup(kind);
    for (let i = 0; i < ORDER_LIMIT; i++) assert.equal((await send('203.0.113.1')).status, 201, `order ${i + 1}`);
    const over = await send('203.0.113.1');
    assert.equal(over.status, 429);
    assert.match(shown(over.data), /try again in \d+ min/);
    assert.equal(orders(), ORDER_LIMIT, 'a refused request saves nothing');
    assert.equal((await send('203.0.113.2')).status, 201);

    const earlier = new Date(Date.now() - ORDER_WINDOW_MS - 1000).toISOString();
    local.db.prepare('UPDATE login_attempts SET first_failed_at=?').run(earlier);
    assert.equal((await send('203.0.113.1')).status, 201);
  });

  test(`${kind}: a form with mistakes uses none of the limit, and a double tap sends both`, async () => {
    const { send, orders } = setup(kind);
    for (let i = 0; i < ORDER_LIMIT + 5; i++) assert.equal((await send('203.0.113.3', { ...bracelet, contactEmail: '' })).status, 422);
    const both = await Promise.all([send('203.0.113.3'), send('203.0.113.3')]);
    assert.deepEqual(both.map(r => r.status), [201, 201]);
    assert.equal(orders(), 2);
    const mistake = await send('203.0.113.3', { ...bracelet, contactEmail: '' });
    assert.match(shown(mistake.data), /email/i, 'form mistakes are still listed');
  });

  test(`${kind}: the order count and the sign-in count are kept apart`, async () => {
    const { store, send } = setup(kind);
    for (let i = 0; i < ORDER_LIMIT; i++) await send('203.0.113.4');
    assert.deepEqual(await store.checkLoginLimit('203.0.113.4'), { allowed: true });
    await store.recordLogin('203.0.113.4', true);
    assert.equal((await send('203.0.113.4')).status, 429, 'signing in does not reset the order count');
  });

  test(`${kind}: when the count cannot be read, no order is saved`, async t => {
    const { local, send, orders } = setup(kind);
    t.mock.method(console, 'error', () => {});
    local.db.exec('DROP TABLE login_attempts');
    const failed = await send('203.0.113.5');
    assert.equal(failed.status, 500);
    assert.match(shown(failed.data), /try again in a few minutes/);
    assert.doesNotMatch(JSON.stringify(failed.data), /login_attempts|SQL/i);
    assert.equal(orders(), 0);
  });
}

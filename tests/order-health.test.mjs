import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalStore } from '../src/local/store.mjs';
import { createApiHandler } from '../src/core/api.mjs';

const env = { APP_ENV: 'development', SESSION_SECRET: '0123456789abcdef0123456789abcdef', MAKER_PASSWORD_HASH: 'unused' };

function realStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'charmnest-health-'));
  const store = new LocalStore({ dbPath: path.join(dir, 'db.sqlite'), uploadsDir: path.join(dir, 'uploads') });
  store.init();
  return store;
}

const ask = (store, method = 'GET') => createApiHandler({ store, env })(new Request('http://local/api/public/order-health', { method }));

test('order health is open when the store answers and the bracelet prices are set', async () => {
  const response = await ask(realStore());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, orderRequests: 'open' });
});

test('order health is 503 when the store cannot be read, with no internal detail', async () => {
  const store = { getSettings: async () => { throw new Error('D1 binding DB is missing at secret-host'); } };
  const response = await ask(store);
  assert.equal(response.status, 503);
  const text = await response.text();
  assert.doesNotMatch(text, /D1|secret-host|binding/u);
  assert.match(text, /not ready/u);
});

test('order health is 503 when a bracelet price is missing, blank, zero or not a number', async () => {
  for (const bad of ['', null, undefined, 0, '0', 'abc', 2.5]) {
    const store = { getSettings: async () => ({ localDropBraceletCents: bad, localCustomBraceletCents: 300 }) };
    assert.equal((await ask(store)).status, 503, `drop price ${String(bad)}`);
    const other = { getSettings: async () => ({ localDropBraceletCents: 200, localCustomBraceletCents: bad }) };
    assert.equal((await ask(other)).status, 503, `custom price ${String(bad)}`);
  }
});

test('order health is read-only: it never creates an order and refuses POST', async () => {
  const store = realStore();
  const before = (await store.listOrders?.({}))?.length;
  const response = await ask(store, 'POST');
  assert.notEqual(response?.status, 200);
  const after = (await store.listOrders?.({}))?.length;
  assert.equal(after, before);
});

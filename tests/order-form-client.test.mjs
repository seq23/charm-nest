// Runs the real public/js/order.js against a tiny fake page, so the gift link, the
// Needed-by check, the double-tap guard and the failure messages are tested as behaviour,
// not by reading the source.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'public/js/order.js'), 'utf8');

class El {
  constructor(value = '') {
    this.value = value;
    this.checked = false;
    this.disabled = false;
    this.textContent = '';
    this.className = '';
    this.min = '';
    this.scrolled = false;
    this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  }
  querySelectorAll() { return []; }
  append() {}
  replaceChildren() {}
  scrollIntoView() { this.scrolled = true; }
}

function run({ search = '', fields = {}, fetchImpl, today = new Date(2026, 11, 23, 12) } = {}) {
  const els = new Map();
  const get = (selector) => {
    if (!els.has(selector)) els.set(selector, new El());
    return els.get(selector);
  };
  get('[name="productType"]').value = 'bracelet';
  get('[name="quantity"]').value = '1';
  const neededBy = new El(fields.neededBy || '');
  const listeners = {};
  const form = {
    querySelector: get,
    elements: { neededBy },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    reset() {}
  };
  const calls = [];
  const sandbox = {
    document: { querySelector: (selector) => (selector === '#order-form' ? form : get(selector)), createElement: () => new El() },
    location: { search },
    FormData: class { get(name) { return fields[name] ?? null; } },
    fetch: (url, options) => {
      calls.push({ url, options });
      return fetchImpl(url, options);
    },
    Date: class extends Date { constructor(...args) { super(...(args.length ? args : [today])); } },
    URLSearchParams,
    JSON, Number, String, Promise, Array, Math
  };
  vm.runInNewContext(source, sandbox);
  const status = get('#order-status');
  const submit = async () => {
    const event = { preventDefault() {} };
    return listeners.submit(event);
  };
  return { get, form, neededBy, status, calls, submit, listeners, button: get('button[type="submit"]') };
}

const settingsOk = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ settings: {} }) });

test('the gift link pre-ticks the gift pouch and card for a bracelet', () => {
  const page = run({ search: '?product=bracelet&gift=1', fetchImpl: settingsOk });
  assert.equal(page.get('[name="giftPackaging"]').checked, true);
});

test('a plain bracelet link does not tick the gift pouch', () => {
  const page = run({ search: '?product=bracelet', fetchImpl: settingsOk });
  assert.equal(page.get('[name="giftPackaging"]').checked, false);
});

test('Needed-by cannot be before today (local date)', () => {
  const page = run({ fetchImpl: settingsOk });
  assert.equal(page.neededBy.min, '2026-12-23');
});

test('a past Needed-by date is refused before anything is sent', async () => {
  const page = run({ fields: { neededBy: '2026-12-22' }, fetchImpl: settingsOk });
  page.calls.length = 0;
  await page.submit();
  assert.equal(page.calls.filter((call) => call.url === '/api/orders').length, 0);
  assert.match(page.status.textContent, /today or a later date/u);
  assert.equal(page.status.scrolled, true);
  assert.equal(page.button.disabled, false);
});

test('today is accepted as Needed-by and the request is sent', async () => {
  const page = run({
    fields: { neededBy: '2026-12-23' },
    fetchImpl: (url) => (url === '/api/orders'
      ? Promise.resolve({ ok: true, json: () => Promise.resolve({ order: { id: 'CN-1', estimatedCents: 300 }, payment: {} }) })
      : settingsOk())
  });
  page.calls.length = 0;
  await page.submit();
  assert.equal(page.calls.filter((call) => call.url === '/api/orders').length, 1);
});

test('a second tap while the first request is in flight sends nothing', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const page = run({
    fetchImpl: (url) => (url === '/api/orders'
      ? gate.then(() => ({ ok: true, json: () => Promise.resolve({ order: { id: 'CN-1', estimatedCents: 300 }, payment: {} }) }))
      : settingsOk())
  });
  page.calls.length = 0;
  const first = page.submit();
  assert.equal(page.button.disabled, true);
  await page.submit();
  release();
  await first;
  assert.equal(page.calls.filter((call) => call.url === '/api/orders').length, 1);
  assert.equal(page.button.disabled, false);
});

test('a network failure or an HTML error page ends in a plain message, never a raw error', async () => {
  for (const fetchImpl of [
    (url) => (url === '/api/orders' ? Promise.reject(new TypeError('Failed to fetch')) : settingsOk()),
    (url) => (url === '/api/orders' ? Promise.resolve({ ok: false, json: () => Promise.reject(new SyntaxError('Unexpected token <')) }) : settingsOk())
  ]) {
    const page = run({ fetchImpl });
    await page.submit();
    assert.match(page.status.textContent, /was not sent/u);
    assert.match(page.status.textContent, /Nothing has been charged/u);
    assert.doesNotMatch(page.status.textContent, /Failed to fetch|Unexpected token/u);
    assert.equal(page.status.className, 'status error');
    assert.equal(page.button.disabled, false);
  }
});

test('a server refusal is shown as the server wrote it', async () => {
  const page = run({
    fetchImpl: (url) => (url === '/api/orders'
      ? Promise.resolve({ ok: false, json: () => Promise.resolve({ error: 'x', details: ['Enter a phone number.'] }) })
      : settingsOk())
  });
  await page.submit();
  assert.equal(page.status.textContent, 'Enter a phone number.');
});

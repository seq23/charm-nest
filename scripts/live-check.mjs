// Read-only live check (checkout-live): can a shopper reach the order form, and can the form take a request?
// GET requests only. It never submits an order. Usage: node scripts/live-check.mjs <base-url>
// Exit 0 = every check passed. Exit 1 = a named stop, printed as one line. Exit 2 = bad usage.
const base = (process.argv[2] || '').replace(/\/+$/u, '');
if (!/^https?:\/\//u.test(base)) {
  console.error('NAMED STOP [LIVE_CHECK_USAGE] usage: node scripts/live-check.mjs https://thecharmnest.com');
  process.exit(2);
}

const failures = [];

async function get(pathname) {
  try {
    const response = await fetch(`${base}${pathname}`, { redirect: 'follow', signal: AbortSignal.timeout(20000) });
    return { status: response.status, text: await response.text() };
  } catch (cause) {
    return { status: 0, text: '', error: cause?.name || 'network error' };
  }
}

const order = await get('/api/public/order-health');
let health = null;
try { health = JSON.parse(order.text); } catch { /* not JSON: counted as down below */ }
if (order.status !== 200 || health?.orderRequests !== 'open') {
  failures.push(`ORDER_HEALTH_DOWN /api/public/order-health answered ${order.status || order.error}: the order form cannot take a request`);
}

const form = await get('/custom-orders/');
if (form.status !== 200 || !form.text.includes('id="order-form"') || !form.text.includes('/js/order.js')) {
  failures.push(`ORDER_FORM_MISSING /custom-orders/ answered ${form.status || form.error} or the form is not on the page`);
}

const shop = await get('/shop/');
if (shop.status !== 200 || !shop.text.includes('/custom-orders/')) {
  failures.push(`SHOP_NO_PATH /shop/ answered ${shop.status || shop.error} or has no link to the order form`);
}

const sitemap = await get('/sitemap.xml');
if (sitemap.status !== 200 || !sitemap.text.includes('<loc>')) {
  failures.push(`SITEMAP_DOWN /sitemap.xml answered ${sitemap.status || sitemap.error}`);
}

if (failures.length) {
  for (const line of failures) console.error(`NAMED STOP [${line.split(' ')[0]}] ${line.slice(line.indexOf(' ') + 1)}`);
  process.exit(1);
}
console.log(`live check passed for ${base}: order health open, order form present, shop links to it, sitemap up`);

// Checks what a shopper and a search engine actually get: the built pages in dist/.
// Run after `npm run build` (npm run check does). Fails if dist/ is missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_PRICING } from '../src/core/constants.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const SITE = 'https://thecharmnest.com';

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

assert.ok(fs.existsSync(path.join(dist, 'index.html')), 'dist/ is missing: run npm run build first');

const pages = walk(dist)
  .filter((file) => file.endsWith('index.html'))
  .map((file) => {
    const route = path.relative(dist, path.dirname(file)).split(path.sep).join('/');
    return { route, html: fs.readFileSync(file, 'utf8') };
  });
const page = (route) => pages.find((entry) => entry.route === route)?.html ?? assert.fail(`no built page for "${route}"`);
const isNoindex = (html) => /<meta name="robots" content="noindex/u.test(html);
const indexable = pages.filter((entry) => !isNoindex(entry.html));

test('the build emitted the pages a shopper needs (and not an empty dist)', () => {
  const routes = pages.map((entry) => entry.route).sort();
  for (const needed of ['', 'shop', 'custom-orders', 'faq', 'shipping-and-returns', 'contact', 'school-drop']) {
    assert.ok(routes.includes(needed), `missing page "${needed}"`);
  }
});

test('every public page has a title, a description, a canonical URL and social tags', () => {
  assert.ok(indexable.length >= 10);
  for (const { route, html } of indexable) {
    const url = `${SITE}/${route ? `${route}/` : ''}`;
    const title = html.match(/<title>([^<]+)<\/title>/u)?.[1];
    assert.ok(title && title.length >= 10 && title.length <= 75, `${route}: title "${title}"`);
    assert.ok(html.includes(`<link rel="canonical" href="${url}">`), `${route}: canonical`);
    assert.ok(html.includes(`<meta property="og:url" content="${url}">`), `${route}: og:url`);
    assert.ok(html.includes(`<meta property="og:title" content="${title}">`), `${route}: og:title`);
    assert.ok(html.includes('<meta property="og:image" content="https://thecharmnest.com/images/products/'), `${route}: og:image`);
    assert.match(html, /<meta name="description" content="[^"]{40,}"/u, `${route}: description`);
    assert.equal((html.match(/<link rel="canonical"/gu) || []).length, 1, `${route}: one canonical`);
  }
});

test('page titles are all different', () => {
  const titles = indexable.map(({ html }) => html.match(/<title>([^<]+)<\/title>/u)[1]);
  assert.equal(new Set(titles).size, titles.length);
});

test('only the 404 page and the private Studio are noindex, and the sitemap lists exactly the rest', () => {
  assert.deepEqual(pages.filter((entry) => isNoindex(entry.html)).map((entry) => entry.route).sort(), ['404', 'studio']);
  const sitemap = fs.readFileSync(path.join(dist, 'sitemap.xml'), 'utf8');
  const listed = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/gu)].map((match) => match[1]).sort();
  const expected = indexable.map(({ route }) => `${SITE}/${route ? `${route}/` : ''}`).sort();
  assert.deepEqual(listed, expected);
});

function ldJson(html) {
  return [...html.matchAll(/<script type="application\/ld\+json">([^]*?)<\/script>/gu)].flatMap((match) => JSON.parse(match[1])['@graph']);
}

test('the shop page lists each priced product with the same price the page prints', () => {
  const html = page('shop');
  const products = ldJson(html).filter((item) => item['@type'] === 'Product');
  assert.equal(products.length, 2);
  const prices = products.map((item) => item.offers.price).sort();
  assert.deepEqual(prices, [(PUBLIC_PRICING.localDropBraceletCents / 100).toFixed(2), (PUBLIC_PRICING.localCustomBraceletCents / 100).toFixed(2)].sort());
  for (const item of products) {
    assert.equal(item.offers.priceCurrency, 'USD');
    assert.ok(html.includes(`$${Number(item.offers.price).toFixed(0)} `), `visible price for ${item.name}`);
  }
});

test('the FAQ structured data is the visible FAQ, question for question', () => {
  const html = page('faq');
  const asked = ldJson(html).find((item) => item['@type'] === 'FAQPage').mainEntity.map((item) => item.name);
  const shown = [...html.matchAll(/<summary>([^<]+)<\/summary>/gu)].map((match) => match[1].replaceAll('&amp;', '&'));
  assert.deepEqual(asked, shown);
  assert.ok(shown.some((question) => /gift/iu.test(question)), 'a gift question');
  assert.ok(shown.some((question) => /arrive|date/iu.test(question)), 'a timing question');
  assert.ok(shown.some((question) => /return/iu.test(question)), 'a returns question');
});

test('no page promises an arrival date or a cutoff the owner has not set', () => {
  for (const { route, html } of pages) {
    assert.doesNotMatch(html, /order by (dec|jan|monday|tuesday|wednesday|thursday|friday)|guaranteed (delivery|arrival)|arrives? (by|within) \d|ships? (in|within) \d/iu, `${route}: invented timing`);
  }
});

test('a shopper never sees "not connected yet" placeholders in the page HTML', () => {
  for (const { route, html } of indexable) {
    assert.doesNotMatch(html, /not connected yet|will appear here when connected/iu, route);
  }
});

test('the home page has no disabled TikTok button until a TikTok link is set', () => {
  const html = page('');
  assert.match(html, /<a id="home-tiktok"[^>]*class="[^"]*\bhidden\b/u);
  assert.doesNotMatch(html, /aria-disabled="true"/u);
});

test('every public page is one tap from the home page (nav or footer): none is an orphan', () => {
  const home = page('');
  for (const { route } of indexable) {
    if (route === '') continue;
    assert.ok(home.includes(`href="/${route}/"`), `home does not link to /${route}/`);
  }
});

test('every internal link and file a page uses exists in dist', () => {
  const missing = [];
  for (const { route, html } of pages) {
    for (const match of html.matchAll(/(?:href|src)="(\/[^"#?]*)(?:[?#][^"]*)?"/gu)) {
      const target = match[1];
      if (target.startsWith('/api/')) continue;
      const file = path.join(dist, target);
      const ok = fs.existsSync(file) && (fs.statSync(file).isFile() || fs.existsSync(path.join(file, 'index.html')));
      if (!ok) missing.push(`${route || '/'} -> ${target}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('the gift link on the shop page opens the order form with the gift pouch ticked', () => {
  assert.ok(page('shop').includes('href="/custom-orders/?product=bracelet&gift=1"'));
});

test('the order form tells the shopper about timing and that nothing is charged on sending', () => {
  const html = page('custom-orders');
  assert.match(html, /Nothing is charged when you send it/u);
  assert.match(html, /id="neededBy-help"/u);
  assert.match(page('shipping-and-returns'), /does not promise an arrival date up front/u);
});

test('product photos are web-sized: no page loads a raster image over 500 KB', () => {
  const heavy = [];
  for (const { route, html } of pages) {
    for (const match of html.matchAll(/src="(\/[^"?]+\.(?:png|jpe?g|webp))"/gu)) {
      const size = fs.statSync(path.join(dist, match[1])).size;
      if (size > 500 * 1024) heavy.push(`${route || '/'} ${match[1]} ${Math.round(size / 1024)} KB`);
    }
  }
  assert.deepEqual(heavy, []);
});

test('images that fill a card say their size so the page does not jump', () => {
  for (const { route, html } of indexable) {
    for (const match of html.matchAll(/<img [^>]*src="\/images\/products\/[^"]+\.webp"[^>]*>/gu)) {
      assert.match(match[0], /width="\d+"/u, `${route}: ${match[0]}`);
      assert.match(match[0], /height="\d+"/u, `${route}: ${match[0]}`);
    }
  }
});

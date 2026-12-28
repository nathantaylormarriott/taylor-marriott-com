import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { PRERENDER_ROUTES } from '../scripts/route-seo-data.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = join(root, 'dist');
const distIndex = join(distDir, 'index.html');

function routeToFilename(routePath) {
  return routePath === '/' ? 'index.html' : `${routePath.slice(1)}.html`;
}

function extractBetween(html, re) {
  const m = html.match(re);
  assert.ok(m, `pattern not found: ${re}`);
  return m[1];
}

function bodyAfterHead(html) {
  const idx = html.indexOf('</head>');
  assert.ok(idx !== -1, 'missing </head>');
  return html.slice(idx + '</head>'.length);
}

test('postbuild prerender: each route has unique canonical and title; body matches index', { timeout: 120_000 }, () => {
  if (!existsSync(distIndex)) {
    execSync('npm run build', { cwd: root, stdio: 'inherit' });
  }

  const indexHtml = readFileSync(distIndex, 'utf8');
  const indexBody = bodyAfterHead(indexHtml);

  for (const route of PRERENDER_ROUTES) {
    const file = join(distDir, routeToFilename(route.path));
    assert.ok(existsSync(file), `missing ${routeToFilename(route.path)}`);

    const html = readFileSync(file, 'utf8');
    const title = extractBetween(html, /<title>([^<]*)<\/title>/);
    const canonical = extractBetween(
      html,
      /<link rel="canonical" href="([^"]+)" id="seo-canonical"\s*\/?>/,
    );

    assert.equal(title, route.title.replace(/&/g, '&amp;'), `${route.path} title`);
    assert.equal(canonical, route.canonical, `${route.path} canonical`);
    assert.equal(bodyAfterHead(html), indexBody, `${route.path} body must match index.html`);
  }
});
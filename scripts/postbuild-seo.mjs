#!/usr/bin/env node
/**
 * Post-build SEO: stamp sitemap lastmod, write per-route static HTML for crawlers.
 * Runs after vite build — does not touch public-facing React pages.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRERENDER_ROUTES, jsonLdExtrasForRoute } from './route-seo-data.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = join(root, 'dist');
const distIndex = join(distDir, 'index.html');
const distSitemap = join(distDir, 'sitemap.xml');
const publicSitemap = join(root, 'public', 'sitemap.xml');
const today = new Date().toISOString().slice(0, 10);

for (const file of [distSitemap, publicSitemap]) {
  try {
    const xml = readFileSync(file, 'utf8');
    const updated = xml.replace(/<lastmod>[^<]+<\/lastmod>/g, `<lastmod>${today}</lastmod>`);
    if (updated !== xml) writeFileSync(file, updated);
  } catch {
    // dist/sitemap may not exist if build failed
  }
}

console.log(`[seo] sitemap lastmod → ${today}`);

function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function splitHeadBody(html) {
  const headClose = html.indexOf('</head>');
  if (headClose === -1) throw new Error('dist/index.html: missing </head>');
  return {
    head: html.slice(0, headClose + '</head>'.length),
    body: html.slice(headClose + '</head>'.length),
  };
}

function patchHead(headHtml, route) {
  let head = headHtml;
  const title = escapeHtml(route.title);
  const description = escapeHtml(route.description);
  const canonical = route.canonical;

  head = head.replace(/<title>[\s\S]*?<\/title>/, `<title>${title}</title>`);
  head = head.replace(
    /(<meta\s+name="description"\s+content=")[^"]*(")/,
    `$1${description}$2`,
  );
  head = head.replace(
    /(<link\s+rel="canonical"\s+href=")[^"]*("\s+id="seo-canonical"\s*\/?>)/,
    `$1${canonical}$2`,
  );
  head = head.replace(
    /(<meta\s+property="og:url"\s+content=")[^"]*("\s+id="seo-og-url"\s*\/?>)/,
    `$1${canonical}$2`,
  );
  head = head.replace(
    /(<meta\s+property="og:title"\s+content=")[^"]*("\s+id="seo-og-title"\s*\/?>)/,
    `$1${title}$2`,
  );
  head = head.replace(
    /(<meta\s+property="og:description"\s+content=")[^"]*("\s+id="seo-og-description"\s*\/?>)/,
    `$1${description}$2`,
  );
  head = head.replace(
    /(<meta\s+name="twitter:title"\s+content=")[^"]*("\s+id="seo-twitter-title"\s*\/?>)/,
    `$1${title}$2`,
  );
  head = head.replace(
    /(<meta\s+name="twitter:description"\s+content=")[^"]*("\s+id="seo-twitter-description"\s*\/?>)/,
    `$1${description}$2`,
  );

  const jsonLdRe = /(<script\s+type="application\/ld\+json"\s+id="seo-jsonld">\s*)([\s\S]*?)(\s*<\/script>)/;
  const jsonMatch = head.match(jsonLdRe);
  if (!jsonMatch) throw new Error('dist/index.html: missing seo-jsonld');
  const parsed = JSON.parse(jsonMatch[2].trim());
  const graph = parsed['@graph'];
  if (!Array.isArray(graph)) throw new Error('seo-jsonld: expected @graph array');
  const extras = jsonLdExtrasForRoute(route);
  for (const item of extras) {
    graph.push(item);
  }
  const serialized = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }, null, 2)
    .split('\n')
    .map((line) => `      ${line}`)
    .join('\n');
  head = head.replace(jsonLdRe, `$1${serialized}$3`);

  return head;
}

function routeToFilename(routePath) {
  if (routePath === '/') return 'index.html';
  return `${routePath.slice(1)}.html`;
}

let indexHtml;
try {
  indexHtml = readFileSync(distIndex, 'utf8');
} catch {
  console.warn('[seo] skip prerender: dist/index.html not found');
  process.exit(0);
}

const { head: indexHead, body: indexBody } = splitHeadBody(indexHtml);

for (const route of PRERENDER_ROUTES) {
  const patchedHead = patchHead(indexHead, route);
  const outHtml = patchedHead + indexBody;
  const outPath = join(distDir, routeToFilename(route.path));
  writeFileSync(outPath, outHtml);
  console.log(`[seo] prerender ${route.path} → ${routeToFilename(route.path)}`);
}
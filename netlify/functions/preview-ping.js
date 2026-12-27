/**
 * Prospect visit alerts. POST /api/preview-ping notifies a signed Grok Bot
 * webhook when a preview site or checkout page is opened. Independent of
 * BILLING_NOTIFY_LIVE. Never falls back to paid Twilio SMS.
 */
import crypto from 'node:crypto';
import { getStore } from '@netlify/blobs';
import { CLIENT_SITES } from './_shared/client-sites.js';
import { smsField } from '../../shared/sms-gsm.js';

const PLACE_ID_RE = /^[^\s?#&=]{6,256}$/;
const EVENTS = new Set(['preview_open', 'checkout_open']);
const MAX_BODY_BYTES = 2048;
const DEDUPE_MS = 30 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const HOUR_CAP = 20;
const LOOKUP_MS = 2500;
const SITE_ORIGIN = 'https://taylor-marriott.com';
const NETLIFY_ORIGIN_RE = /^https:\/\/[a-z0-9-]+\.netlify\.app$/;
const BOT_UA_RE =
  /bot|crawl|spider|slurp|headless|lighthouse|facebookexternalhit|whatsapp|telegrambot|netlify|taylor-marriott-checkout-preview/i;
const STORE_NAME = 'preview-pings';
const GLOBAL_KEY = 'global:hourly';

let storeOverride = null;
let fetchOverride = null;
let envOverride = null;
let nowOverride = null;

export function setPreviewPingStoreForTests(store) {
  storeOverride = store;
}

export function setPreviewPingFetchForTests(fn) {
  fetchOverride = fn;
}

export function setPreviewPingEnvForTests(env) {
  envOverride = env;
}

export function setPreviewPingNowForTests(fn) {
  nowOverride = fn;
}

function env() {
  return envOverride || process.env;
}

function fetchImpl() {
  return fetchOverride || fetch;
}

function nowMs() {
  return nowOverride ? nowOverride() : Date.now();
}

function pingStore() {
  return storeOverride || getStore({ name: STORE_NAME, consistency: 'strong' });
}

function allowedOrigin(origin) {
  return origin === SITE_ORIGIN || NETLIFY_ORIGIN_RE.test(origin);
}

function corsHeaders(request) {
  const origin = request.headers.get('origin') || '';
  const headers = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
  };
  if (allowedOrigin(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

function emptyResponse(request, status) {
  return new Response(null, { status, headers: corsHeaders(request) });
}

function jsonError(request, error, status) {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(request),
    },
  });
}

function byteLength(text) {
  return new TextEncoder().encode(String(text ?? '')).length;
}

function isBotUa(ua) {
  return BOT_UA_RE.test(String(ua || ''));
}

function originIgnored(event, origin) {
  if (!origin) return false;
  if (event === 'preview_open') return !NETLIFY_ORIGIN_RE.test(origin);
  if (event === 'checkout_open') return origin !== SITE_ORIGIN;
  return false;
}

function previewHostFromUrl(raw) {
  try {
    const url = new URL(String(raw || ''));
    if (url.protocol !== 'https:' || url.username || url.password) return '';
    const host = url.hostname.toLowerCase();
    if (!host.endsWith('.netlify.app') || host === 'netlify.app') return '';
    return host;
  } catch {
    return '';
  }
}

function httpsNetlifyUrl(raw) {
  const host = previewHostFromUrl(raw);
  if (!host) return '';
  try {
    const url = new URL(String(raw || ''));
    url.hash = '';
    return url.toString();
  } catch {
    return '';
  }
}

function registryBusiness(placeId) {
  const hit = CLIENT_SITES[placeId];
  return hit && hit.business ? smsField(hit.business, 40) : '';
}

function resolveBusiness(placeId, posted) {
  return registryBusiness(placeId) || smsField(posted, 40) || 'A prospect';
}

export function normalizeProspectPhone(raw) {
  let text = String(raw || '').trim();
  if (!text) return '';
  try {
    text = decodeURIComponent(text);
  } catch {
    /* keep raw */
  }
  text = text.replace(/^tel:/i, '').trim();
  let digits = text.replace(/[^\d+]/g, '');
  if (digits.startsWith('00')) digits = `+${digits.slice(2)}`;
  if (digits.startsWith('0')) digits = `+44${digits.slice(1)}`;
  if (!digits.startsWith('+') && /^44\d{9,10}$/.test(digits)) digits = `+${digits}`;
  const cleaned = smsField(digits, 16);
  if (!/^\+[1-9]\d{7,14}$/.test(cleaned)) return '';
  return cleaned;
}

export function firstTelHref(html) {
  const match = String(html || '').match(/href\s*=\s*["']?\s*tel:([^"'>\s]+)/i);
  return match ? match[1] : '';
}

async function readStoreJson(store, key) {
  try {
    return (await store.get(key, { type: 'json' })) || null;
  } catch (err) {
    console.error('[preview-ping] store read failed', err && err.message);
    return null;
  }
}

async function writeStoreJson(store, key, value) {
  try {
    await store.setJSON(key, value);
  } catch (err) {
    console.error('[preview-ping] store write failed', err && err.message);
  }
}

async function lookupProspectPhone(pageUrl) {
  const target = httpsNetlifyUrl(pageUrl);
  if (!target) return '';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOOKUP_MS);
  try {
    const res = await fetchImpl()(target, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'User-Agent': 'taylor-marriott-preview-ping',
      },
    });
    if (!res || !res.ok) return '';
    const html = await res.text();
    return normalizeProspectPhone(firstTelHref(html));
  } catch (err) {
    console.error('[preview-ping] phone lookup failed', err && err.message);
    return '';
  } finally {
    clearTimeout(timer);
  }
}

function alertsEnabled() {
  return String(env().PREVIEW_PING_ALERTS || '') !== '0';
}

async function postVisitWebhook({ placeId, business, event, url, phone }) {
  const webhookUrl = String(env().GROK_VISIT_WEBHOOK_URL || '').trim();
  const secret = String(env().GROK_VISIT_WEBHOOK_SECRET || '').trim();
  if (!webhookUrl || !secret) {
    console.error('NO_WEBHOOK');
    return false;
  }

  const body = JSON.stringify({
    place_id: placeId,
    business,
    event,
    url,
    phone,
    timestamp: new Date().toISOString(),
  });
  const t = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');

  const res = await fetchImpl()(webhookUrl, {
    method: 'POST',
    headers: {
      'X-TM-Signature': `t=${t},v1=${sig}`,
      'Content-Type': 'application/json',
    },
    body,
  });
  if (!res || !res.ok) {
    const err = new Error(`Webhook ${res && res.status}`);
    err.code = 'WEBHOOK';
    throw err;
  }
  return true;
}

async function maybeAlert({ placeId, event, business, url }) {
  const store = pingStore();
  const key = `${event}:${placeId}`;
  const now = nowMs();

  const prior = await readStoreJson(store, key);
  const lastAlertAt = prior && prior.lastAlertAt ? Date.parse(prior.lastAlertAt) : NaN;
  if (Number.isFinite(lastAlertAt) && now - lastAlertAt < DEDUPE_MS) {
    return;
  }

  const hourly = await readStoreJson(store, GLOBAL_KEY);
  const recent = Array.isArray(hourly && hourly.alerts)
    ? hourly.alerts.map((t) => Number(t)).filter((t) => Number.isFinite(t) && now - t < HOUR_MS)
    : [];
  if (recent.length >= HOUR_CAP) {
    console.error('[preview-ping] hourly alert cap reached', recent.length);
    return;
  }

  let phone = '';
  try {
    phone = await lookupProspectPhone(url);
  } catch (err) {
    console.error('[preview-ping] phone lookup failed', err && err.message);
    phone = '';
  }

  await writeStoreJson(store, key, { lastAlertAt: new Date(now).toISOString() });

  if (!alertsEnabled()) {
    return;
  }

  try {
    const sent = await postVisitWebhook({ placeId, business, event, url, phone });
    if (!sent) return;
    recent.push(now);
    await writeStoreJson(store, GLOBAL_KEY, { alerts: recent });
  } catch (err) {
    console.error('[preview-ping] webhook failed', err && err.code, err && err.message);
  }
}

export default async (request) => {
  if (request.method === 'OPTIONS') return emptyResponse(request, 204);
  if (request.method !== 'POST') return emptyResponse(request, 405);

  const declared = Number(request.headers.get('content-length') || '');
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return jsonError(request, 'Body too large', 400);
  }

  let raw = '';
  try {
    raw = await request.text();
  } catch {
    return jsonError(request, 'Invalid body', 400);
  }
  if (byteLength(raw) > MAX_BODY_BYTES) {
    return jsonError(request, 'Body too large', 400);
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return jsonError(request, 'Invalid JSON', 400);
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return jsonError(request, 'Invalid JSON', 400);
  }

  const event = String(payload.event || '').trim();
  const placeId = String(payload.place_id || '').trim();
  if (!EVENTS.has(event)) {
    return jsonError(request, 'Invalid event', 400);
  }
  if (!placeId || !PLACE_ID_RE.test(placeId)) {
    return jsonError(request, 'Invalid place_id', 400);
  }

  const origin = request.headers.get('origin') || '';
  const ua = request.headers.get('user-agent') || '';
  if (isBotUa(ua) || originIgnored(event, origin)) {
    return emptyResponse(request, 204);
  }

  const business = resolveBusiness(placeId, payload.business);
  const url = typeof payload.url === 'string' ? payload.url : '';

  try {
    await maybeAlert({ placeId, event, business, url });
  } catch (err) {
    console.error('[preview-ping] alert failed', err && err.message);
  }

  return emptyResponse(request, 204);
};

export const config = {
  path: '/api/preview-ping',
};

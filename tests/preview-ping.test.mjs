import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { afterEach, describe, it } from 'node:test';
import { memoryStore } from '../netlify/functions/_shared/billing-store.js';
import previewPing, {
  setPreviewPingEnvForTests,
  setPreviewPingFetchForTests,
  setPreviewPingNowForTests,
  setPreviewPingStoreForTests,
} from '../netlify/functions/preview-ping.js';

const PLACE_ID = 'ChIJ_test_place_id_example123';
const PREVIEW_ORIGIN = 'https://tmbulk-example.netlify.app';
const PREVIEW_URL = 'https://tmbulk-example.netlify.app/';
const WEBHOOK_URL = 'https://hooks.example.test/grok-visit';
const WEBHOOK_SECRET = 'whsec_test_preview_ping';
const WEBHOOK_ENV = {
  GROK_VISIT_WEBHOOK_URL: WEBHOOK_URL,
  GROK_VISIT_WEBHOOK_SECRET: WEBHOOK_SECRET,
  TWILIO_ACCOUNT_SID: 'AC_test_preview_ping',
  TWILIO_AUTH_TOKEN: 'test-token-preview-ping',
  TWILIO_FROM_NUMBER: '+447378961404',
};

function pingRequest({
  body,
  origin = PREVIEW_ORIGIN,
  ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',
  method = 'POST',
  contentType = 'text/plain',
} = {}) {
  const headers = { 'user-agent': ua };
  if (origin) headers.origin = origin;
  if (contentType) headers['content-type'] = contentType;
  return new Request('https://taylor-marriott.com/api/preview-ping', {
    method,
    headers,
    body: method === 'POST' ? body : undefined,
  });
}

function previewBody(overrides = {}) {
  return JSON.stringify({
    place_id: PLACE_ID,
    business: 'Example Plumbing',
    event: 'preview_open',
    url: PREVIEW_URL,
    ...overrides,
  });
}

function twilioCalls(calls) {
  return calls.filter((row) => String(row.url).includes('api.twilio.com'));
}

function webhookCalls(calls) {
  return calls.filter((row) => String(row.url) === WEBHOOK_URL);
}

function headerValue(headers, name) {
  if (!headers) return '';
  if (typeof headers.get === 'function') return headers.get(name) || '';
  const key = Object.keys(headers).find((item) => item.toLowerCase() === name.toLowerCase());
  return key ? String(headers[key]) : '';
}

function expectedSignature(secret, timestamp, body) {
  return crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

function installStubs({ html = '<a href="tel:07123456789">Call</a>', env = WEBHOOK_ENV } = {}) {
  const store = memoryStore();
  const calls = [];
  setPreviewPingStoreForTests(store);
  setPreviewPingEnvForTests(env);
  setPreviewPingNowForTests(null);
  setPreviewPingFetchForTests(async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    if (String(url) === WEBHOOK_URL) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true }),
      };
    }
    if (String(url).includes('api.twilio.com')) {
      return {
        ok: true,
        status: 201,
        json: async () => ({ sid: 'SMpreviewping' }),
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () => html,
    };
  });
  return { store, calls };
}

afterEach(() => {
  setPreviewPingStoreForTests(null);
  setPreviewPingFetchForTests(null);
  setPreviewPingEnvForTests(null);
  setPreviewPingNowForTests(null);
});

describe('preview-ping', () => {
  it('valid preview ping posts one signed webhook and never calls Twilio', async () => {
    const { calls } = installStubs();
    const res = await previewPing(pingRequest({ body: previewBody() }));
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('access-control-allow-origin'), PREVIEW_ORIGIN);
    assert.equal(twilioCalls(calls).length, 0);
    const sent = webhookCalls(calls);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].opts.method, 'POST');
    assert.equal(headerValue(sent[0].opts.headers, 'Content-Type'), 'application/json');
    const payload = JSON.parse(String(sent[0].opts.body));
    assert.equal(payload.place_id, PLACE_ID);
    assert.equal(payload.business, 'Example Plumbing');
    assert.equal(payload.event, 'preview_open');
    assert.equal(payload.url, PREVIEW_URL);
    assert.equal(payload.phone, '+447123456789');
    assert.equal(typeof payload.timestamp, 'string');
    assert.equal(Number.isNaN(Date.parse(payload.timestamp)), false);
    assert.equal(String(sent[0].opts.body).includes('\u2014'), false);
    const signature = headerValue(sent[0].opts.headers, 'X-TM-Signature');
    const match = /^t=(\d+),v1=([0-9a-f]+)$/.exec(signature);
    assert.ok(match);
    assert.equal(match[2], expectedSignature(WEBHOOK_SECRET, match[1], String(sent[0].opts.body)));
  });

  it('second ping within 30 min sends none', async () => {
    const { calls } = installStubs();
    const first = await previewPing(pingRequest({ body: previewBody() }));
    const second = await previewPing(pingRequest({ body: previewBody() }));
    assert.equal(first.status, 204);
    assert.equal(second.status, 204);
    assert.equal(webhookCalls(calls).length, 1);
    assert.equal(twilioCalls(calls).length, 0);
  });

  it('checkout_open is deduped separately', async () => {
    const { calls } = installStubs();
    const preview = await previewPing(pingRequest({ body: previewBody() }));
    const checkout = await previewPing(
      pingRequest({
        origin: 'https://taylor-marriott.com',
        body: previewBody({
          event: 'checkout_open',
          url: 'https://taylor-marriott.com/checkout',
        }),
      }),
    );
    const checkoutAgain = await previewPing(
      pingRequest({
        origin: 'https://taylor-marriott.com',
        body: previewBody({
          event: 'checkout_open',
          url: 'https://taylor-marriott.com/checkout',
        }),
      }),
    );
    assert.equal(preview.status, 204);
    assert.equal(checkout.status, 204);
    assert.equal(checkoutAgain.status, 204);
    const sent = webhookCalls(calls);
    assert.equal(sent.length, 2);
    assert.equal(JSON.parse(String(sent[1].opts.body)).event, 'checkout_open');
    assert.equal(twilioCalls(calls).length, 0);
  });

  it('hourly cap stops webhook posts after 20 alerts', async () => {
    const { calls } = installStubs();
    for (let i = 0; i < 21; i += 1) {
      const placeId = `ChIJ_hourly_cap_place_${String(i).padStart(2, '0')}`;
      const res = await previewPing(pingRequest({ body: previewBody({ place_id: placeId }) }));
      assert.equal(res.status, 204);
    }
    assert.equal(webhookCalls(calls).length, 20);
    assert.equal(twilioCalls(calls).length, 0);
  });

  it('invalid place_id or event returns 400 and sends no webhook', async () => {
    const { calls } = installStubs();
    const badPlace = await previewPing(pingRequest({ body: previewBody({ place_id: 'bad id' }) }));
    const badEvent = await previewPing(pingRequest({ body: previewBody({ event: 'page_view' }) }));
    assert.equal(badPlace.status, 400);
    assert.equal(badEvent.status, 400);
    assert.equal(badPlace.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(webhookCalls(calls).length, 0);
    assert.equal(twilioCalls(calls).length, 0);
  });

  it('bot user agent is ignored', async () => {
    const { calls } = installStubs();
    const res = await previewPing(
      pingRequest({
        body: previewBody(),
        ua: 'Mozilla/5.0 (compatible; Googlebot/2.1)',
      }),
    );
    assert.equal(res.status, 204);
    assert.equal(webhookCalls(calls).length, 0);
    assert.equal(twilioCalls(calls).length, 0);
  });

  it('disallowed origin gets no ACAO', async () => {
    installStubs();
    const res = await previewPing(
      pingRequest({
        body: previewBody(),
        origin: 'https://evil.example',
      }),
    );
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    const options = await previewPing(
      pingRequest({
        method: 'OPTIONS',
        origin: 'https://evil.example',
        body: undefined,
      }),
    );
    assert.equal(options.status, 204);
    assert.equal(options.headers.get('access-control-allow-origin'), null);
  });

  it('missing webhook config logs NO_WEBHOOK and does not call Twilio', async () => {
    const { calls } = installStubs({
      env: {
        TWILIO_ACCOUNT_SID: 'AC_test_preview_ping',
        TWILIO_AUTH_TOKEN: 'test-token-preview-ping',
        TWILIO_FROM_NUMBER: '+447378961404',
      },
    });
    const logs = [];
    const originalError = console.error;
    console.error = (...args) => {
      logs.push(args.map((item) => String(item)).join(' '));
    };
    try {
      const res = await previewPing(pingRequest({ body: previewBody() }));
      assert.equal(res.status, 204);
    } finally {
      console.error = originalError;
    }
    assert.equal(webhookCalls(calls).length, 0);
    assert.equal(twilioCalls(calls).length, 0);
    assert.equal(logs.some((line) => line.includes('NO_WEBHOOK')), true);
  });

  it('missing webhook secret logs NO_WEBHOOK and does not throw', async () => {
    const { calls } = installStubs({
      env: {
        GROK_VISIT_WEBHOOK_URL: WEBHOOK_URL,
        TWILIO_ACCOUNT_SID: 'AC_test_preview_ping',
        TWILIO_AUTH_TOKEN: 'test-token-preview-ping',
      },
    });
    const logs = [];
    const originalError = console.error;
    console.error = (...args) => {
      logs.push(args.map((item) => String(item)).join(' '));
    };
    try {
      const res = await previewPing(pingRequest({ body: previewBody() }));
      assert.equal(res.status, 204);
    } finally {
      console.error = originalError;
    }
    assert.equal(webhookCalls(calls).length, 0);
    assert.equal(twilioCalls(calls).length, 0);
    assert.equal(logs.some((line) => line.includes('NO_WEBHOOK')), true);
  });

  it('PREVIEW_PING_ALERTS=0 skips the webhook', async () => {
    const { calls } = installStubs({
      env: { ...WEBHOOK_ENV, PREVIEW_PING_ALERTS: '0' },
    });
    const res = await previewPing(pingRequest({ body: previewBody() }));
    assert.equal(res.status, 204);
    assert.equal(webhookCalls(calls).length, 0);
    assert.equal(twilioCalls(calls).length, 0);
  });
});

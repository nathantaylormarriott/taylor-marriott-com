import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { assertSmsBody } from '../shared/sms-gsm.js';
import { memoryStore } from '../netlify/functions/_shared/billing-store.js';
import previewPing, {
  NATHAN_ALERT_E164,
  buildPreviewAlertSms,
  setPreviewPingEnvForTests,
  setPreviewPingFetchForTests,
  setPreviewPingNowForTests,
  setPreviewPingStoreForTests,
} from '../netlify/functions/preview-ping.js';

const PLACE_ID = 'ChIJ_test_place_id_example123';
const PREVIEW_ORIGIN = 'https://tmbulk-example.netlify.app';
const PREVIEW_URL = 'https://tmbulk-example.netlify.app/';
const TWILIO_ENV = {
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

function smsBodyFromCall(call) {
  const params = new URLSearchParams(String(call.opts && call.opts.body));
  return params.get('Body') || '';
}

function installStubs({ html = '<a href="tel:07123456789">Call</a>' } = {}) {
  const store = memoryStore();
  const calls = [];
  setPreviewPingStoreForTests(store);
  setPreviewPingEnvForTests(TWILIO_ENV);
  setPreviewPingNowForTests(null);
  setPreviewPingFetchForTests(async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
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
  it('valid preview ping sends one SMS', async () => {
    const { calls } = installStubs();
    const res = await previewPing(pingRequest({ body: previewBody() }));
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('access-control-allow-origin'), PREVIEW_ORIGIN);
    const sent = twilioCalls(calls);
    assert.equal(sent.length, 1);
    const params = new URLSearchParams(String(sent[0].opts.body));
    assert.equal(params.get('To'), NATHAN_ALERT_E164);
    const body = smsBodyFromCall(sent[0]);
    assert.equal(assertSmsBody(body), body);
    assert.equal(body.includes('\u2014'), false);
    assert.match(body, /Example Plumbing just opened their preview site/);
    assert.match(body, /\+447123456789/);
  });

  it('second ping within 30 min sends none', async () => {
    const { calls } = installStubs();
    const first = await previewPing(pingRequest({ body: previewBody() }));
    const second = await previewPing(pingRequest({ body: previewBody() }));
    assert.equal(first.status, 204);
    assert.equal(second.status, 204);
    assert.equal(twilioCalls(calls).length, 1);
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
    const sent = twilioCalls(calls);
    assert.equal(sent.length, 2);
    assert.match(smsBodyFromCall(sent[1]), /just opened checkout/);
  });

  it('invalid place_id or event returns 400 and sends no SMS', async () => {
    const { calls } = installStubs();
    const badPlace = await previewPing(pingRequest({ body: previewBody({ place_id: 'bad id' }) }));
    const badEvent = await previewPing(pingRequest({ body: previewBody({ event: 'page_view' }) }));
    assert.equal(badPlace.status, 400);
    assert.equal(badEvent.status, 400);
    assert.equal(badPlace.headers.get('content-type'), 'application/json; charset=utf-8');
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

  it('SMS body passes assertSmsBody and contains no em dash', async () => {
    const withPhone = buildPreviewAlertSms({
      event: 'preview_open',
      business: 'Example Plumbing',
      phone: '+447123456789',
      previewHost: 'tmbulk-example.netlify.app',
    });
    const noPhone = buildPreviewAlertSms({
      event: 'checkout_open',
      business: 'Example Plumbing',
      phone: '',
      previewHost: 'tmbulk-example.netlify.app',
    });
    assert.equal(assertSmsBody(withPhone), withPhone);
    assert.equal(assertSmsBody(noPhone), noPhone);
    assert.equal(withPhone.includes('\u2014'), false);
    assert.equal(noPhone.includes('\u2014'), false);
  });

  it('missing Twilio config does not throw', async () => {
    installStubs();
    setPreviewPingEnvForTests({});
    const res = await previewPing(pingRequest({ body: previewBody() }));
    assert.equal(res.status, 204);
  });
});

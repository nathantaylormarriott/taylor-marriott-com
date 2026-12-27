import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  activateLiveClientSite,
  activatePaidCheckoutSite,
  liveClientEnvIsCurrent,
  TM_LIVE_CLIENT_KEY,
} from '../netlify/functions/_shared/live-client-site.js';
import { setOrdersStoreForTests, memoryStore } from '../netlify/functions/_shared/domainOrders.js';
import { memoryStore as billingMemoryStore, setBillingStoresForTests } from '../netlify/functions/_shared/billing-store.js';

const SITE_ID = 'site-live-1';
const ACCOUNT_ID = 'acct-live-1';

function mockApi({ existing = null } = {}) {
  const calls = [];
  const netlifyApi = async (path, opts = {}) => {
    calls.push({ path, method: opts.method || 'GET', body: opts.body || null, allow404: opts.allow404 === true });
    if (String(path).startsWith('/sites/') && !String(path).includes('/builds')) {
      return { id: SITE_ID, account_id: ACCOUNT_ID, account_slug: 'nathantaylormarriott' };
    }
    if (String(path).includes(`/env/${TM_LIVE_CLIENT_KEY}`)) {
      if ((opts.method || 'GET') === 'GET') return existing;
      return { key: TM_LIVE_CLIENT_KEY, values: opts.body && opts.body.values };
    }
    if (String(path).includes('/env?')) {
      return { key: TM_LIVE_CLIENT_KEY, values: opts.body && opts.body.values };
    }
    if (String(path).includes('/builds')) {
      return { id: 'build-1', deploy_id: 'deploy-1' };
    }
    return {};
  };
  return { calls, netlifyApi };
}

test('activateLiveClientSite creates TM_LIVE_CLIENT and triggers a production rebuild', async () => {
  const { calls, netlifyApi } = mockApi({ existing: null });
  const result = await activateLiveClientSite({
    netlifySiteId: SITE_ID,
    netlifyAccountSlug: 'nathantaylormarriott',
    deps: { netlifyApi },
  });
  assert.equal(result.mode, 'live');
  assert.equal(result.envAction, 'created');
  assert.equal(result.rebuilt, true);
  const create = calls.find((row) => row.method === 'POST' && row.path.includes('/env?'));
  assert.ok(create);
  assert.equal(create.body.key, TM_LIVE_CLIENT_KEY);
  assert.deepEqual(
    create.body.values.map((row) => [row.context, row.value]),
    [
      ['production', '1'],
      ['all', '1'],
    ],
  );
  assert.equal(create.body.values.some((row) => String(row.value).includes('\u2014')), false);
  assert.ok(calls.some((row) => row.method === 'POST' && row.path === `/sites/${SITE_ID}/builds`));
  assert.equal(calls.some((row) => row.path.includes('/env/') && row.method === 'PUT'), false);
});

test('activateLiveClientSite updates TM_LIVE_CLIENT idempotently without touching other keys', async () => {
  const { calls, netlifyApi } = mockApi({
    existing: {
      key: TM_LIVE_CLIENT_KEY,
      values: [{ context: 'production', value: '0' }],
    },
  });
  const result = await activateLiveClientSite({
    netlifySiteId: SITE_ID,
    deps: { netlifyApi },
  });
  assert.equal(result.envAction, 'updated');
  const put = calls.find((row) => row.method === 'PUT');
  assert.ok(put);
  assert.equal(put.path.includes(`/env/${TM_LIVE_CLIENT_KEY}`), true);
  assert.equal(put.path.includes('OTHER_KEY'), false);
  assert.equal(liveClientEnvIsCurrent({ values: put.body.values }), true);
  assert.ok(calls.some((row) => row.method === 'POST' && row.path.endsWith('/builds')));
});

test('activateLiveClientSite skips the env write when production and all are already 1', async () => {
  const { calls, netlifyApi } = mockApi({
    existing: {
      key: TM_LIVE_CLIENT_KEY,
      values: [
        { context: 'production', value: '1' },
        { context: 'all', value: '1' },
      ],
    },
  });
  const result = await activateLiveClientSite({
    netlifySiteId: SITE_ID,
    deps: { netlifyApi },
  });
  assert.equal(result.envAction, 'unchanged');
  assert.equal(result.envUpdated, false);
  assert.equal(calls.some((row) => row.method === 'POST' && row.path.includes('/env')), false);
  assert.equal(calls.some((row) => row.method === 'PUT'), false);
  assert.ok(calls.some((row) => row.method === 'POST' && row.path.endsWith('/builds')));
});

test('activateLiveClientSite dry-run does not write env vars or rebuild', async () => {
  const { calls, netlifyApi } = mockApi();
  const result = await activateLiveClientSite({
    netlifySiteId: SITE_ID,
    dryRun: true,
    deps: { netlifyApi },
  });
  assert.equal(result.mode, 'dry_run');
  assert.equal(result.rebuilt, false);
  assert.equal(calls.some((row) => row.method === 'POST' || row.method === 'PUT'), false);
});

test('paid checkout without a domain still activates the client site', async () => {
  const activated = [];
  const result = await activatePaidCheckoutSite(
    { placeId: 'cid-1', sessionId: 'cs_live_siteonly', netlifySiteId: SITE_ID },
    {
      live: true,
      deps: {
        resolveSiteForOrder: async (order) => ({ siteId: order.netlifySiteId, siteName: 'tmbulk-acme' }),
        activateLiveClientSite: async (opts) => {
          activated.push(opts);
          return { mode: 'live', envAction: 'created', rebuilt: true };
        },
      },
    },
  );
  assert.equal(result.ok, true);
  assert.equal(activated.length, 1);
  assert.equal(activated[0].netlifySiteId, SITE_ID);
  assert.equal(activated[0].dryRun, false);
});

test('missing site id is logged and does not throw', async () => {
  const result = await activatePaidCheckoutSite(
    { placeId: 'cid-missing', sessionId: 'cs_live_missing' },
    {
      live: true,
      deps: {
        resolveSiteForOrder: async () => {
          const err = new Error('No Netlify site found for place_id cid-missing');
          err.code = 'NO_SITE';
          throw err;
        },
      },
    },
  );
  assert.equal(result.ok, false);
  assert.equal(result.skipped, 'NO_SITE');
});

function websiteOnlyEvent({ livemode = true, paid = 'paid' } = {}) {
  return {
    id: 'evt_site_only',
    type: 'checkout.session.completed',
    livemode,
    data: {
      object: {
        object: 'checkout.session',
        id: livemode ? 'cs_live_siteonly' : 'cs_test_siteonly',
        livemode,
        payment_status: paid,
        client_reference_id: 'cid-1',
        metadata: {
          product_type: 'site_checkout',
          place_id: 'cid-1',
          domain: '',
          netlify_site_id: SITE_ID,
        },
      },
    },
  };
}

test('webhook paid website-only checkout activates live client and does not queue domain fulfil', async () => {
  const store = memoryStore();
  setOrdersStoreForTests(store);
  setBillingStoresForTests({ accounts: billingMemoryStore(), dunning: billingMemoryStore(), events: billingMemoryStore() });
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_unit_test_only';
  process.env.URL = 'https://example.test';
  process.env.DOMAIN_CONNECT_LIVE = '1';
  process.env.NETLIFY_AUTH_TOKEN = 'nfp_test_token';
  const { default: webhook } = await import('../netlify/functions/stripe-webhook.js');
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    calls.push({ href, method: init.method || 'GET', body: init.body || null });
    if (href.includes('/api/domain-fulfil')) {
      return new Response('', { status: 202 });
    }
    if (href.includes(`/sites/${SITE_ID}/builds`)) {
      return new Response(JSON.stringify({ id: 'build-siteonly' }), { status: 200 });
    }
    if (href.includes(`/sites/${SITE_ID}`)) {
      return new Response(
        JSON.stringify({
          id: SITE_ID,
          name: 'tmbulk-acme',
          account_id: ACCOUNT_ID,
          account_slug: 'nathantaylormarriott',
          ssl_url: 'https://tmbulk-acme.netlify.app',
          url: 'https://tmbulk-acme.netlify.app',
        }),
        { status: 200 },
      );
    }
    if (href.includes('/env/')) {
      return new Response('', { status: 404 });
    }
    if (href.includes('/env?')) {
      return new Response(JSON.stringify({ key: TM_LIVE_CLIENT_KEY }), { status: 201 });
    }
    if (href.includes('tmbulk-acme.netlify.app')) {
      return new Response('<a href="https://taylor-marriott.com/checkout?place_id=cid-1">Buy</a>', { status: 200 });
    }
    return new Response('{}', { status: 200 });
  };
  try {
    const body = JSON.stringify(websiteOnlyEvent());
    const t = Math.floor(Date.now() / 1000);
    const sig = crypto.createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET).update(`${t}.${body}`).digest('hex');
    const ok = await webhook(
      new Request('https://example.test/api/stripe-webhook', {
        method: 'POST',
        body,
        headers: { 'stripe-signature': `t=${t},v1=${sig}` },
      }),
    );
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).ignored, true);
    assert.equal(calls.some((row) => row.href.includes('/api/domain-fulfil')), false);
    assert.ok(calls.some((row) => row.href.includes('/env?')));
    assert.ok(calls.some((row) => row.href.includes(`/sites/${SITE_ID}/builds`)));
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.DOMAIN_CONNECT_LIVE;
  }
});

test('webhook paid domain checkout still queues fulfil and does not activate in the webhook', async () => {
  const store = memoryStore();
  setOrdersStoreForTests(store);
  setBillingStoresForTests({ accounts: billingMemoryStore(), dunning: billingMemoryStore(), events: billingMemoryStore() });
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_unit_test_only';
  process.env.URL = 'https://example.test';
  process.env.DOMAIN_CONNECT_LIVE = '1';
  const { default: webhook } = await import('../netlify/functions/stripe-webhook.js');
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ href: String(url), body: init.body || null });
    return new Response('', { status: 202 });
  };
  try {
    const event = {
      id: 'evt_domain',
      type: 'checkout.session.completed',
      livemode: true,
      data: {
        object: {
          object: 'checkout.session',
          id: 'cs_live_domain',
          livemode: true,
          payment_status: 'paid',
          metadata: {
            product_type: 'site_checkout',
            place_id: 'cid-1',
            domain: 'acmebuilders.co.uk',
            domain_amount_pence: '448',
            netlify_site_id: SITE_ID,
          },
        },
      },
    };
    const body = JSON.stringify(event);
    const t = Math.floor(Date.now() / 1000);
    const sig = crypto.createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET).update(`${t}.${body}`).digest('hex');
    const ok = await webhook(
      new Request('https://example.test/api/stripe-webhook', {
        method: 'POST',
        body,
        headers: { 'stripe-signature': `t=${t},v1=${sig}` },
      }),
    );
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).queued, 'cs_live_domain');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].href, 'https://example.test/api/domain-fulfil');
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.DOMAIN_CONNECT_LIVE;
  }
});

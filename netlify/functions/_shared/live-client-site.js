/**
 * Flip a paid client's Netlify site out of preview mode.
 * Sets TM_LIVE_CLIENT=1 for production and all contexts, then starts a
 * production rebuild. Other env vars are left untouched.
 */
import {
  NETLIFY_TEAM_SLUG,
  netlifyApi,
  resolveSiteForOrder,
} from './netlify-sites.js';

export const TM_LIVE_CLIENT_KEY = 'TM_LIVE_CLIENT';
export const TM_LIVE_CLIENT_VALUE = '1';

const LIVE_SCOPES = ['builds', 'functions', 'runtime', 'post-processing'];

export function liveClientEnvBody() {
  return {
    key: TM_LIVE_CLIENT_KEY,
    scopes: LIVE_SCOPES,
    values: [
      { value: TM_LIVE_CLIENT_VALUE, context: 'production' },
      { value: TM_LIVE_CLIENT_VALUE, context: 'all' },
    ],
    is_secret: false,
  };
}

export function liveClientEnvPath(accountId, siteId) {
  return `/accounts/${encodeURIComponent(accountId)}/env/${encodeURIComponent(TM_LIVE_CLIENT_KEY)}?site_id=${encodeURIComponent(siteId)}`;
}

export function liveClientEnvCreatePath(accountId, siteId) {
  return `/accounts/${encodeURIComponent(accountId)}/env?site_id=${encodeURIComponent(siteId)}`;
}

export function liveClientBuildPath(siteId) {
  return `/sites/${encodeURIComponent(siteId)}/builds`;
}

function envValueFor(existing, context) {
  const values = Array.isArray(existing && existing.values) ? existing.values : [];
  const hit = values.find((row) => row && row.context === context);
  return hit ? String(hit.value) : '';
}

export function liveClientEnvIsCurrent(existing) {
  return (
    envValueFor(existing, 'production') === TM_LIVE_CLIENT_VALUE &&
    envValueFor(existing, 'all') === TM_LIVE_CLIENT_VALUE
  );
}

function plannedRequests({ accountId, siteId }) {
  const body = liveClientEnvBody();
  return {
    getEnv: { method: 'GET', path: liveClientEnvPath(accountId, siteId) },
    createEnv: { method: 'POST', path: liveClientEnvCreatePath(accountId, siteId), body },
    updateEnv: { method: 'PUT', path: liveClientEnvPath(accountId, siteId), body },
    build: { method: 'POST', path: liveClientBuildPath(siteId) },
  };
}

/**
 * @param {{ netlifySiteId?: string, netlifyAuthToken?: string, netlifyAccountSlug?: string,
 *           dryRun?: boolean, deps?: { netlifyApi?: Function } }} opts
 */
export async function activateLiveClientSite({
  netlifySiteId,
  netlifyAuthToken,
  netlifyAccountSlug,
  dryRun = false,
  deps = {},
} = {}) {
  const siteId = String(netlifySiteId || '').trim();
  if (!siteId) {
    const err = new Error('Netlify site id missing. Live client activate skipped.');
    err.code = 'NO_SITE';
    throw err;
  }

  const api = deps.netlifyApi || ((path, opts) => netlifyApi(path, { ...opts, token: netlifyAuthToken }));
  const site = await api(`/sites/${encodeURIComponent(siteId)}`, { method: 'GET' });
  const accountId =
    (site && (site.account_id || site.account_slug)) ||
    String(netlifyAccountSlug || '').trim() ||
    NETLIFY_TEAM_SLUG;
  const plan = plannedRequests({ accountId, siteId });

  if (dryRun) {
    return { mode: 'dry_run', siteId, accountId, plan, envUpdated: false, rebuilt: false };
  }

  const existing = await api(plan.getEnv.path, { method: 'GET', allow404: true });
  let envAction = 'unchanged';
  if (!existing) {
    await api(plan.createEnv.path, { method: 'POST', body: plan.createEnv.body });
    envAction = 'created';
  } else if (!liveClientEnvIsCurrent(existing)) {
    await api(plan.updateEnv.path, { method: 'PUT', body: plan.updateEnv.body });
    envAction = 'updated';
  }

  const build = await api(plan.build.path, { method: 'POST' });
  return {
    mode: 'live',
    siteId,
    accountId,
    envAction,
    envUpdated: envAction !== 'unchanged',
    rebuilt: true,
    buildId: (build && (build.id || build.deploy_id)) || null,
  };
}

/**
 * Resolve the buyer's Netlify site, then activate it. Missing site ids are
 * logged and returned instead of thrown so checkout webhooks can stay 200.
 */
export async function activatePaidCheckoutSite(order, opts = {}) {
  const live = opts.live === true;
  if (!live) {
    console.info(
      '[live-client] dry_run',
      order && order.placeId,
      order && order.sessionId,
      order && order.netlifySiteId,
    );
    return { ok: true, dryRun: true, siteId: (order && order.netlifySiteId) || null };
  }
  try {
    const resolve = (opts.deps && opts.deps.resolveSiteForOrder) || resolveSiteForOrder;
    const site = await resolve(order, (opts.deps && opts.deps.resolveDeps) || {});
    const siteId = site && site.siteId;
    if (!siteId) {
      console.error('[live-client] NO_SITE', order && order.placeId, order && order.sessionId);
      return { ok: false, skipped: 'NO_SITE' };
    }
    const activate = (opts.deps && opts.deps.activateLiveClientSite) || activateLiveClientSite;
    const result = await activate({
      netlifySiteId: siteId,
      netlifyAuthToken: opts.netlifyAuthToken,
      netlifyAccountSlug: opts.netlifyAccountSlug,
      dryRun: !live,
      deps: opts.deps || {},
    });
    console.info('[live-client]', live ? 'activated' : 'dry_run', siteId, result.envAction || result.mode);
    return { ok: true, siteId, result };
  } catch (err) {
    const code = err && err.code;
    if (code === 'NO_SITE' || code === 'NO_PLACE_ID' || code === 'NO_NETLIFY_TOKEN') {
      console.error('[live-client]', code, err.message, order && order.placeId, order && order.sessionId);
      return { ok: false, skipped: code };
    }
    console.error('[live-client] activate failed', err && err.message, order && order.placeId);
    return { ok: false, error: err && err.message };
  }
}

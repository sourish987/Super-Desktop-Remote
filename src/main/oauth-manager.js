'use strict';

/**
 * Super-Desktop-Remote v1.5.0 — Standards-Compliant MCP OAuth 2.1 Server
 * Implements:
 *  - RFC 9728 OAuth 2.0 Protected Resource Metadata
 *  - RFC 8414 OAuth 2.0 Authorization Server Metadata
 *  - RFC 7591 Dynamic Client Registration (DCR)
 *  - OAuth 2.1 Authorization Code Flow with Mandatory PKCE (S256)
 *  - RFC 8707 Resource Indicators (audience / resource binding)
 *  - Refresh Token Rotation & RFC 7009 Token Revocation
 *  - Local PC Owner Approval Code verification (prevents remote unauthorized grants)
 *  - SHA-256 hashed token storage at rest (zero plaintext access/refresh tokens on disk)
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ACCESS_TOKEN_TTL_SEC = 3600;       // 1 hour
const REFRESH_TOKEN_TTL_SEC = 30 * 86400; // 30 days
const AUTH_CODE_TTL_SEC = 120;           // 2 minutes
const CSRF_TTL_SEC = 600;                // 10 minutes
const MAX_DCR_CLIENTS = 100;
const MAX_REDIRECT_URIS = 10;
const DCR_RATE_LIMIT_MAX = 20;
const DCR_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const SUPPORTED_SCOPES = ['mcp:tools', 'mcp:read', 'mcp:write'];
const DEFAULT_SAFE_SCOPE = ['mcp:read'];

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex');
}

function sha256Base64Url(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('base64url');
}

function timingSafeEqualStr(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeResourceUri(uri) {
  if (!uri) return '';
  try {
    const u = new URL(String(uri).trim());
    u.hash = '';
    const scheme = u.protocol.toLowerCase();
    const host = u.host.toLowerCase();
    // Preserve case sensitivity of URL path per RFC 3986 / RFC 8707
    const cleanPath = u.pathname.replace(/\/+$/, '') || '';
    return `${scheme}//${host}${cleanPath}`;
  } catch {
    return String(uri).trim().replace(/\/+$/, '');
  }
}

function isAllowedRedirectUri(uri) {
  if (typeof uri !== 'string') return false;
  const raw = uri.trim();
  if (!raw || raw.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(raw)) return false;
  try {
    const u = new URL(raw);
    // Reject fragments, embedded credentials, and wildcards
    if (u.hash || u.username || u.password || u.hostname.includes('*')) return false;
    if (u.protocol === 'https:') {
      return Boolean(u.hostname && u.hostname.includes('.'));
    }
    if (u.protocol === 'http:') {
      return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]';
    }
    return false;
  } catch {
    return false;
  }
}

function isLoopbackRemote(remoteAddress) {
  const ip = String(remoteAddress || '');
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

class OAuthManager {
  constructor(userDataPath, configStore) {
    this.userDataPath = userDataPath;
    this.configStore = configStore;
    this.storePath = path.join(userDataPath, 'oauth-store.json');
    this.authCodes = new Map(); // ephemeral single-use codes
    this.csrfTokens = new Map(); // ephemeral immutable consent snapshots
    this.dcrTimestamps = []; // sliding window rate limit
    this.revokedFamilies = new Set(); // refresh token family reuse detection
    this.state = this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.storePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
        return {
          clients: parsed.clients && typeof parsed.clients === 'object' ? parsed.clients : {},
          accessTokens: parsed.accessTokens && typeof parsed.accessTokens === 'object' ? parsed.accessTokens : {},
          refreshTokens: parsed.refreshTokens && typeof parsed.refreshTokens === 'object' ? parsed.refreshTokens : {},
          revokedFamilies: Array.isArray(parsed.revokedFamilies) ? parsed.revokedFamilies : [],
        };
      }
    } catch {
      // Preserve corrupt file for forensics rather than silently overwriting
      try {
        if (fs.existsSync(this.storePath)) {
          fs.copyFileSync(this.storePath, `${this.storePath}.corrupt.${Date.now()}`);
        }
      } catch {}
    }
    return { clients: {}, accessTokens: {}, refreshTokens: {}, revokedFamilies: [] };
  }

  save() {
    this.state.revokedFamilies = Array.from(this.revokedFamilies).slice(-500);
    atomicWriteJson(this.storePath, this.state);
  }

  pruneExpired() {
    const now = Date.now();
    let changed = false;
    for (const [k, v] of this.authCodes.entries()) {
      if (v.expiresAt <= now) this.authCodes.delete(k);
    }
    for (const [k, v] of this.csrfTokens.entries()) {
      if (v.expiresAt <= now) this.csrfTokens.delete(k);
    }
    for (const [hash, rec] of Object.entries(this.state.accessTokens)) {
      if (rec.expiresAt <= now || rec.revoked) {
        delete this.state.accessTokens[hash];
        changed = true;
      }
    }
    for (const [hash, rec] of Object.entries(this.state.refreshTokens)) {
      if (rec.expiresAt <= now || (rec.revoked && !rec.rotated)) {
        delete this.state.refreshTokens[hash];
        changed = true;
      }
    }
    if (changed) this.save();
  }

  getOriginFromRequest(req, fallbackPort = 8787, configuredPublicOrigin = null) {
    if (configuredPublicOrigin) {
      try {
        const u = new URL(String(configuredPublicOrigin));
        return `${u.protocol}//${u.host}`;
      } catch {}
    }
    const isProxyTrusted = isLoopbackRemote(req.socket && req.socket.remoteAddress);
    const rawProto = isProxyTrusted
      ? String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase()
      : '';
    const proto = rawProto === 'https' || rawProto === 'http'
      ? rawProto
      : (req.socket && req.socket.encrypted ? 'https' : 'http');

    const rawHost = isProxyTrusted
      ? String(req.headers['x-forwarded-host'] || req.headers['host'] || '').split(',')[0].trim()
      : String(req.headers['host'] || '').split(',')[0].trim();

    let host = `127.0.0.1:${fallbackPort}`;
    if (rawHost && /^[a-zA-Z0-9._:\-\[\]]+$/.test(rawHost) && rawHost.length <= 255) {
      host = rawHost;
    }
    return `${proto}://${host}`;
  }

  getProtectedResourceMetadata(origin) {
    const base = String(origin || '').replace(/\/+$/, '');
    return {
      resource: `${base}/mcp`,
      authorization_servers: [base],
      bearer_methods_supported: ['header'],
      scopes_supported: [...SUPPORTED_SCOPES],
      resource_documentation: 'https://github.com/sourish987/Super-Desktop-Remote',
    };
  }

  getAuthorizationServerMetadata(origin) {
    const base = String(origin || '').replace(/\/+$/, '');
    return {
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/register`,
      revocation_endpoint: `${base}/oauth/revoke`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      scopes_supported: [...SUPPORTED_SCOPES],
    };
  }

  registerClient(body = {}) {
    const nowMs = Date.now();
    this.dcrTimestamps = this.dcrTimestamps.filter((ts) => nowMs - ts < DCR_RATE_LIMIT_WINDOW_MS);
    if (this.dcrTimestamps.length >= DCR_RATE_LIMIT_MAX) {
      return {
        status: 429,
        body: {
          error: 'too_many_requests',
          error_description: `Dynamic client registration rate limit exceeded (${DCR_RATE_LIMIT_MAX} per minute).`,
        },
      };
    }

    if (Object.keys(this.state.clients).length >= MAX_DCR_CLIENTS) {
      return {
        status: 429,
        body: {
          error: 'client_limit_exceeded',
          error_description: `Maximum registered OAuth clients reached (${MAX_DCR_CLIENTS}). Revoke unused clients in the Dashboard.`,
        },
      };
    }

    const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
    if (redirectUris.length === 0 || redirectUris.length > MAX_REDIRECT_URIS) {
      return {
        status: 400,
        body: {
          error: 'invalid_redirect_uri',
          error_description: `redirect_uris must contain between 1 and ${MAX_REDIRECT_URIS} URIs.`,
        },
      };
    }
    if (!redirectUris.every(isAllowedRedirectUri)) {
      return {
        status: 400,
        body: {
          error: 'invalid_redirect_uri',
          error_description: 'redirect_uris must contain only valid HTTPS (no fragment/credentials/wildcard) or loopback HTTP URIs.',
        },
      };
    }
    this.dcrTimestamps.push(nowMs);

    const clientName = String(body.client_name || 'MCP Client').trim().slice(0, 100);
    const authMethod = ['none', 'client_secret_post', 'client_secret_basic'].includes(body.token_endpoint_auth_method)
      ? body.token_endpoint_auth_method
      : 'none';

    const clientId = 'sdr_cid_' + crypto.randomBytes(16).toString('base64url');
    const clientSecret = authMethod === 'none' ? null : 'sdr_csec_' + crypto.randomBytes(24).toString('base64url');
    const createdAt = Math.floor(Date.now() / 1000);

    this.state.clients[clientId] = {
      clientId,
      clientSecretHash: clientSecret ? sha256Hex(clientSecret) : null,
      clientName,
      redirectUris,
      tokenEndpointAuthMethod: authMethod,
      grantTypes: ['authorization_code', 'refresh_token'],
      responseTypes: ['code'],
      createdAt,
    };
    this.save();

    const resp = {
      client_id: clientId,
      client_id_issued_at: createdAt,
      client_name: clientName,
      redirect_uris: redirectUris,
      token_endpoint_auth_method: authMethod,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    };
    if (clientSecret) {
      resp.client_secret = clientSecret;
      resp.client_secret_expires_at = 0;
    }
    return { status: 201, body: resp };
  }

  validateAuthorizeParams(params) {
    const clientId = String(params.client_id || '').trim();
    const redirectUri = String(params.redirect_uri || '').trim();
    const responseType = String(params.response_type || '').trim();
    const codeChallenge = String(params.code_challenge || '').trim();
    const codeChallengeMethod = String(params.code_challenge_method || '').trim();
    const state = String(params.state || '');
    const resource = String(params.resource || '').trim();
    const client = this.state.clients[clientId];
    if (!client) return { ok: false, error: 'invalid_client', desc: 'Unknown client_id. Register via /oauth/register first.' };
    if (!client.redirectUris.includes(redirectUri)) {
      return { ok: false, error: 'invalid_request', desc: 'redirect_uri is not registered for this client.' };
    }
    if (responseType !== 'code') {
      return { ok: false, error: 'unsupported_response_type', desc: 'Only response_type=code is supported.' };
    }
    if (!codeChallenge || codeChallengeMethod !== 'S256') {
      return { ok: false, error: 'invalid_request', desc: 'PKCE with code_challenge_method=S256 is required.' };
    }
    const rawScopeParam = params.scope === undefined || params.scope === null ? '' : String(params.scope).trim();
    let finalScopes;
    if (!rawScopeParam) {
      finalScopes = [...DEFAULT_SAFE_SCOPE];
    } else {
      const requestedTokens = rawScopeParam.split(/\s+/).filter(Boolean);
      const unsupported = requestedTokens.filter((s) => !SUPPORTED_SCOPES.includes(s));
      if (unsupported.length > 0) {
        return {
          ok: false,
          error: 'invalid_scope',
          desc: `Unsupported scope(s): ${unsupported.join(', ')}. Supported: ${SUPPORTED_SCOPES.join(', ')}.`,
        };
      }
      finalScopes = Array.from(new Set(requestedTokens));
    }

    return {
      ok: true,
      client,
      clientId,
      redirectUri,
      codeChallenge,
      state,
      resource,
      scope: finalScopes.join(' '),
    };
  }

  renderConsentPage(params, origin, errorMessage = '') {
    const check = this.validateAuthorizeParams(params);
    if (!check.ok) {
      return {
        status: 400,
        html: `<!doctype html><html><body style="font-family:Segoe UI,sans-serif;background:#0b1220;color:#e5e7eb;padding:40px;"><h2>OAuth Authorization Error</h2><p><b>${escapeHtml(check.error)}</b>: ${escapeHtml(check.desc)}</p></body></html>`,
      };
    }

    const csrf = crypto.randomBytes(24).toString('base64url');
    // P1-03: Store immutable authorization request snapshot bound to CSRF token
    const snapshot = Object.freeze({
      clientId: check.clientId,
      redirectUri: check.redirectUri,
      codeChallenge: check.codeChallenge,
      state: check.state,
      resource: check.resource,
      scope: check.scope,
    });
    this.csrfTokens.set(csrf, {
      expiresAt: Date.now() + CSRF_TTL_SEC * 1000,
      snapshot,
    });

    const resourceDisplay = check.resource || `${origin}/mcp`;
    const errHtml = errorMessage
      ? `<div style="background:#3f1219;border:1px solid #ef4444;color:#fecaca;padding:10px 12px;border-radius:8px;margin-bottom:14px;">${escapeHtml(errorMessage)}</div>`
      : '';

    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Authorize MCP Access — Super-Desktop-Remote</title>
<style>
  body { margin:0; font-family:'Segoe UI',system-ui,sans-serif; background:#090d16; color:#e5e7eb; display:flex; align-items:center; justify-content:center; min-height:100vh; padding:20px; }
  .card { width:100%; max-width:460px; background:#111827; border:1px solid #1f2937; border-radius:14px; padding:26px; box-shadow:0 20px 50px rgba(0,0,0,0.5); }
  h2 { margin:0 0 6px; font-size:20px; color:#f9fafb; }
  .sub { margin:0 0 18px; color:#9ca3af; font-size:13px; }
  .meta { background:#0b1220; border:1px solid #1f2937; border-radius:10px; padding:12px 14px; margin-bottom:16px; font-size:13px; line-height:1.6; }
  .meta code { color:#38bdf8; }
  label { display:block; font-size:12px; color:#9ca3af; margin-bottom:6px; font-weight:600; }
  input[type=password] { width:100%; box-sizing:border-box; background:#0b1220; border:1px solid #374151; color:#f9fafb; border-radius:8px; padding:10px 12px; font-size:14px; margin-bottom:16px; }
  .actions { display:flex; gap:10px; }
  button { flex:1; border:0; border-radius:8px; padding:10px 14px; font-weight:600; cursor:pointer; font-size:14px; }
  .allow { background:#0891b2; color:#fff; }
  .deny { background:#1f2937; color:#d1d5db; }
</style>
</head>
<body>
  <div class="card">
    <h2>Authorize Super-Desktop-Remote</h2>
    <p class="sub">An external AI client is requesting OAuth 2.1 access to your Windows MCP server.</p>
    ${errHtml}
    <div class="meta">
      <div><b>Client:</b> ${escapeHtml(check.client.clientName)}</div>
      <div><b>Resource:</b> <code>${escapeHtml(resourceDisplay)}</code></div>
      <div><b>Scopes:</b> <code>${escapeHtml(check.scope)}</code></div>
    </div>
    <form method="POST" action="/oauth/authorize">
      <input type="hidden" name="csrf" value="${escapeHtml(csrf)}" />
      <input type="hidden" name="client_id" value="${escapeHtml(check.clientId)}" />
      <input type="hidden" name="redirect_uri" value="${escapeHtml(check.redirectUri)}" />
      <input type="hidden" name="response_type" value="code" />
      <input type="hidden" name="code_challenge" value="${escapeHtml(check.codeChallenge)}" />
      <input type="hidden" name="code_challenge_method" value="S256" />
      <input type="hidden" name="state" value="${escapeHtml(check.state)}" />
      <input type="hidden" name="resource" value="${escapeHtml(check.resource)}" />
      <input type="hidden" name="scope" value="${escapeHtml(check.scope)}" />
      <label for="owner_code">Local Owner Approval Code (from Super-Desktop-Remote Dashboard)</label>
      <input id="owner_code" name="owner_code" type="password" autocomplete="off" placeholder="Enter your OAuth Owner Approval Code" required />
      <div class="actions">
        <button type="submit" name="decision" value="deny" class="deny" formnovalidate>Deny</button>
        <button type="submit" name="decision" value="allow" class="allow">Approve Access</button>
      </div>
    </form>
  </div>
</body>
</html>`;
    return { status: 200, html };
  }

  handleAuthorizeDecision(form, origin) {
    this.pruneExpired();
    const csrfKey = String(form.csrf || '');
    const csrfRec = this.csrfTokens.get(csrfKey);
    if (!csrfRec || !csrfRec.snapshot) {
      return { status: 400, error: 'invalid_request', desc: 'Authorization session expired or invalid. Please restart authorization.' };
    }
    this.csrfTokens.delete(csrfKey);
    const snap = csrfRec.snapshot;

    // P1-03: Reject any attempt to tamper with bound authorization parameters in POST body
    const tampered =
      (form.client_id !== undefined && String(form.client_id).trim() !== snap.clientId) ||
      (form.redirect_uri !== undefined && String(form.redirect_uri).trim() !== snap.redirectUri) ||
      (form.code_challenge !== undefined && String(form.code_challenge).trim() !== snap.codeChallenge) ||
      (form.scope !== undefined && String(form.scope).trim() !== snap.scope) ||
      (form.resource !== undefined && String(form.resource).trim() !== snap.resource) ||
      (form.state !== undefined && String(form.state) !== snap.state);
    if (tampered) {
      return { status: 400, error: 'invalid_request', desc: 'Authorization parameters do not match the original consent session.' };
    }

    const client = this.state.clients[snap.clientId];
    if (!client || !client.redirectUris.includes(snap.redirectUri)) {
      return { status: 400, error: 'invalid_client', desc: 'Registered client or redirect_uri is no longer valid.' };
    }

    const redirect = new URL(snap.redirectUri);
    if (String(form.decision || '') !== 'allow') {
      redirect.searchParams.set('error', 'access_denied');
      redirect.searchParams.set('error_description', 'The resource owner denied the authorization request.');
      if (snap.state) redirect.searchParams.set('state', snap.state);
      return { status: 302, location: redirect.toString() };
    }

    const cfg = this.configStore.get();
    const expectedCode = String(cfg.oauthOwnerCode || '');
    const submittedCode = String(form.owner_code || '').trim();
    if (!expectedCode || !timingSafeEqualStr(submittedCode, expectedCode)) {
      return this.renderConsentPage(
        {
          client_id: snap.clientId,
          redirect_uri: snap.redirectUri,
          response_type: 'code',
          code_challenge: snap.codeChallenge,
          code_challenge_method: 'S256',
          state: snap.state,
          resource: snap.resource,
          scope: snap.scope,
        },
        origin,
        'Invalid Owner Approval Code. Check the OAuth panel in your local Dashboard.'
      );
    }

    const code = 'sdro_code_' + crypto.randomBytes(24).toString('base64url');
    this.authCodes.set(code, {
      clientId: snap.clientId,
      redirectUri: snap.redirectUri,
      codeChallenge: snap.codeChallenge,
      resource: normalizeResourceUri(snap.resource || `${origin}/mcp`),
      scope: snap.scope,
      expiresAt: Date.now() + AUTH_CODE_TTL_SEC * 1000,
    });

    redirect.searchParams.set('code', code);
    if (snap.state) redirect.searchParams.set('state', snap.state);
    return { status: 302, location: redirect.toString() };
  }

  authenticateClient(body, authHeader) {
    let clientId = String(body.client_id || '').trim();
    let clientSecret = String(body.client_secret || '').trim();

    if (authHeader && authHeader.startsWith('Basic ')) {
      try {
        const decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString('utf8');
        const idx = decoded.indexOf(':');
        if (idx > 0) {
          clientId = decodeURIComponent(decoded.slice(0, idx));
          clientSecret = decodeURIComponent(decoded.slice(idx + 1));
        }
      } catch {}
    }

    const client = this.state.clients[clientId];
    if (!client) return { ok: false, error: 'invalid_client', desc: 'Unknown client_id.' };
    if (client.clientSecretHash) {
      if (!clientSecret || !timingSafeEqualStr(sha256Hex(clientSecret), client.clientSecretHash)) {
        return { ok: false, error: 'invalid_client', desc: 'Invalid client_secret.' };
      }
    }
    return { ok: true, client };
  }

  issueTokens({ clientId, scope, resource, familyId = null }) {
    const now = Date.now();
    const fid = familyId || 'fam_' + crypto.randomBytes(12).toString('base64url');
    const accessToken = 'sdro_at_' + crypto.randomBytes(32).toString('base64url');
    const refreshToken = 'sdro_rt_' + crypto.randomBytes(32).toString('base64url');

    this.state.accessTokens[sha256Hex(accessToken)] = {
      clientId,
      scope,
      resource,
      familyId: fid,
      issuedAt: now,
      expiresAt: now + ACCESS_TOKEN_TTL_SEC * 1000,
      revoked: false,
    };
    this.state.refreshTokens[sha256Hex(refreshToken)] = {
      clientId,
      scope,
      resource,
      familyId: fid,
      issuedAt: now,
      expiresAt: now + REFRESH_TOKEN_TTL_SEC * 1000,
      revoked: false,
      rotated: false,
    };
    this.save();

    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_TTL_SEC,
      refresh_token: refreshToken,
      scope,
    };
  }

  revokeTokenFamily(familyId) {
    if (!familyId) return 0;
    this.revokedFamilies.add(familyId);
    let count = 0;
    for (const [h, rec] of Object.entries(this.state.accessTokens)) {
      if (rec.familyId === familyId) { delete this.state.accessTokens[h]; count++; }
    }
    for (const [h, rec] of Object.entries(this.state.refreshTokens)) {
      if (rec.familyId === familyId) { delete this.state.refreshTokens[h]; count++; }
    }
    this.save();
    return count;
  }

  handleTokenRequest(body, authHeader, origin) {
    this.pruneExpired();
    const grantType = String(body.grant_type || '').trim();
    const authRes = this.authenticateClient(body, authHeader);
    if (!authRes.ok) {
      return { status: 401, body: { error: authRes.error, error_description: authRes.desc } };
    }
    const client = authRes.client;

    if (grantType === 'authorization_code') {
      const code = String(body.code || '').trim();
      const redirectUri = String(body.redirect_uri || '').trim();
      const codeVerifier = String(body.code_verifier || '').trim();
      const record = this.authCodes.get(code);
      if (!record) {
        return { status: 400, body: { error: 'invalid_grant', error_description: 'Authorization code is invalid or expired.' } };
      }
      // Single-use code: delete immediately
      this.authCodes.delete(code);

      if (record.clientId !== client.clientId || record.redirectUri !== redirectUri) {
        return { status: 400, body: { error: 'invalid_grant', error_description: 'client_id or redirect_uri mismatch.' } };
      }
      if (!codeVerifier || !timingSafeEqualStr(sha256Base64Url(codeVerifier), record.codeChallenge)) {
        return { status: 400, body: { error: 'invalid_grant', error_description: 'PKCE code_verifier verification failed.' } };
      }
      const reqResource = body.resource ? normalizeResourceUri(body.resource) : record.resource;
      if (record.resource && reqResource && record.resource !== reqResource) {
        return { status: 400, body: { error: 'invalid_target', error_description: 'Resource indicator does not match authorization request.' } };
      }
      const tokens = this.issueTokens({
        clientId: client.clientId,
        scope: record.scope,
        resource: record.resource || normalizeResourceUri(`${origin}/mcp`),
      });
      return { status: 200, body: tokens };
    }

    if (grantType === 'refresh_token') {
      const rt = String(body.refresh_token || '').trim();
      const rtHash = sha256Hex(rt);
      const rec = this.state.refreshTokens[rtHash];
      if (!rec || rec.expiresAt <= Date.now() || rec.clientId !== client.clientId) {
        return { status: 400, body: { error: 'invalid_grant', error_description: 'Refresh token is invalid, revoked, or expired.' } };
      }
      // P1-04: Detect refresh token reuse and revoke entire token family
      if (rec.rotated || rec.revoked || (rec.familyId && this.revokedFamilies.has(rec.familyId))) {
        this.revokeTokenFamily(rec.familyId);
        return { status: 400, body: { error: 'invalid_grant', error_description: 'Refresh token reuse detected. Entire token family revoked.' } };
      }
      // Rotate refresh token (retain tombstone for replay detection)
      rec.rotated = true;
      rec.revoked = true;
      const tokens = this.issueTokens({
        clientId: client.clientId,
        scope: rec.scope,
        resource: rec.resource,
        familyId: rec.familyId || null,
      });
      return { status: 200, body: tokens };
    }

    return { status: 400, body: { error: 'unsupported_grant_type', error_description: `Unsupported grant_type: ${grantType}` } };
  }

  validateAccessToken(rawToken, expectedResource, requiredScope = 'mcp:tools') {
    this.pruneExpired();
    if (!rawToken || !String(rawToken).startsWith('sdro_at_')) {
      return { ok: false, reason: 'not_oauth_token' };
    }
    const rec = this.state.accessTokens[sha256Hex(rawToken)];
    if (!rec) return { ok: false, reason: 'invalid_or_expired' };
    if (rec.revoked || rec.expiresAt <= Date.now()) {
      return { ok: false, reason: 'expired_or_revoked' };
    }
    if (expectedResource && rec.resource) {
      const normExpected = normalizeResourceUri(expectedResource);
      const normToken = normalizeResourceUri(rec.resource);
      if (normExpected && normToken && normExpected !== normToken) {
        return { ok: false, reason: 'audience_mismatch' };
      }
    }
    const scopes = String(rec.scope || '').split(/\s+/).filter(Boolean);
    if (requiredScope && !scopes.includes(requiredScope) && !scopes.includes('mcp:tools')) {
      return { ok: false, reason: 'insufficient_scope' };
    }
    return { ok: true, clientId: rec.clientId, scope: rec.scope, resource: rec.resource };
  }

  revokeToken(rawToken, authClientId = null) {
    if (!rawToken) return { ok: true, revoked: false };
    const h = sha256Hex(rawToken);
    let changed = false;
    const at = this.state.accessTokens[h];
    if (at) {
      if (authClientId && at.clientId !== authClientId) {
        return { ok: false, error: 'unauthorized_client', status: 403, desc: 'Token does not belong to the authenticated client.' };
      }
      delete this.state.accessTokens[h];
      changed = true;
    }
    const rt = this.state.refreshTokens[h];
    if (rt) {
      if (authClientId && rt.clientId !== authClientId) {
        return { ok: false, error: 'unauthorized_client', status: 403, desc: 'Token does not belong to the authenticated client.' };
      }
      rt.revoked = true;
      delete this.state.refreshTokens[h];
      changed = true;
    }
    if (changed) this.save();
    return { ok: true, revoked: changed };
  }

  revokeAllTokens() {
    const revokedTokens =
      Object.keys(this.state.accessTokens).length +
      Object.keys(this.state.refreshTokens).length;
    this.authCodes.clear();
    this.csrfTokens.clear();
    this.state.accessTokens = {};
    this.state.refreshTokens = {};
    this.save();
    return { ok: true, revokedTokens };
  }

  revokeClient(clientId) {
    const id = typeof clientId === 'string' ? clientId.trim() : '';
    if (!id || id === 'undefined' || id === 'null' || !this.state.clients[id]) {
      return { ok: false, error: 'client_not_found', revokedTokens: 0 };
    }
    let revokedTokens = 0;
    for (const [h, rec] of Object.entries(this.state.accessTokens)) {
      if (rec.clientId === id) {
        delete this.state.accessTokens[h];
        revokedTokens++;
      }
    }
    for (const [h, rec] of Object.entries(this.state.refreshTokens)) {
      if (rec.clientId === id) {
        delete this.state.refreshTokens[h];
        revokedTokens++;
      }
    }
    delete this.state.clients[id];
    this.save();
    return { ok: true, revokedTokens };
  }

  revokeAll() {
    this.authCodes.clear();
    this.csrfTokens.clear();
    this.state.accessTokens = {};
    this.state.refreshTokens = {};
    this.state.clients = {};
    this.save();
    return { ok: true };
  }

  getSummary() {
    this.pruneExpired();
    const clients = Object.values(this.state.clients).map((c) => {
      const activeTokens = Object.values(this.state.accessTokens).filter((t) => t.clientId === c.clientId).length;
      return {
        clientId: c.clientId,
        clientName: c.clientName,
        redirectUris: c.redirectUris,
        createdAt: c.createdAt,
        activeTokens,
      };
    });
    return {
      clientCount: clients.length,
      activeAccessTokens: Object.keys(this.state.accessTokens).length,
      activeRefreshTokens: Object.keys(this.state.refreshTokens).length,
      clients,
    };
  }
}

module.exports = {
  OAuthManager,
  SUPPORTED_SCOPES,
  normalizeResourceUri,
  isAllowedRedirectUri,
};

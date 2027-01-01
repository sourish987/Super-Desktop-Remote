const state = {
  version: '1.6.0',
  config: null,
  server: null,
  tunnel: null,
  oauth: null,
  readiness: null,
  lifecycle: null,
  update: null,
  compatReport: null,
  tailscale: null,
  cloudflare: null,
  cloudflareNamed: null,
  historyOverview: null,
  historyRuns: [],
  historyCalls: [],
  stats: null,
  logs: [],
  toolCalls: [],
  prereqs: [],
  selectedProvider: 'tailscale',
  wizardSelectedMode: null, // ALWAYS null initially on Stage 3 (no preselection)
  wizardScreen: 'welcome',  // 'welcome' | 'compat' | 'select' | 'flow'
  wizardPoll: null,
  tokenRevealed: false,
  tokenRevealTimer: null,
  ephemeralToken: '',
  ownerCodeRevealed: false,
  ownerCodeRevealTimer: null,
  ephemeralOwnerCode: '',
  activePlatformWizard: null,
};

function getStateMeta(st) {
  switch (st) {
    case 'READY':
      return { label: 'Ready — Validated', pill: 'online', box: 'ok', icon: '✓', isReady: true };
    case 'FAILED':
      return { label: 'Connection Failed', pill: 'danger', box: 'err', icon: '✕', isReady: false };
    case 'VALIDATION_TIMEOUT':
      return { label: 'MCP Validation Timed Out — Retry Available', pill: 'missing', box: 'warn', icon: '!', isReady: false };
    case 'NOT_INSTALLED':
      return { label: 'Not Installed', pill: 'missing', box: 'warn', icon: '!', isReady: false };
    case 'INSTALLED':
      return { label: 'Installed', pill: 'offline', box: 'warn', icon: '…', isReady: false };
    case 'AUTHENTICATION_REQUIRED':
      return { label: 'Login Required', pill: 'missing', box: 'warn', icon: '!', isReady: false };
    case 'AUTHENTICATING':
      return { label: 'Authenticating', pill: 'missing', box: 'warn', icon: '…', isReady: false };
    case 'AUTHENTICATED':
      return { label: 'Authenticated (Not Connected)', pill: 'missing', box: 'warn', icon: '!', isReady: false };
    case 'CONNECTING':
      return { label: 'Connecting', pill: 'missing', box: 'warn', icon: '…', isReady: false };
    case 'CONNECTED':
      return { label: 'Connected', pill: 'missing', box: 'warn', icon: '!', isReady: false };
    case 'ACTIVATING':
      return { label: 'Activating Tunnel', pill: 'missing', box: 'warn', icon: '…', isReady: false };
    case 'ACTIVE':
      return { label: 'Tunnel Active (Unvalidated)', pill: 'missing', box: 'warn', icon: '…', isReady: false };
    case 'VALIDATING':
      return { label: 'Testing MCP Connection', pill: 'missing', box: 'warn', icon: '…', isReady: false };
    case 'STOPPED':
    default:
      return { label: 'Stopped', pill: 'offline', box: 'warn', icon: '•', isReady: false };
  }
}

function getVerificationPillClass(verStatus) {
  if (verStatus === 'Verified' || verStatus === 'Ready') return 'online';
  if (verStatus === 'Failed' || verStatus === 'Not supported') return 'danger';
  if (verStatus === 'Requires user action' || verStatus === 'Action required' || verStatus === 'In progress') return 'missing';
  return 'offline';
}

const PERM_LABELS = {
  fs_list: ['List Directories', 'Browse folders inside Allowed Roots'],
  fs_read: ['Read Files', 'Read text files and inspect code'],
  fs_write: ['Write / Append Files', 'Create or overwrite local files'],
  fs_edit: ['Edit Code Blocks', 'Surgical find/replace inside files'],
  fs_mkdir: ['Create Directories', 'Create nested project folders'],
  fs_search: ['Search Files', 'Find filenames matching a substring'],
  fs_delete: ['Delete Files / Folders', 'Permanent removal inside Allowed Roots'],
  shell_run: ['Run Shell Commands', 'Execute PowerShell commands on Windows'],
  proc_start: ['Start Background Process', 'Launch tracked PIDs'],
  proc_read: ['Read Process Output', 'Stream stdout/stderr of tracked PIDs'],
  proc_list: ['List Running Processes', 'Inspect top processes by RAM'],
  proc_kill: ['Kill Process by PID', 'Force-stop running processes'],
  screen_capture: ['Live Screen Capture', 'Return desktop/window JPEG directly in chat'],
  clipboard_read: ['Read Clipboard', 'Read current Windows clipboard text'],
  clipboard_write: ['Write Clipboard', 'Set Windows clipboard text'],
  system_stats: ['System & GPU Stats', 'Read CPU, RAM, uptime, and nvidia-smi'],
  window_list: ['List Open Windows', 'Enumerate titled desktop windows'],
  window_focus: ['Focus Desktop Window', 'Bring a window to foreground'],
  history_read: ['Read Session History & Recovery', 'Allow read-only AI access to SQLite run logs & recovery briefs'],
  history_write: ['Link Recovery Runs (History Write)', 'Allow AI to record recovery lineage links between runs in SQLite'],
};

const TAB_TITLES = {
  dashboard: 'Dashboard',
  setup: 'Setup / Onboarding',
  connections: 'Connections',
  tunnel: 'Tunnel Management',
  mcp: 'MCP Server',
  history: 'Activity / Tool History',
  learning: 'Learning Center',
  permissions: 'Settings',
  about: 'About / Updates',
};

function $(id) {
  return document.getElementById(id);
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

let toastTimer = null;
function toast(msg = 'Copied!') {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
}

function switchTab(tab) {
  const target = TAB_TITLES[tab] ? tab : 'dashboard';
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === target));
  document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
  if ($(`tab-${target}`)) $(`tab-${target}`).classList.add('active');
  if ($('page-title')) $('page-title').textContent = TAB_TITLES[target] || target;
}

function selectProviderCard(provider) {
  const valid = ['tailscale', 'cloudflare_named'];
  state.selectedProvider = valid.includes(provider) ? provider : 'tailscale';
  valid.forEach((p) => {
    const card = $(`card-provider-${p}`);
    const panel = $(`panel-${p}`);
    if (card) card.classList.toggle('active', state.selectedProvider === p);
    if (panel) panel.classList.toggle('hidden', state.selectedProvider !== p);
  });
  renderStatus();
}

function renderValidation(report, prefix = 'wiz-val') {
  const h = $(`${prefix}-health`);
  const i = $(`${prefix}-init`);
  const t = $(`${prefix}-tools`);
  if (!h || !i || !t) return;
  if (!report) {
    h.className = 'val-chip';
    h.textContent = '/health: —';
    i.className = 'val-chip';
    i.textContent = 'initialize: —';
    t.className = 'val-chip';
    t.textContent = 'tools/list: —';
    return;
  }
  h.className = `val-chip ${report.healthOk ? 'ok' : 'fail'}`;
  h.textContent = `/health: ${report.healthOk ? 'OK' : 'FAIL'}`;
  i.className = `val-chip ${report.initializeOk ? 'ok' : 'fail'}`;
  i.textContent = `initialize: ${report.initializeOk ? 'OK' : 'FAIL'}`;
  t.className = `val-chip ${report.toolsListOk ? 'ok' : 'fail'}`;
  t.textContent = `tools/list: ${report.toolsListOk ? `${report.toolsCount} tools` : 'FAIL'}`;
}

function renderReadinessMatrix() {
  const r = state.readiness;
  if (!r || !r.stages) return;
  const setTile = (id, val) => {
    const el = $(id);
    if (!el) return;
    el.className = `pill ${getVerificationPillClass(val)}`;
    el.textContent = val || 'Not started';
  };
  setTile('r-stage-prereqs', r.stages.prerequisites);
  setTile('r-stage-server', r.stages.mcpServer);
  setTile('r-stage-tunnel', r.stages.tunnel);
  setTile('r-stage-oauth', r.stages.oauthInfrastructure);
  setTile('r-stage-client', r.stages.aiClientHandshake);

  const overallPill = $('dash-readiness-pill');
  if (overallPill) {
    if (r.ready) {
      overallPill.className = 'pill online';
      overallPill.textContent = 'Ready for AI Client Connection';
    } else {
      overallPill.className = 'pill missing';
      overallPill.textContent = 'Setup / Verification Required';
    }
  }
}

function renderCompatibilityList(targetId, report) {
  const wrap = $(targetId);
  if (!wrap) return;
  if (!report || !Array.isArray(report.checks)) {
    wrap.innerHTML = '<div class="subtitle">No compatibility check run yet.</div>';
    return;
  }
  wrap.innerHTML = report.checks
    .map(
      (c) => `
      <div class="compat-row">
        <div>
          <div class="toggle-title">${escapeHtml(c.label)}</div>
          <div class="subtitle">${escapeHtml(c.detail)}</div>
        </div>
        <span class="pill ${getVerificationPillClass(c.status)}">${escapeHtml(c.status)}</span>
      </div>`
    )
    .join('');
}

async function runCompatibilityCheckUi(isWizard = false) {
  if (isWizard && $('wiz-compat-pill')) {
    $('wiz-compat-pill').className = 'pill missing';
    $('wiz-compat-pill').textContent = 'Checking...';
    $('wiz-btn-compat-continue').disabled = true;
  }
  try {
    const report = await window.sdr.checkCompatibility();
    state.compatReport = report;
    renderCompatibilityList('wiz-compat-list', report);
    renderCompatibilityList('tab-compat-list', report);
    if ($('wiz-compat-pill')) {
      $('wiz-compat-pill').className = `pill ${getVerificationPillClass(report.overall)}`;
      $('wiz-compat-pill').textContent = report.overall;
    }
    if ($('wiz-btn-compat-continue')) {
      $('wiz-btn-compat-continue').disabled = !report.canProceed;
    }
    state.readiness = await window.sdr.getReadiness();
    renderReadinessMatrix();
    return report;
  } catch (err) {
    toast(`Compatibility check error: ${err.message}`);
    return null;
  }
}

function renderLifecycleStatus() {
  const lc = state.lifecycle;
  const el = $('lifecycle-status-text');
  if (!el || !lc) return;
  const statusStr = lc.inRecovery
    ? 'Reconnecting...'
    : lc.exhausted
      ? `Manual recovery required (${lc.lastError || 'retry limit reached'})`
      : lc.lastError
        ? `Last issue: ${lc.lastError}`
        : 'Healthy';
  el.textContent = `Bounded retries used: ${lc.retryCount || 0} / ${lc.maxRetries || 3} · ${statusStr}`;
}

function renderUpdateStatus() {
  const u = state.update;
  if (!u || !$('update-status-pill')) return;
  const pill = $('update-status-pill');
  const msg = $('update-status-msg');
  const dlBtn = $('btn-update-download');
  const launchBtn = $('btn-update-launch');
  const progWrap = $('update-progress-wrap');
  const shaEl = $('update-sha-text');

  if (u.status === 'checking') {
    pill.className = 'pill missing';
    pill.textContent = 'Checking...';
    msg.textContent = 'Contacting GitHub Releases over HTTPS...';
  } else if (u.status === 'available') {
    pill.className = 'pill missing';
    pill.textContent = `Update v${u.availableVersion} Available`;
    msg.textContent = `A newer release (v${u.availableVersion}) is available. Your settings, credentials, and history will be preserved.`;
  } else if (u.status === 'up_to_date') {
    pill.className = 'pill online';
    pill.textContent = 'Up to Date';
    msg.textContent = `You are running the latest version (v${u.currentVersion}). Last checked: ${u.lastCheckedAt ? new Date(u.lastCheckedAt).toLocaleTimeString() : 'just now'}.`;
  } else if (u.status === 'downloading') {
    pill.className = 'pill missing';
    pill.textContent = `Downloading ${u.percent || 0}%`;
    msg.textContent = `Downloading ${u.assetName || 'installer'}...`;
  } else if (u.status === 'downloaded') {
    pill.className = 'pill online';
    pill.textContent = 'Verified & Ready to Install';
    msg.textContent = `Downloaded ${u.assetName}. Click "Install Downloaded Update" to run the official Windows installer.`;
  } else if (u.status === 'error') {
    pill.className = 'pill danger';
    pill.textContent = 'Update Error';
    msg.textContent = u.error || 'Could not check or download update.';
  } else {
    pill.className = 'pill offline';
    pill.textContent = 'Not Checked';
    msg.textContent = `Current installed version: v${u.currentVersion || '1.6.0'}. Click "Check for Updates" to query GitHub Releases.`;
  }

  if (progWrap) {
    const showProg = u.status === 'downloading';
    progWrap.classList.toggle('hidden', !showProg);
    if (showProg) {
      $('update-progress-fill').style.width = `${u.percent || 0}%`;
      const mb = ((u.bytesDownloaded || 0) / (1024 * 1024)).toFixed(1);
      const totMb = u.bytesTotal ? ` / ${(u.bytesTotal / (1024 * 1024)).toFixed(1)} MB` : ' MB';
      $('update-progress-text').textContent = `${u.percent || 0}% (${mb}${totMb})`;
    }
  }
  if (shaEl) {
    shaEl.textContent = u.verifiedSha256 ? `Verified SHA-256: ${u.verifiedSha256}` : '';
  }
  if (dlBtn) dlBtn.classList.toggle('hidden', !(u.status === 'available' && u.assetUrl));
  if (launchBtn) launchBtn.classList.toggle('hidden', u.status !== 'downloaded');
}

function renderStatus() {
  const srvOn = !!state.server?.running;
  $('dot-server').className = `dot ${srvOn ? 'online' : 'offline'}`;
  $('txt-server-side').textContent = srvOn ? `MCP :${state.server.port}` : 'MCP Stopped';
  $('btn-toggle-server').textContent = srvOn ? 'Stop Server' : 'Start Server';
  $('btn-toggle-server').className = `btn ${srvOn ? 'danger' : 'primary'}`;
  if ($('mcp-server-pill')) {
    $('mcp-server-pill').className = `pill ${srvOn ? 'online' : 'offline'}`;
    $('mcp-server-pill').textContent = srvOn ? `Running on :${state.server.port}` : 'Stopped';
  }

  const tunnel = state.tunnel || {};
  const modes = tunnel.modes || {};
  const tsState = state.tailscale?.state || modes.tailscale?.state || 'NOT_INSTALLED';
  const cfnState = state.cloudflareNamed?.state || modes.cloudflare_named?.state || 'NOT_INSTALLED';

  const tsMeta = getStateMeta(tsState);
  const cfnMeta = getStateMeta(cfnState);

  if ($('card-pill-tailscale')) {
    $('card-pill-tailscale').className = `pill ${tsMeta.pill}`;
    $('card-pill-tailscale').textContent = tsMeta.label;
  }
  if ($('card-pill-cloudflare_named')) {
    $('card-pill-cloudflare_named').className = `pill ${cfnMeta.pill}`;
    $('card-pill-cloudflare_named').textContent = cfnMeta.label;
  }

  const activeProv = tunnel.provider;
  const activeState = tunnel.state || 'STOPPED';
  const activeMeta = getStateMeta(activeState);
  const provNames = {
    tailscale: 'Tailscale Funnel',
    cloudflare_named: 'Cloudflare Named',
  };
  if (activeProv && tunnel.running && provNames[activeProv]) {
    $('dot-tunnel').className = `dot ${activeMeta.isReady ? 'online' : 'warn'}`;
    $('txt-tunnel-side').textContent = `${provNames[activeProv]} — ${activeMeta.label}`;
    $('active-provider-pill').className = `pill ${activeMeta.pill}`;
    $('active-provider-pill').textContent = `${provNames[activeProv]}: ${activeMeta.label}`;
    if ($('tunnel-mgmt-pill')) {
      $('tunnel-mgmt-pill').className = `pill ${activeMeta.pill}`;
      $('tunnel-mgmt-pill').textContent = `${provNames[activeProv]}: ${activeMeta.label}`;
    }
  } else {
    $('dot-tunnel').className = 'dot offline';
    $('txt-tunnel-side').textContent = 'Remote Tunnel Offline';
    $('active-provider-pill').className = 'pill offline';
    $('active-provider-pill').textContent = 'No Active Tunnel';
    if ($('tunnel-mgmt-pill')) {
      $('tunnel-mgmt-pill').className = 'pill offline';
      $('tunnel-mgmt-pill').textContent = 'No Active Tunnel';
    }
  }

  if ($('legacy-token-banner')) {
    $('legacy-token-banner').classList.toggle('hidden', !state.config?.legacyTokenExposureWarning);
  }
  if ($('quick-tunnel-migration-banner')) {
    $('quick-tunnel-migration-banner').classList.toggle('hidden', !state.config?.migratedFromQuickTunnel);
  }

  // Tailscale panel
  const isTsRunning = activeProv === 'tailscale' && tunnel.running;
  const pubMcp =
    (activeProv === 'tailscale' ? tunnel.mcpUrl : null) ||
    state.tailscale?.mcpUrl ||
    state.config?.permanentMcpUrl ||
    '';
  $('tunnel-pill').className = `pill ${tsMeta.pill}`;
  $('tunnel-pill').textContent = tsMeta.label;
  $('btn-ts-funnel').textContent = isTsRunning || state.tailscale?.funnelActive ? 'Disable Funnel' : 'Activate Funnel';
  if ($('btn-retry-ts')) $('btn-retry-ts').classList.toggle('hidden', tsState !== 'VALIDATION_TIMEOUT');
  $('input-public-url').value = pubMcp;
  if ($('ts-error-msg')) $('ts-error-msg').textContent = state.tailscale?.lastError || modes.tailscale?.lastError || '';

  // Cloudflare Named panel
  const isCfnRunning = activeProv === 'cloudflare_named' && tunnel.running;
  const namedCfg = state.config?.cloudflareNamed || {};
  const cfnUrl = state.cloudflareNamed?.mcpUrl || namedCfg.mcpUrl || '';
  if ($('cfn-state-pill')) {
    $('cfn-state-pill').className = `pill ${cfnMeta.pill}`;
    $('cfn-state-pill').textContent = cfnMeta.label;
  }
  if ($('cfn-info-text')) {
    const cfn = state.cloudflareNamed || {};
    $('cfn-info-text').textContent = !cfn.installed
      ? 'cloudflared is not installed yet. Click "Install cloudflared" first.'
      : !cfn.authenticated
        ? 'Binary installed, but Cloudflare account authentication is required. Click "Cloudflare Login".'
        : !cfn.tunnelConfigured
          ? 'Cloudflare account authenticated. Enter Tunnel Name & Hostname below and click "Save & Route DNS".'
          : `Configured: ${cfn.tunnelName} -> https://${cfn.hostname}/mcp (${cfnMeta.label})`;
  }
  if ($('input-cfn-name') && !$('input-cfn-name').value && namedCfg.tunnelName) {
    $('input-cfn-name').value = namedCfg.tunnelName;
  }
  if ($('input-cfn-host') && !$('input-cfn-host').value && namedCfg.hostname) {
    $('input-cfn-host').value = namedCfg.hostname;
  }
  if ($('input-cfn-url')) $('input-cfn-url').value = cfnUrl;
  if ($('btn-cfn-start')) $('btn-cfn-start').classList.toggle('hidden', isCfnRunning);
  if ($('btn-cfn-stop')) $('btn-cfn-stop').classList.toggle('hidden', !isCfnRunning);
  if ($('btn-retry-cfn')) $('btn-retry-cfn').classList.toggle('hidden', cfnState !== 'VALIDATION_TIMEOUT');
  if ($('cfn-error-msg')) $('cfn-error-msg').textContent = state.cloudflareNamed?.lastError || modes.cloudflare_named?.lastError || '';

  // Dashboard active endpoint
  const activePersistentUrl =
    (activeProv === 'tailscale' && tunnel.running && tunnel.mcpUrl) ||
    (activeProv === 'cloudflare_named' && tunnel.running && tunnel.mcpUrl) ||
    (state.selectedProvider === 'cloudflare_named' ? cfnUrl : pubMcp) ||
    '';
  if ($('dash-active-endpoint')) $('dash-active-endpoint').value = activePersistentUrl;

  // Local URL & Masked Static Bearer Token (P0-02: never read raw token from state.config)
  if ($('input-local-url')) $('input-local-url').value = state.server?.localUrl || 'http://127.0.0.1:8787/mcp';
  if ($('input-token')) {
    if (state.tokenRevealed && state.ephemeralToken) {
      $('input-token').type = 'text';
      $('input-token').value = state.ephemeralToken;
      $('btn-toggle-token').textContent = 'Hide';
      if ($('token-reveal-warn')) $('token-reveal-warn').classList.remove('hidden');
    } else {
      $('input-token').type = 'password';
      $('input-token').value = '••••••••••••••••••••••••';
      $('btn-toggle-token').textContent = 'Reveal';
      if ($('token-reveal-warn')) $('token-reveal-warn').classList.add('hidden');
    }
  }

  const activeUrl = activePersistentUrl || state.server?.localUrl || 'http://127.0.0.1:8787/mcp';
  if ($('snippet-json')) {
    $('snippet-json').value = JSON.stringify(
      {
        mcpServers: {
          'super-desktop-remote': {
            url: activeUrl,
            headers: state.config?.requireAuth ? { Authorization: 'Bearer <YOUR_BEARER_TOKEN>' } : {},
          },
        },
      },
      null,
      2
    );
  }
  if ($('snippet-curl')) {
    const authHeader = state.config?.requireAuth ? ' -H "Authorization: Bearer <YOUR_BEARER_TOKEN>"' : '';
    const healthUrl = activeUrl.replace(/\/mcp$/, '/health');
    $('snippet-curl').value = `curl "${healthUrl}"\n\ncurl -X POST "${activeUrl}" -H "Content-Type: application/json"${authHeader} -d "{\\"jsonrpc\\":\\"2.0\\",\\"id\\":1,\\"method\\":\\"tools/list\\"}"`;
  }

  renderOAuthPanel();
  renderPlatformCards();
  renderReadinessMatrix();
  renderLifecycleStatus();
  renderUpdateStatus();
}

function renderStats() {
  const s = state.stats || { totalCalls: 0, okCalls: 0, errorCalls: 0, blockedCalls: 0, avgLatencyMs: 0 };
  $('kpi-total').textContent = s.totalCalls;
  $('kpi-ok').textContent = s.okCalls;
  $('kpi-err').textContent = (s.errorCalls || 0) + (s.blockedCalls || 0);
  $('kpi-lat').textContent = `${s.avgLatencyMs} ms`;
  $('nav-call-count').textContent = s.totalCalls;
}

function renderToolCalls() {
  const wrap = $('tool-calls-list');
  if (!wrap) return;
  if (!state.toolCalls.length) {
    wrap.innerHTML = '<div class="empty-state">No tool calls yet. Connect an AI client or click "Test Screenshot" above.</div>';
    return;
  }
  wrap.innerHTML = state.toolCalls
    .map((c) => {
      const badgeCls = c.status === 'ok' ? 'online' : c.status === 'blocked' ? 'missing' : 'offline';
      const timeStr = new Date(c.ts).toLocaleTimeString();
      const argsJson = escapeHtml(JSON.stringify(c.args || {}, null, 2));
      const shot = c.previewImage ? `<img class="call-shot" src="${c.previewImage}" alt="Captured screen preview" />` : '';
      return `
        <div class="call-card">
          <div class="call-top">
            <span class="call-tool">${escapeHtml(c.tool)}</span>
            <div class="call-meta">
              <span class="pill ${badgeCls}">${escapeHtml(c.status.toUpperCase())}</span>
              <span>${c.durationMs || 0} ms</span>
              <span>${timeStr}</span>
            </div>
          </div>
          <div class="call-pre">${argsJson}</div>
          <div class="call-pre">${escapeHtml(c.summary || '')}</div>
          ${shot}
        </div>
      `;
    })
    .join('');
}

function renderPermissions() {
  if (!state.config) return;
  $('chk-require-auth').checked = !!state.config.requireAuth;
  $('chk-sandbox').checked = !!state.config.sandboxEnabled;
  if ($('chk-auto-reconnect')) $('chk-auto-reconnect').checked = state.config.autoReconnectTunnel !== false;

  const rootsWrap = $('roots-list');
  const roots = state.config.allowedRoots || [];
  rootsWrap.innerHTML = roots.length
    ? roots
        .map(
          (r) => `
      <div class="root-row">
        <span>${escapeHtml(r)}</span>
        <button class="btn danger sm" data-remove-root="${escapeHtml(r)}">Remove</button>
      </div>`
        )
        .join('')
    : '<div class="subtitle">No folders added. Add a root folder or disable Sandbox.</div>';

  rootsWrap.querySelectorAll('[data-remove-root]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.config = await window.sdr.removeAllowedRoot(btn.dataset.removeRoot);
      renderPermissions();
    });
  });

  const grid = $('perm-toggles');
  grid.innerHTML = Object.entries(PERM_LABELS)
    .map(([key, [title, desc]]) => {
      const checked = state.config.permissions?.[key] ? 'checked' : '';
      return `
        <div class="toggle-item">
          <div>
            <div class="toggle-title">${escapeHtml(title)}</div>
            <div class="toggle-desc">${escapeHtml(desc)}</div>
          </div>
          <label class="switch">
            <input type="checkbox" data-perm="${key}" ${checked} />
            <span class="slider"></span>
          </label>
        </div>
      `;
    })
    .join('');

  grid.querySelectorAll('[data-perm]').forEach((input) => {
    input.addEventListener('change', async () => {
      const k = input.dataset.perm;
      state.config = await window.sdr.updateConfig({ permissions: { [k]: input.checked } });
      toast(`${k}: ${input.checked ? 'Enabled' : 'Disabled'}`);
    });
  });
}

function renderLogs() {
  const filter = $('log-filter')?.value || 'ALL';
  const el = $('log-console');
  if (!el) return;
  const list = state.logs.filter((l) => filter === 'ALL' || l.level === filter);
  el.innerHTML = list
    .map((l) => {
      const t = new Date(l.ts).toLocaleTimeString();
      return `<div class="log-line"><span class="log-ts">[${t}]</span> <span class="log-${l.level}">${l.level}</span> <code>${escapeHtml(l.source)}</code> ${escapeHtml(l.message)}</div>`;
    })
    .join('');
  el.scrollTop = el.scrollHeight;
}

function renderPrereqs() {
  const wrap = $('prereqs-list');
  if (!wrap) return;
  wrap.innerHTML = state.prereqs
    .map((p) => {
      const pillCls =
        p.status === 'ready'
          ? 'online'
          : p.status === 'danger'
            ? 'danger'
            : p.status === 'missing' || p.status === 'warn' || p.status === 'signin'
              ? 'missing'
              : 'offline';
      const label = p.statusLabel || (p.status === 'ready' ? 'Ready' : p.status === 'missing' ? 'Not Installed' : 'Action Needed');
      return `
        <div class="prereq-row">
          <div>
            <div class="toggle-title">${escapeHtml(p.name)} <span class="subtitle">(${escapeHtml(p.version)})</span></div>
            <div class="toggle-desc">${escapeHtml(p.note)}</div>
          </div>
          <span class="pill ${pillCls}">${escapeHtml(label)}</span>
        </div>
      `;
    })
    .join('');
}

async function runEndpointTest(url, provider = null) {
  try {
    toast('Verifying MCP endpoint...');
    const report = await window.sdr.testEndpoint({ url: url || undefined, provider });
    if (state.wizardScreen === 'flow') renderValidation(report, 'wiz-val');
    const fresh = await window.sdr.getState();
    Object.assign(state, fresh);
    renderStatus();
    if (state.wizardScreen === 'flow') await updateWizardStatus();
    if (report.ok) toast(`Verified READY! ${report.toolsCount} tools available.`);
    else toast(`Verification failed: ${report.error || 'check logs'}`);
    return report;
  } catch (err) {
    toast(`Test failed: ${err.message}`);
    return null;
  }
}

/* ---------- v1.6.0 FOUR-STAGE GUIDED ONBOARDING WIZARD ---------- */
function selectWizardMode(mode) {
  const valid = ['tailscale', 'cloudflare_named'];
  state.wizardSelectedMode = valid.includes(mode) ? mode : null;
  valid.forEach((m) => {
    const card = $(`wiz-opt-${m}`);
    if (!card) return;
    const isSel = state.wizardSelectedMode === m;
    card.classList.toggle('active', isSel);
    card.setAttribute('aria-checked', isSel ? 'true' : 'false');
  });
  if ($('wiz-btn-continue')) $('wiz-btn-continue').disabled = !state.wizardSelectedMode;
}

function updateWizardStepper(screen) {
  const order = { welcome: 1, compat: 2, select: 3, flow: 4 };
  const cur = order[screen] || 1;
  [1, 2, 3, 4].forEach((n) => {
    const el = $(`wiz-step-${n}`);
    if (!el) return;
    el.classList.toggle('active', n === cur);
    el.classList.toggle('done', n < cur);
  });
}

function showWizardScreen(screen) {
  const valid = ['welcome', 'compat', 'select', 'flow'];
  state.wizardScreen = valid.includes(screen) ? screen : 'welcome';
  valid.forEach((sc) => {
    const el = $(`wiz-screen-${sc}`);
    if (el) el.classList.toggle('hidden', state.wizardScreen !== sc);
  });
  updateWizardStepper(state.wizardScreen);

  if (state.wizardScreen === 'welcome') {
    $('wiz-header-sub').textContent = 'Install → Connect → Verify → Ready';
  } else if (state.wizardScreen === 'compat') {
    $('wiz-header-sub').textContent = 'Stage 2 of 4 · System Compatibility Check';
    runCompatibilityCheckUi(true);
  } else if (state.wizardScreen === 'select') {
    $('wiz-header-sub').textContent = 'Stage 3 of 4 · Choose Your Persistent HTTPS Tunnel';
  } else if (state.wizardScreen === 'flow') {
    ['tailscale', 'cloudflare_named'].forEach((m) => {
      const el = $(`wiz-flow-${m}`);
      if (el) el.classList.toggle('hidden', state.wizardSelectedMode !== m);
    });
    const labels = {
      tailscale: 'Stage 4 of 4 · Tailscale Funnel (Recommended · Permanent HTTPS)',
      cloudflare_named: 'Stage 4 of 4 · Cloudflare Named Tunnel (Fallback · Permanent HTTPS)',
    };
    $('wiz-header-sub').textContent = labels[state.wizardSelectedMode] || 'Stage 4 of 4 · Connect & Verify';
    $('wiz-flow-error').textContent = '';
    updateWizardStatus();
  }
}

function renderWizardStateBanner(st, desc, errText, validation) {
  const meta = getStateMeta(st);
  const box = $('wiz-state-box');
  box.className = `wizard-check-box ${meta.box}`;
  $('wiz-state-icon').textContent = meta.icon;
  $('wiz-state-title').textContent = meta.isReady
    ? 'Tunnel Ready — Validated'
    : `Status: ${meta.label}`;
  $('wiz-state-pill').className = `pill ${meta.pill}`;
  $('wiz-state-pill').textContent = meta.label;
  $('wiz-state-desc').textContent = desc;
  $('wiz-flow-error').textContent = errText || '';
  renderValidation(validation || null, 'wiz-val');

  // STRICT: Finish enabled ONLY when backend state === READY
  $('wiz-btn-finish').disabled = !meta.isReady;
  if ($('wiz-btn-retry-val')) $('wiz-btn-retry-val').classList.toggle('hidden', st !== 'VALIDATION_TIMEOUT');
  $('wiz-btn-retry').classList.toggle('hidden', st !== 'FAILED');
}

async function updateWizardStatus() {
  if (state.wizardScreen !== 'flow' || !state.wizardSelectedMode) return;
  const mode = state.wizardSelectedMode;

  if (mode === 'tailscale') {
    const ts = await window.sdr.getTailscaleInfo();
    state.tailscale = ts;
    renderStatus();

    const binPill = $('wiz-ts-bin-pill');
    binPill.className = `pill ${ts.installed ? 'offline' : 'missing'}`;
    binPill.textContent = ts.installed ? 'Installed' : 'Not Installed';
    $('wiz-ts-bin-desc').textContent = ts.installed
      ? `Tailscale binary detected (${ts.path}). Next: sign in and connect this PC to your Tailnet.`
      : 'Tailscale is not installed yet. Click "Install Tailscale" and approve the Windows UAC prompt.';

    const connPill = $('wiz-ts-conn-pill');
    if (ts.connected) {
      connPill.className = 'pill offline';
      connPill.textContent = 'Connected';
      $('wiz-ts-conn-desc').textContent = `Connected to Tailnet as ${ts.dnsName}. Next: activate Funnel & verify MCP.`;
    } else if (ts.authenticated) {
      connPill.className = 'pill missing';
      connPill.textContent = 'Authenticated (Disconnected)';
      $('wiz-ts-conn-desc').textContent = 'Account authenticated, but this Windows device is not connected to Tailnet yet.';
    } else {
      connPill.className = 'pill missing';
      connPill.textContent = 'Login Required';
      $('wiz-ts-conn-desc').textContent = 'Sign in to your Tailscale account and connect this Windows PC.';
    }
    $('wiz-ts-url').value = ts.funnelActive && ts.mcpUrl ? ts.mcpUrl : '';

    const descMap = {
      NOT_INSTALLED: 'Tailscale is not installed. Click Install Tailscale first.',
      INSTALLED: 'Binary installed, but authentication & Tailnet connection are required.',
      AUTHENTICATION_REQUIRED: 'Binary installed. Sign in to your Tailscale account to continue.',
      AUTHENTICATING: 'Waiting for Tailscale browser sign-in to complete...',
      AUTHENTICATED: 'Signed in, but Windows device is disconnected from Tailnet.',
      CONNECTING: 'Connecting Windows device to Tailnet...',
      CONNECTED: 'Connected to Tailnet. Click "Activate & Verify Funnel" to expose and verify MCP.',
      ACTIVATING: 'Activating Tailscale Funnel...',
      ACTIVE: 'Funnel active, awaiting live MCP endpoint verification.',
      VALIDATING: 'Testing /health, initialize, and tools/list over HTTPS...',
      VALIDATION_TIMEOUT: 'Tailscale Funnel is active, but initial MCP verification timed out. Click "Retry Verification".',
      READY: `Verified permanent HTTPS endpoint: ${ts.mcpUrl}`,
      FAILED: ts.lastError || 'Tailscale Funnel activation or MCP verification failed.',
      STOPPED: 'Tailscale Funnel is stopped.',
    };
    renderWizardStateBanner(ts.state, descMap[ts.state] || getStateMeta(ts.state).label, ts.lastError, ts.validation);
    return;
  }

  if (mode === 'cloudflare_named') {
    const cfn = await window.sdr.getCloudflareNamedInfo();
    state.cloudflareNamed = cfn;
    renderStatus();

    const binPill = $('wiz-cfn-bin-pill');
    binPill.className = `pill ${cfn.installed ? 'offline' : 'missing'}`;
    binPill.textContent = cfn.installed ? 'Installed' : 'Not Installed';
    $('wiz-cfn-bin-desc').textContent = cfn.installed
      ? `cloudflared detected (${cfn.path}). Next: sign in to Cloudflare.`
      : 'cloudflared is not installed yet. Click "Install cloudflared" to download the SHA-256 verified binary.';

    const authPill = $('wiz-cfn-auth-pill');
    authPill.className = `pill ${cfn.authenticated ? 'offline' : 'missing'}`;
    authPill.textContent = cfn.authenticated ? 'Authenticated' : 'Login Required';
    $('wiz-cfn-auth-desc').textContent = cfn.authenticated
      ? `Cloudflare account authorized (${(cfn.tunnels || []).length} existing tunnel(s) found). Configure name & hostname below.`
      : 'Click "Cloudflare Login" to authorize your Cloudflare zone via browser.';

    if (!$('wiz-cfn-name').value && cfn.tunnelName) $('wiz-cfn-name').value = cfn.tunnelName;
    if (!$('wiz-cfn-host').value && cfn.hostname) $('wiz-cfn-host').value = cfn.hostname;
    $('wiz-cfn-url').value = cfn.mcpUrl || '';

    const descMap = {
      NOT_INSTALLED: 'Download cloudflared first.',
      AUTHENTICATION_REQUIRED: 'Binary installed. Cloudflare account login is required before configuring a Named Tunnel.',
      AUTHENTICATING: 'Waiting for Cloudflare browser login...',
      AUTHENTICATED: 'Authenticated. Enter a Tunnel Name and Hostname, then click "Save & Route DNS".',
      INSTALLED: 'Named Tunnel configured. Click "Activate & Verify" to start and verify MCP.',
      STOPPED: 'Named Tunnel configured but stopped. Click "Activate & Verify".',
      ACTIVATING: 'Starting Cloudflare Named Tunnel and waiting for edge registration...',
      ACTIVE: 'Named Tunnel connected, awaiting live MCP verification.',
      VALIDATING: 'Testing /health, initialize, and tools/list over HTTPS...',
      VALIDATION_TIMEOUT: 'Named Tunnel is active, but initial MCP verification timed out. Click "Retry Verification".',
      READY: `Verified permanent HTTPS endpoint: ${cfn.mcpUrl}`,
      FAILED: cfn.lastError || 'Cloudflare Named Tunnel setup or MCP verification failed.',
    };
    renderWizardStateBanner(cfn.state, descMap[cfn.state] || getStateMeta(cfn.state).label, cfn.lastError, cfn.validation);
  }
}

function openWizard() {
  $('setup-wizard').classList.remove('hidden');
  selectWizardMode(null); // STRICT: zero preselection
  showWizardScreen('welcome');
  clearInterval(state.wizardPoll);
  state.wizardPoll = setInterval(() => {
    if (!$('setup-wizard').classList.contains('hidden') && state.wizardScreen === 'flow') {
      updateWizardStatus();
    }
  }, 3500);
}

function closeWizard() {
  $('setup-wizard').classList.add('hidden');
  clearInterval(state.wizardPoll);
}

function wireUi() {
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.querySelectorAll('[data-jump-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.jumpTab));
  });

  document.querySelectorAll('[data-copy-from]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const el = $(btn.dataset.copyFrom);
      if (!el || !el.value) return;
      await window.sdr.copyText(el.value);
      toast('Copied to clipboard!');
    });
  });

  // Two-option persistent tunnel cards
  $('card-provider-tailscale').addEventListener('click', () => selectProviderCard('tailscale'));
  $('card-provider-cloudflare_named').addEventListener('click', () => selectProviderCard('cloudflare_named'));

  // Migration banner actions
  if ($('btn-migration-setup')) {
    $('btn-migration-setup').addEventListener('click', () => openWizard());
  }
  if ($('btn-migration-dismiss')) {
    $('btn-migration-dismiss').addEventListener('click', async () => {
      state.config = await window.sdr.updateConfig({ migratedFromQuickTunnel: false });
      renderStatus();
    });
  }

  // 4-Stage Guided Setup Wizard handlers
  $('btn-open-wizard').addEventListener('click', openWizard);
  $('btn-reopen-wizard').addEventListener('click', openWizard);
  if ($('btn-run-compat-tab')) $('btn-run-compat-tab').addEventListener('click', () => runCompatibilityCheckUi(false));

  $('wiz-btn-get-started').addEventListener('click', () => showWizardScreen('compat'));
  $('wiz-btn-recheck-compat').addEventListener('click', () => runCompatibilityCheckUi(true));
  $('wiz-btn-back-welcome').addEventListener('click', () => showWizardScreen('welcome'));
  $('wiz-btn-compat-continue').addEventListener('click', () => showWizardScreen('select'));
  $('wiz-btn-back-compat').addEventListener('click', () => showWizardScreen('compat'));

  document.querySelectorAll('[data-wiz-mode]').forEach((card) => {
    card.addEventListener('click', () => selectWizardMode(card.dataset.wizMode));
  });

  $('wiz-btn-continue').addEventListener('click', () => {
    if (!state.wizardSelectedMode) return;
    showWizardScreen('flow');
  });

  const handleWizardCancel = async () => {
    try {
      state.config = await window.sdr.cancelSetup(state.wizardSelectedMode);
    } catch {}
    closeWizard();
    toast('Setup cancelled (not marked complete)');
  };
  $('wiz-btn-cancel-welcome').addEventListener('click', handleWizardCancel);
  $('wiz-btn-cancel-compat').addEventListener('click', handleWizardCancel);
  $('wiz-btn-cancel-select').addEventListener('click', handleWizardCancel);
  $('wiz-btn-cancel-flow').addEventListener('click', handleWizardCancel);
  $('wiz-btn-back-select').addEventListener('click', () => showWizardScreen('select'));

  $('wiz-btn-finish').addEventListener('click', async () => {
    try {
      state.config = await window.sdr.completeSetup(state.wizardSelectedMode);
      selectProviderCard(state.wizardSelectedMode);
      closeWizard();
      state.readiness = await window.sdr.getReadiness();
      renderReadinessMatrix();
      toast('Setup verified & complete!');
    } catch (err) {
      $('wiz-flow-error').textContent = err.message;
      toast(err.message);
    }
  });

  $('wiz-btn-retry-val').addEventListener('click', async () => {
    const m = state.wizardSelectedMode;
    const u = m === 'tailscale' ? $('wiz-ts-url').value : $('wiz-cfn-url').value;
    await runEndpointTest(u, m);
  });

  $('wiz-btn-retry').addEventListener('click', async () => {
    const m = state.wizardSelectedMode;
    if (m === 'tailscale') $('wiz-btn-activate-ts').click();
    else if (m === 'cloudflare_named') $('wiz-btn-activate-cfn').click();
  });

  // Tailscale Wizard actions
  $('wiz-btn-install-ts').addEventListener('click', async () => {
    const res = await window.sdr.installTailscale();
    toast(res.ok ? 'Tailscale installer launched (approve Windows UAC if prompted)' : `Install error: ${res.stderr}`);
  });
  $('wiz-btn-login-ts').addEventListener('click', async () => {
    try {
      await window.sdr.tailscaleLogin();
      await updateWizardStatus();
      toast('Tailscale sign-in window opened');
    } catch (err) {
      $('wiz-flow-error').textContent = err.message;
    }
  });
  $('wiz-btn-activate-ts').addEventListener('click', async () => {
    $('wiz-flow-error').textContent = '';
    try {
      state.tunnel = await window.sdr.startTunnel('tailscale');
      const fresh = await window.sdr.getState();
      Object.assign(state, fresh);
      await updateWizardStatus();
    } catch (err) {
      $('wiz-flow-error').textContent = err.message;
      await updateWizardStatus();
    }
  });
  $('wiz-btn-recheck-ts').addEventListener('click', updateWizardStatus);

  // Cloudflare Named Wizard actions
  $('wiz-btn-install-cfn').addEventListener('click', async () => {
    try {
      toast('Downloading & verifying cloudflared...');
      await window.sdr.installCloudflared();
      await updateWizardStatus();
      toast('cloudflared installed (next: Cloudflare Login)');
    } catch (err) {
      $('wiz-flow-error').textContent = err.message;
    }
  });
  $('wiz-btn-login-cfn').addEventListener('click', async () => {
    try {
      await window.sdr.loginCloudflareNamed();
      await updateWizardStatus();
      toast('Cloudflare login window opened');
    } catch (err) {
      $('wiz-flow-error').textContent = err.message;
    }
  });
  $('wiz-btn-config-cfn').addEventListener('click', async () => {
    try {
      const tunnelName = $('wiz-cfn-name').value.trim();
      const hostname = $('wiz-cfn-host').value.trim();
      const saved = await window.sdr.configureCloudflareNamed({ tunnelName, hostname });
      const fresh = await window.sdr.getState();
      Object.assign(state, fresh);
      $('wiz-cfn-url').value = saved.mcpUrl || '';
      await updateWizardStatus();
      toast('Named Tunnel & DNS configured!');
    } catch (err) {
      $('wiz-flow-error').textContent = err.message;
    }
  });
  $('wiz-btn-activate-cfn').addEventListener('click', async () => {
    $('wiz-flow-error').textContent = '';
    try {
      state.tunnel = await window.sdr.startTunnel('cloudflare_named');
      const fresh = await window.sdr.getState();
      Object.assign(state, fresh);
      await updateWizardStatus();
    } catch (err) {
      $('wiz-flow-error').textContent = err.message;
      await updateWizardStatus();
    }
  });
  $('wiz-btn-recheck-cfn').addEventListener('click', updateWizardStatus);

  // Narrowly-scoped Secret Reveal / Copy IPC (P0-02: 30s auto-remask)
  $('btn-toggle-token').addEventListener('click', async () => {
    clearTimeout(state.tokenRevealTimer);
    if (state.tokenRevealed) {
      state.tokenRevealed = false;
      state.ephemeralToken = '';
      renderStatus();
      return;
    }
    const res = await window.sdr.revealToken();
    state.ephemeralToken = res?.token || '';
    state.tokenRevealed = Boolean(state.ephemeralToken);
    if (state.tokenRevealed) {
      state.tokenRevealTimer = setTimeout(() => {
        state.tokenRevealed = false;
        state.ephemeralToken = '';
        renderStatus();
      }, 30000);
    }
    renderStatus();
  });

  $('btn-copy-token').addEventListener('click', async () => {
    await window.sdr.copyToken();
    toast('Bearer credential copied to clipboard');
  });

  const handleRotateToken = async () => {
    if (!window.confirm('Rotate Static Bearer Token? The previous token will be invalidated immediately and any clients using it will need the new token.')) {
      return;
    }
    state.config = await window.sdr.rotateToken();
    state.tokenRevealed = false;
    state.ephemeralToken = '';
    clearTimeout(state.tokenRevealTimer);
    renderStatus();
    toast('Bearer token rotated — previous token invalidated');
  };
  $('btn-regen-token').addEventListener('click', handleRotateToken);
  if ($('btn-legacy-rotate')) $('btn-legacy-rotate').addEventListener('click', handleRotateToken);
  if ($('btn-legacy-dismiss')) {
    $('btn-legacy-dismiss').addEventListener('click', async () => {
      state.config = await window.sdr.updateConfig({ legacyTokenExposureWarning: false });
      renderStatus();
    });
  }

  // OAuth 2.1 Controls
  if ($('select-auth-mode')) {
    $('select-auth-mode').addEventListener('change', async (e) => {
      state.config = await window.sdr.updateConfig({ authMode: e.target.value });
      renderStatus();
      toast('Authentication mode updated');
    });
  }
  if ($('btn-reveal-owner-code')) {
    $('btn-reveal-owner-code').addEventListener('click', async () => {
      clearTimeout(state.ownerCodeRevealTimer);
      if (state.ownerCodeRevealed) {
        state.ownerCodeRevealed = false;
        state.ephemeralOwnerCode = '';
        renderOAuthPanel();
        return;
      }
      const res = await window.sdr.revealOwnerCode();
      state.ephemeralOwnerCode = res?.ownerCode || '';
      state.ownerCodeRevealed = Boolean(state.ephemeralOwnerCode);
      if (state.ownerCodeRevealed) {
        state.ownerCodeRevealTimer = setTimeout(() => {
          state.ownerCodeRevealed = false;
          state.ephemeralOwnerCode = '';
          renderOAuthPanel();
        }, 30000);
      }
      renderOAuthPanel();
    });
  }
  if ($('btn-copy-owner-code')) {
    $('btn-copy-owner-code').addEventListener('click', async () => {
      await window.sdr.copyOwnerCode();
      toast('OAuth Owner Approval Code copied');
    });
  }
  if ($('btn-rotate-owner-code')) {
    $('btn-rotate-owner-code').addEventListener('click', async () => {
      state.config = await window.sdr.oauthRotateOwnerCode();
      state.ownerCodeRevealed = false;
      state.ephemeralOwnerCode = '';
      clearTimeout(state.ownerCodeRevealTimer);
      renderOAuthPanel();
      toast('OAuth Owner Approval Code rotated');
    });
  }
  if ($('btn-oauth-revoke-all')) {
    $('btn-oauth-revoke-all').addEventListener('click', async () => {
      if (!window.confirm('Revoke all active OAuth 2.1 access and refresh tokens? Connected clients will need to re-authorize.')) return;
      const res = await window.sdr.oauthRevokeAll();
      state.oauth = res.summary || (await window.sdr.oauthSummary());
      renderOAuthPanel();
      toast(`Revoked ${res.revokedTokens || 0} OAuth token(s)`);
    });
  }

  // Platform Setup Wizard triggers
  document.querySelectorAll('[data-open-platform]').forEach((btn) => {
    btn.addEventListener('click', () => openPlatformWizard(btn.dataset.openPlatform));
  });
  if ($('pw-btn-back')) $('pw-btn-back').addEventListener('click', closePlatformWizard);
  if ($('pw-btn-close')) $('pw-btn-close').addEventListener('click', closePlatformWizard);
  if ($('pw-btn-run-test')) $('pw-btn-run-test').addEventListener('click', runPlatformWizardTest);

  // Learning Center & About links
  if ($('btn-learning-chatgpt-video')) {
    $('btn-learning-chatgpt-video').addEventListener('click', () => {
      window.sdr.openExternal('https://www.youtube.com/watch?v=3t7ezOTAfwg');
    });
  }
  if ($('btn-open-github')) {
    $('btn-open-github').addEventListener('click', () => {
      window.sdr.openExternal('https://github.com/sourish987/Super-Desktop-Remote/releases');
    });
  }

  // Updater controls
  if ($('btn-update-check')) {
    $('btn-update-check').addEventListener('click', async () => {
      state.update = await window.sdr.updateCheck();
      renderUpdateStatus();
    });
  }
  if ($('btn-update-download')) {
    $('btn-update-download').addEventListener('click', async () => {
      state.update = await window.sdr.updateDownload();
      renderUpdateStatus();
    });
  }
  if ($('btn-update-launch')) {
    $('btn-update-launch').addEventListener('click', async () => {
      try {
        await window.sdr.updateLaunchInstaller();
        toast('Official Windows installer launched');
      } catch (err) {
        toast(`Launch error: ${err.message}`);
      }
    });
  }

  // Bounded Lifecycle Reconnect
  if ($('btn-lifecycle-reconnect')) {
    $('btn-lifecycle-reconnect').addEventListener('click', async () => {
      try {
        toast('Attempting bounded tunnel reconnect...');
        const res = await window.sdr.lifecycleReconnect(state.selectedProvider);
        const fresh = await window.sdr.getState();
        Object.assign(state, fresh);
        renderStatus();
        toast(res.ok ? 'Tunnel reconnected & verified!' : `Reconnect status: ${res.error || res.reason}`);
      } catch (err) {
        toast(`Reconnect error: ${err.message}`);
      }
    });
  }

  // Retry Verification buttons
  if ($('btn-retry-ts')) $('btn-retry-ts').addEventListener('click', () => runEndpointTest($('input-public-url').value, 'tailscale'));
  if ($('btn-retry-cfn')) $('btn-retry-cfn').addEventListener('click', () => runEndpointTest($('input-cfn-url').value, 'cloudflare_named'));

  $('btn-toggle-server').addEventListener('click', async () => {
    if (state.server?.running) state.server = await window.sdr.stopServer();
    else state.server = await window.sdr.startServer();
    state.readiness = await window.sdr.getReadiness();
    renderStatus();
  });

  $('btn-test-shot').addEventListener('click', async () => {
    try {
      await window.sdr.testScreenshot();
      toast('Screenshot captured!');
      switchTab('mcp');
    } catch (err) {
      toast(`Capture error: ${err.message}`);
    }
  });

  // Tailscale Tunnel Management actions
  $('btn-test-ts').addEventListener('click', () => runEndpointTest($('input-public-url').value, 'tailscale'));
  $('btn-ts-funnel').addEventListener('click', async () => {
    if ((state.tunnel?.provider === 'tailscale' && state.tunnel?.running) || state.tailscale?.funnelActive) {
      state.tunnel = await window.sdr.stopTunnel('tailscale');
      const fresh = await window.sdr.getState();
      Object.assign(state, fresh);
      renderStatus();
      toast('Tailscale Funnel disabled');
      return;
    }
    try {
      state.tunnel = await window.sdr.startTunnel('tailscale');
      const fresh = await window.sdr.getState();
      Object.assign(state, fresh);
      renderStatus();
      toast(state.tunnel.state === 'READY' ? 'Tailscale Funnel READY!' : `Tailscale state: ${getStateMeta(state.tunnel.state).label}`);
    } catch (err) {
      state.tailscale = await window.sdr.getTailscaleInfo();
      renderStatus();
      toast(err.message);
    }
  });

  // Cloudflare Named Tunnel Management actions
  $('btn-cfn-install').addEventListener('click', async () => {
    try {
      toast('Installing & verifying cloudflared...');
      await window.sdr.installCloudflared();
      const fresh = await window.sdr.getState();
      Object.assign(state, fresh);
      renderStatus();
      toast('cloudflared installed!');
    } catch (err) {
      toast(`Install failed: ${err.message}`);
    }
  });
  $('btn-cfn-login').addEventListener('click', async () => {
    try {
      await window.sdr.loginCloudflareNamed();
      state.cloudflareNamed = await window.sdr.getCloudflareNamedInfo();
      renderStatus();
      toast('Cloudflare login launched');
    } catch (err) {
      toast(err.message);
    }
  });
  $('btn-cfn-configure').addEventListener('click', async () => {
    try {
      const tunnelName = $('input-cfn-name').value.trim();
      const hostname = $('input-cfn-host').value.trim();
      await window.sdr.configureCloudflareNamed({ tunnelName, hostname });
      const fresh = await window.sdr.getState();
      Object.assign(state, fresh);
      renderStatus();
      toast('Named Tunnel & DNS saved!');
    } catch (err) {
      toast(err.message);
    }
  });
  $('btn-cfn-start').addEventListener('click', async () => {
    try {
      toast('Starting Cloudflare Named Tunnel...');
      state.tunnel = await window.sdr.startTunnel('cloudflare_named');
      const fresh = await window.sdr.getState();
      Object.assign(state, fresh);
      renderStatus();
      toast(state.tunnel.state === 'READY' ? 'Named Tunnel READY!' : `Named Tunnel state: ${getStateMeta(state.tunnel.state).label}`);
    } catch (err) {
      toast(err.message);
    }
  });
  $('btn-cfn-stop').addEventListener('click', async () => {
    state.tunnel = await window.sdr.stopTunnel('cloudflare_named');
    const fresh = await window.sdr.getState();
    Object.assign(state, fresh);
    renderStatus();
    toast('Named Tunnel stopped');
  });
  $('btn-cfn-test').addEventListener('click', () => runEndpointTest($('input-cfn-url').value, 'cloudflare_named'));

  // Settings & Permissions
  $('chk-require-auth').addEventListener('change', async (e) => {
    try {
      state.config = await window.sdr.updateConfig({ requireAuth: e.target.checked });
      renderStatus();
    } catch (err) {
      e.target.checked = !e.target.checked;
      toast(err.message);
    }
  });
  $('chk-sandbox').addEventListener('change', async (e) => {
    state.config = await window.sdr.updateConfig({ sandboxEnabled: e.target.checked });
  });
  if ($('chk-auto-reconnect')) {
    $('chk-auto-reconnect').addEventListener('change', async (e) => {
      state.config = await window.sdr.updateConfig({ autoReconnectTunnel: e.target.checked });
      toast(`Auto-reconnect: ${e.target.checked ? 'Enabled' : 'Disabled'}`);
    });
  }
  $('btn-add-root').addEventListener('click', async () => {
    state.config = await window.sdr.addAllowedRoot();
    renderPermissions();
  });

  // Logs & Inspector
  $('btn-clear-calls').addEventListener('click', () => window.sdr.clearToolCalls());
  $('btn-clear-logs').addEventListener('click', () => window.sdr.clearLogs());
  $('btn-copy-logs').addEventListener('click', async () => {
    const txt = state.logs.map((l) => `[${l.ts}] ${l.level} [${l.source}] ${l.message}`).join('\n');
    await window.sdr.copyText(txt);
    toast('Logs copied!');
  });
  $('log-filter').addEventListener('change', renderLogs);

  $('btn-recheck-prereqs').addEventListener('click', async () => {
    const fresh = await window.sdr.getState();
    Object.assign(state, fresh);
    renderPrereqs();
    renderStatus();
    toast('Status refreshed');
  });
}

function wireEvents() {
  window.sdr.onEvent('event:log', (entry) => {
    state.logs.push(entry);
    if (state.logs.length > 800) state.logs.shift();
    renderLogs();
  });
  window.sdr.onEvent('event:logs_cleared', () => {
    state.logs = [];
    renderLogs();
  });
  window.sdr.onEvent('event:tool_call', (entry) => {
    state.toolCalls.unshift(entry);
    if (state.toolCalls.length > 300) state.toolCalls.pop();
    renderToolCalls();
  });
  window.sdr.onEvent('event:tool_calls_cleared', () => {
    state.toolCalls = [];
    renderToolCalls();
  });
  window.sdr.onEvent('event:stats', (s) => {
    state.stats = s;
    renderStats();
  });
  window.sdr.onEvent('event:server_status', (s) => {
    state.server = s;
    renderStatus();
  });
  window.sdr.onEvent('event:tunnel_status', (s) => {
    state.tunnel = s;
    if (Array.isArray(s?.prereqs)) {
      state.prereqs = s.prereqs;
      renderPrereqs();
    }
    renderStatus();
  });
  window.sdr.onEvent('event:prereq_progress', (p) => {
    if (p.id === 'cloudflared') {
      if ($('cf-progress-wrap')) {
        $('cf-progress-wrap').classList.remove('hidden');
        $('cf-progress-fill').style.width = `${p.percent || 0}%`;
        $('cf-progress-text').textContent = `${p.percent || 0}% — ${p.status || ''}`;
      }
      if ($('wiz-cf-progress-wrap')) {
        $('wiz-cf-progress-wrap').classList.remove('hidden');
        $('wiz-cf-progress-fill').style.width = `${p.percent || 0}%`;
        $('wiz-cf-progress-text').textContent = `${p.percent || 0}% — ${p.status || ''}`;
      }
    }
  });
  window.sdr.onEvent('event:update_progress', (u) => {
    state.update = u;
    renderUpdateStatus();
  });
}

/* ---------- PERSISTENT HISTORY & RECOVERY ---------- */
function getHistoryFilters() {
  return {
    runId: $('hist-run-filter')?.value || undefined,
    status: $('hist-status-filter')?.value || 'ALL',
    toolName: $('hist-tool-filter')?.value.trim() || undefined,
    dateFrom: $('hist-date-from')?.value || undefined,
    dateTo: $('hist-date-to')?.value || undefined,
    limit: 200,
    order: 'DESC',
  };
}

function statusPillClass(st) {
  if (st === 'SUCCESS') return 'online';
  if (st === 'INTERRUPTED' || st === 'RUNNING' || st === 'PENDING' || st === 'UNKNOWN') return 'missing';
  return 'offline';
}

function renderHistoryOverview() {
  const ov = state.historyOverview;
  if (!ov) return;
  $('hist-active-run').textContent = ov.activeRunId || '—';
  $('hist-total-runs').textContent = ov.totalRuns ?? 0;
  $('hist-int-ops').textContent = ov.interruptedOps ?? 0;
  $('nav-int-count').textContent = ov.interruptedOps ?? 0;
  $('hist-integrity').textContent = ov.integrity?.ok ? 'OK' : 'CHECK';
  $('hist-recovery-alert').classList.toggle('hidden', !(ov.interruptedOps > 0));
}

function renderHistoryRuns() {
  const sel = $('hist-run-filter');
  const prev = sel.value;
  sel.innerHTML =
    '<option value="">All Runs</option>' +
    (state.historyRuns || [])
      .map(
        (r) =>
          `<option value="${escapeHtml(r.run_id)}">${escapeHtml(r.run_id)} · ${escapeHtml(r.status)} (${r.total_calls} calls)</option>`
      )
      .join('');
  if (prev && Array.from(sel.options).some((o) => o.value === prev)) sel.value = prev;
}

function renderHistoryCalls() {
  const wrap = $('hist-table-wrap');
  const rows = state.historyCalls || [];
  if (!rows.length) {
    wrap.innerHTML = '<div class="empty-state">No persistent tool calls match the current filter.</div>';
    return;
  }
  wrap.innerHTML = rows
    .map((r) => {
      const cls = statusPillClass(r.status);
      const t = new Date(r.started_at).toLocaleString();
      return `
        <div class="hist-item">
          <div class="hist-item-top">
            <span class="call-tool">${escapeHtml(r.tool_name)}</span>
            <div class="hist-item-meta">
              <span>${escapeHtml(r.run_id)}</span>
              <span class="pill ${cls}">${escapeHtml(r.status)}</span>
              <span>${r.duration_ms ?? 0} ms</span>
              <span>${escapeHtml(t)}</span>
              <button class="btn secondary sm" data-hist-detail="${escapeHtml(r.tool_call_id)}">Details</button>
            </div>
          </div>
          <div id="hist-det-${escapeHtml(r.tool_call_id)}" class="hist-detail hidden"></div>
        </div>
      `;
    })
    .join('');

  wrap.querySelectorAll('[data-hist-detail]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.histDetail;
      const box = $(`hist-det-${id}`);
      if (!box) return;
      if (!box.classList.contains('hidden')) {
        box.classList.add('hidden');
        return;
      }
      const det = await window.sdr.historyGetToolCallDetail(id);
      if (!det) {
        box.textContent = 'Record not found.';
      } else {
        const lines = [
          `tool_call_id: ${det.call.tool_call_id}`,
          `mcp_session_id: ${det.call.mcp_session_id || '(none / stateless)'}`,
          `permission: ${det.call.permission_decision}`,
          `args: ${det.call.args_sanitized || '{}'}`,
          det.call.result_preview ? `result: ${det.call.result_preview}` : '',
          det.call.error_text ? `error: ${det.call.error_text}` : '',
          '',
          'events:',
          ...(det.events || []).map((e) => `  [${e.created_at}] ${e.event_type}: ${e.message || ''}`),
        ].filter((l) => l !== undefined);
        box.textContent = lines.join('\n');
      }
      box.classList.remove('hidden');
    });
  });
}

async function refreshHistory() {
  try {
    const [ov, runs, calls] = await Promise.all([
      window.sdr.historyOverview(),
      window.sdr.historyListRuns(40),
      window.sdr.historyGetToolCalls(getHistoryFilters()),
    ]);
    state.historyOverview = ov;
    state.historyRuns = runs;
    state.historyCalls = calls;
    renderHistoryOverview();
    renderHistoryRuns();
    renderHistoryCalls();
  } catch (err) {
    $('hist-action-msg').textContent = `History load error: ${err.message}`;
  }
}

function wireHistoryUi() {
  $('btn-hist-refresh').addEventListener('click', refreshHistory);
  ['hist-run-filter', 'hist-status-filter', 'hist-date-from', 'hist-date-to'].forEach((id) => {
    $(id).addEventListener('change', refreshHistory);
  });
  $('hist-tool-filter').addEventListener('input', refreshHistory);

  const showBrief = async () => {
    const runId = $('hist-run-filter').value || null;
    const res = await window.sdr.historyGenerateBrief(runId);
    $('hist-brief-text').value = res.brief || '';
    $('hist-brief-card').classList.remove('hidden');
    $('hist-action-msg').textContent = `Generated recovery brief for ${res.runId || 'latest'}.`;
  };
  $('btn-hist-brief-alert').addEventListener('click', showBrief);
  $('btn-close-brief').addEventListener('click', () => $('hist-brief-card').classList.add('hidden'));

  $('btn-export-csv').addEventListener('click', async () => {
    const res = await window.sdr.historyExportCsv(getHistoryFilters());
    $('hist-action-msg').textContent = `Exported CSV (${res.rowCount} rows): ${res.filePath}`;
    toast('CSV exported!');
  });
  $('btn-export-md').addEventListener('click', async () => {
    const f = getHistoryFilters();
    const res = await window.sdr.historyExportMarkdown({ runId: f.runId || null, filters: f });
    $('hist-action-msg').textContent = `Exported Markdown (${res.rowCount} rows): ${res.filePath}`;
    toast('Markdown exported!');
  });
  $('btn-export-full').addEventListener('click', async () => {
    const f = getHistoryFilters();
    const targetRun = f.runId || state.historyOverview?.activeRunId || null;
    const [csvRes, mdRes] = await Promise.all([
      window.sdr.historyExportCsv({ runId: targetRun || undefined }),
      window.sdr.historyExportMarkdown({ runId: targetRun, filters: {} }),
    ]);
    $('hist-action-msg').textContent = `Exported session: ${csvRes.fileName} & ${mdRes.fileName}`;
    toast('Full session exported!');
  });
  $('btn-export-brief').addEventListener('click', async () => {
    const runId = $('hist-run-filter').value || null;
    const res = await window.sdr.historyExportBrief(runId);
    $('hist-brief-text').value = res.brief || '';
    $('hist-brief-card').classList.remove('hidden');
    $('hist-action-msg').textContent = `Saved recovery brief: ${res.filePath}`;
    toast('Recovery brief exported!');
  });
  $('btn-hist-integrity').addEventListener('click', async () => {
    const res = await window.sdr.historyCheckIntegrity();
    $('hist-integrity').textContent = res.ok ? 'OK' : 'ISSUE';
    $('hist-action-msg').textContent = `PRAGMA integrity_check: ${res.result}`;
    toast(res.ok ? 'DB Integrity OK' : 'DB Integrity Warning!');
  });
  $('btn-hist-backup').addEventListener('click', async () => {
    const res = await window.sdr.historyCreateBackup();
    $('hist-action-msg').textContent = `Backup saved (${Math.round(res.bytes / 1024)} KB): ${res.filePath}`;
    toast('SQLite backup created!');
  });
  $('btn-hist-open-dir').addEventListener('click', () => window.sdr.historyOpenExportsDir());
  $('btn-hist-delete-run').addEventListener('click', async () => {
    const runId = $('hist-run-filter').value;
    if (!runId) {
      toast('Select a run first');
      return;
    }
    if (!window.confirm(`Permanently delete run "${runId}" and all its tool calls from SQLite?`)) {
      return;
    }
    await window.sdr.historyDeleteRun(runId);
    $('hist-run-filter').value = '';
    toast(`Deleted ${runId}`);
    refreshHistory();
  });
  $('btn-hist-clear-all').addEventListener('click', async () => {
    if (!window.confirm('Permanently delete ALL runs, tool calls, events, and recovery notes from SQLite? This cannot be undone.')) {
      return;
    }
    await window.sdr.historyClearAll();
    $('hist-run-filter').value = '';
    $('hist-brief-card').classList.add('hidden');
    toast('Persistent history cleared');
    refreshHistory();
  });
}

/* ---------- OAUTH 2.1 CONTROLS & CLOUD LLM PLATFORM SETUP WIZARDS ---------- */
function getPlatformPillClass(statusLabel) {
  if (statusLabel === 'Connected' || statusLabel === 'Ready to Connect') return 'online';
  if (statusLabel === 'Validation Failed') return 'danger';
  if (
    statusLabel === 'Configuration Required' ||
    statusLabel === 'Authentication Required' ||
    statusLabel === 'Testing Connection' ||
    statusLabel === 'Retry Available'
  ) {
    return 'missing';
  }
  return 'offline';
}

function getActiveMcpEndpointForPlatform() {
  return (
    (state.tunnel?.running && state.tunnel?.mcpUrl) ||
    state.tailscale?.mcpUrl ||
    state.config?.permanentMcpUrl ||
    state.cloudflareNamed?.mcpUrl ||
    state.server?.localUrl ||
    'http://127.0.0.1:8787/mcp'
  );
}

function renderOAuthPanel() {
  if (!$('select-auth-mode')) return;
  const authMode = state.config?.authMode || 'hybrid';
  $('select-auth-mode').value = authMode;

  const modePill = $('oauth-mode-pill');
  if (modePill) {
    if (!state.config?.requireAuth) {
      modePill.className = 'pill danger';
      modePill.textContent = 'Auth Disabled (Unsafe on Public Tunnel)';
    } else if (authMode === 'oauth_only') {
      modePill.className = 'pill online';
      modePill.textContent = 'OAuth 2.1 Only (Strict)';
    } else if (authMode === 'static_bearer') {
      modePill.className = 'pill missing';
      modePill.textContent = 'Static Bearer Only (ChatGPT/Gemini OAuth Disabled)';
    } else {
      modePill.className = 'pill online';
      modePill.textContent = 'OAuth 2.1 + Bearer Ready';
    }
  }

  if ($('input-owner-code')) {
    if (state.ownerCodeRevealed && state.ephemeralOwnerCode) {
      $('input-owner-code').type = 'text';
      $('input-owner-code').value = state.ephemeralOwnerCode;
      $('btn-reveal-owner-code').textContent = 'Hide';
      if ($('owner-code-warn')) $('owner-code-warn').classList.remove('hidden');
    } else {
      $('input-owner-code').type = 'password';
      $('input-owner-code').value = '••••••••••••••••';
      $('btn-reveal-owner-code').textContent = 'Reveal';
      if ($('owner-code-warn')) $('owner-code-warn').classList.add('hidden');
    }
  }

  const summary = state.oauth || { clients: [], activeAccessTokens: 0, activeRefreshTokens: 0 };
  const clients = Array.isArray(summary.clients) ? summary.clients : [];
  if ($('oauth-client-count')) $('oauth-client-count').textContent = String(clients.length);
  if ($('oauth-token-count')) {
    $('oauth-token-count').textContent = `${summary.activeAccessTokens || 0} active access token(s) · ${summary.activeRefreshTokens || 0} refresh token(s)`;
  }
  const wrap = $('oauth-clients-list');
  if (!wrap) return;
  if (!clients.length) {
    wrap.innerHTML =
      '<div class="subtitle">No OAuth 2.1 clients registered yet. Clients register automatically via DCR when connecting from ChatGPT, Gemini, or Claude.</div>';
    return;
  }
  wrap.innerHTML = clients
    .map(
      (c) => `
      <div class="oauth-client-row">
        <div>
          <b>${escapeHtml(c.clientName || 'OAuth Client')}</b>
          <span class="subtitle">(${escapeHtml(c.clientId || '')}) · ${escapeHtml((c.redirectUris || [])[0] || '')}</span>
        </div>
        <button type="button" class="btn danger sm" data-revoke-client="${escapeHtml(c.clientId || '')}" ${c.clientId ? '' : 'disabled'}>Revoke</button>
      </div>`
    )
    .join('');

  wrap.querySelectorAll('[data-revoke-client]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const cid = String(btn.dataset.revokeClient || '').trim();
      if (!cid || cid === 'undefined' || cid === 'null') {
        toast('Cannot revoke: missing OAuth client ID');
        return;
      }
      const res = await window.sdr.oauthRevokeClient(cid);
      if (res && res.ok === false) {
        toast(`Revoke failed: ${res.error || 'client not found'}`);
        return;
      }
      state.oauth = res.summary || (await window.sdr.oauthSummary());
      renderOAuthPanel();
      toast('OAuth client revoked');
    });
  });
}

function renderPlatformCards() {
  const conns = state.config?.platformConnections || {};
  const hasPublicHttps = Boolean(state.tunnel?.running && /^https:\/\//i.test(state.tunnel?.mcpUrl || ''));
  const authMode = state.config?.authMode || 'hybrid';

  ['chatgpt', 'gemini', 'claude'].forEach((p) => {
    const saved = conns[p] || {};
    let statusLabel = saved.status || 'Not Configured';
    if (statusLabel === 'Not Configured' && hasPublicHttps) {
      if ((p === 'chatgpt' || p === 'gemini') && authMode === 'static_bearer') {
        statusLabel = 'Authentication Required';
      } else {
        statusLabel = 'Ready to Connect';
      }
    }
    const pill = $(`plat-status-${p}`);
    if (pill) {
      pill.className = `pill ${getPlatformPillClass(statusLabel)}`;
      pill.textContent = statusLabel;
    }
    const meta = $(`plat-meta-${p}`);
    if (meta) {
      meta.textContent = saved.lastTestedAt
        ? `Tested ${new Date(saved.lastTestedAt).toLocaleTimeString()} · ${saved.toolsCount || 0} tools`
        : hasPublicHttps
          ? 'Public HTTPS active'
          : 'Start a persistent HTTPS tunnel first';
    }
  });
}

function buildPlatformWizardHtml(platform) {
  if (platform === 'chatgpt') {
    return `
      <div class="info-strip">
        <b>Authentication Compatibility:</b> ChatGPT custom MCP connectors support <b>OAuth 2.1 + PKCE</b> or <b>No authentication</b> — ChatGPT does <b>not</b> expose a direct Static Bearer Token field in its connector UI. Super-Desktop-Remote v1.6.0 includes a full built-in OAuth 2.1 + PKCE + Dynamic Client Registration server so ChatGPT connects securely. <b>Never select "No authentication" on a public tunnel to bypass OAuth.</b>
      </div>
      <div class="cf-step-box">
        <div class="card-head">
          <h4>Step-by-Step ChatGPT Custom MCP Setup</h4>
          <button type="button" class="btn secondary sm" id="pw-btn-chatgpt-video">ChatGPT — Setup Video</button>
        </div>
        <ol class="guide-list">
          <li>Ensure a <b>persistent HTTPS tunnel</b> is active (Tailscale Funnel or Cloudflare Named Tunnel) and Authentication Mode is set to <b>Hybrid</b> or <b>OAuth 2.1 Only</b>.</li>
          <li>In ChatGPT web (Business, Enterprise, or Edu workspace with <i>Create plugins with MCPs</i> permission), open <b>Settings → Plugins</b> (or <b>Plugins → + → Add custom MCP server</b>).</li>
          <li>Paste your active <b>HTTPS MCP Endpoint URL</b> shown above (ending in <code>/mcp</code>).</li>
          <li>Select <b>OAuth</b> as the authentication method. ChatGPT automatically discovers <code>/.well-known/oauth-protected-resource</code>, registers via DCR (<code>/oauth/register</code>), and opens your local consent screen.</li>
          <li>On the Super-Desktop-Remote OAuth consent page, paste your <b>Local PC Owner Approval Code</b> (click <b>Copy Owner Code</b> below) and click <b>Approve &amp; Authorize</b>.</li>
          <li>Return to ChatGPT, confirm tools appear (e.g., <code>get_system_stats</code>), and test a read-only call.</li>
        </ol>
        <div class="row-gap" style="margin-top:10px;">
          <button type="button" class="btn secondary sm" id="pw-copy-owner-code">Copy Owner Approval Code</button>
        </div>
      </div>
      <div class="cf-step-box">
        <h4>Troubleshooting (ChatGPT)</h4>
        <ul class="guide-list">
          <li><b>401 Unauthorized:</b> Verify Authentication Mode is <b>Hybrid</b> or <b>OAuth 2.1 Only</b>, and re-authorize if you revoked OAuth tokens.</li>
          <li><b>DCR / Discovery Error:</b> Run <b>Connection &amp; Tools Test</b> below and confirm <code>OAuth 2.1 Metadata: OK</code> and <code>DCR: OK</code> over public HTTPS.</li>
        </ul>
      </div>
    `;
  }

  if (platform === 'gemini') {
    return `
      <div class="cf-warning-strip">
        <b>Google Gemini Eligibility &amp; Developer Mode Notice:</b> Consumer Custom Connected Apps in the Gemini web app currently require: <b>18+</b>, located in the <b>United States</b>, a <b>personal Google Account</b> (not Workspace/school), <b>Gemini Apps Activity ON</b>, and <b>English UI</b> (added on web at <code>gemini.google.com</code>, usable on web &amp; mobile). <b>Gemini Developer Mode</b> is for debugging, schema inspection, and testing custom apps — it does <b>not</b> bypass geographic or account eligibility restrictions. For programmatic access outside consumer Connected Apps, use the <b>Gemini API</b> with an MCP client bridge.
      </div>
      <div class="cf-step-box">
        <h4>Step-by-Step Google Gemini Custom Connected App Setup</h4>
        <ol class="guide-list">
          <li>Ensure a <b>persistent HTTPS tunnel</b> is active (Tailscale Funnel or Cloudflare Named Tunnel) and Authentication Mode is set to <b>Hybrid</b> or <b>OAuth 2.1 Only</b>.</li>
          <li>Open <b>gemini.google.com</b> on desktop web → <b>Settings → Connected Apps → Custom apps → Add a custom app</b> (or <b>Customize → Connectors → + Custom</b>).</li>
          <li>Enter a name (e.g., <code>Super-Desktop-Remote</code>) and paste your active <b>HTTPS MCP Endpoint URL</b> (ending in <code>/mcp</code>).</li>
          <li><b>OAuth 2.1 + DCR (Automatic):</b> Gemini discovers <code>/.well-known/oauth-authorization-server</code> and uses Dynamic Client Registration (<code>/oauth/register</code>) with Google redirect domains (<code>*.googleusercontent.com</code>).</li>
          <li>When prompted on your Super-Desktop-Remote OAuth consent screen, paste your <b>Local PC Owner Approval Code</b> and click <b>Approve &amp; Authorize</b>.</li>
          <li><b>Manual OAuth Fallback:</b> If your Gemini UI shows <i>Advanced features → Show more</i> asking for Client ID/Secret, register a client via <code>POST /oauth/register</code> or use OAuth 2.1 DCR discovery directly.</li>
        </ol>
        <div class="row-gap" style="margin-top:10px;">
          <button type="button" class="btn secondary sm" id="pw-copy-owner-code">Copy Owner Approval Code</button>
        </div>
      </div>
      <div class="cf-step-box">
        <h4>Troubleshooting (Google Gemini)</h4>
        <ul class="guide-list">
          <li><b>Custom Apps Option Missing:</b> Check US/18+/personal Google Account/English UI/Gemini Apps Activity requirements above (Developer Mode will not unlock regional availability).</li>
        </ul>
      </div>
    `;
  }

  return `
    <div class="info-strip">
      <b>Authentication Compatibility:</b> Claude Custom Remote MCP Connectors support <b>both</b> built-in <b>OAuth 2.1 + PKCE + DCR</b> and <b>API Key</b> authentication (<code>Send as: Authorization: Bearer</code>, where Claude automatically prepends <code>Bearer </code>). Never use "No sign-in" on a public tunnel.
    </div>
    <div class="cf-step-box">
      <h4>Step-by-Step Claude Custom Connector Setup</h4>
      <ol class="guide-list">
        <li>Ensure a <b>persistent HTTPS tunnel</b> is active (Tailscale Funnel or Cloudflare Named Tunnel).</li>
        <li><b>Claude Pro / Max (Individual):</b> Open Claude → <b>Connectors → + Add → Add custom connector</b>.</li>
        <li><b>Claude Team / Enterprise:</b> Open <b>Organization settings → Connectors → Add → Custom → Web</b>.</li>
        <li>Paste your active <b>HTTPS MCP Endpoint URL</b> shown above (ending in <code>/mcp</code>).</li>
        <li><b>Method 1 — OAuth 2.1 (Recommended):</b> Choose <b>OAuth</b>, let Claude discover OAuth 2.1 + DCR automatically, and approve with your <b>Local PC Owner Approval Code</b>.</li>
        <li><b>Method 2 — API Key (Static Bearer):</b> Choose <b>API key</b>, click <b>Copy Bearer Credential</b> below, paste the raw token, and select <b>Send as → <code>Authorization: Bearer</code></b> (Claude prepends <code>Bearer </code> automatically).</li>
      </ol>
      <div class="row-gap" style="margin-top:10px;">
        <button type="button" class="btn secondary sm" id="pw-copy-owner-code">Copy Owner Approval Code</button>
        <button type="button" class="btn secondary sm" id="pw-copy-bearer">Copy Bearer Credential</button>
      </div>
    </div>
    <div class="cf-step-box">
      <h4>Troubleshooting (Claude)</h4>
      <ul class="guide-list">
        <li><b>401 with API Key:</b> Ensure Authentication Mode is <b>Hybrid</b> or <b>Static Bearer Only</b>, and verify you did not paste the word <code>Bearer</code> twice (Claude adds it automatically).</li>
        <li><b>Rotated Token:</b> If you clicked <b>Rotate Token</b>, update your Claude connector API key with the newly copied credential.</li>
      </ul>
    </div>
  `;
}

function openPlatformWizard(platform) {
  const metaMap = {
    chatgpt: {
      title: 'ChatGPT — Custom MCP Setup Wizard',
      subtitle: 'Connect Super-Desktop-Remote to ChatGPT using OAuth 2.1 + PKCE + DCR.',
      authBadge: 'OAuth 2.1 + PKCE + DCR Required',
    },
    gemini: {
      title: 'Google Gemini — Custom MCP Setup Wizard',
      subtitle: 'Connect Super-Desktop-Remote to Gemini Custom Connected Apps & Developer Mode.',
      authBadge: 'OAuth 2.1 + PKCE + DCR · Manual Fallback',
    },
    claude: {
      title: 'Claude — Custom MCP Setup Wizard',
      subtitle: 'Connect Super-Desktop-Remote to Claude via OAuth 2.1 or API Key Bearer.',
      authBadge: 'OAuth 2.1 + PKCE or API Key Bearer',
    },
  };
  const info = metaMap[platform] || metaMap.chatgpt;
  state.activePlatformWizard = platform;

  $('pw-title').textContent = info.title;
  $('pw-subtitle').textContent = info.subtitle;
  $('pw-auth-badge').textContent = info.authBadge;

  const ep = getActiveMcpEndpointForPlatform();
  $('pw-endpoint-url').value = ep;
  const isHttps = /^https:\/\//i.test(ep);
  $('pw-endpoint-note').textContent = isHttps
    ? 'Persistent HTTPS tunnel active — ready for cloud platform setup.'
    : 'Currently showing local loopback URL. Activate Tailscale Funnel or Cloudflare Named Tunnel in Tunnel Management first.';

  const savedStatus = state.config?.platformConnections?.[platform]?.status || (isHttps ? 'Ready to Connect' : 'Configuration Required');
  $('pw-status-pill').className = `pill ${getPlatformPillClass(savedStatus)}`;
  $('pw-status-pill').textContent = savedStatus;

  $('pw-dynamic-content').innerHTML = buildPlatformWizardHtml(platform);

  const videoBtn = $('pw-btn-chatgpt-video');
  if (videoBtn) {
    videoBtn.addEventListener('click', () => {
      window.sdr.openExternal('https://www.youtube.com/watch?v=3t7ezOTAfwg');
    });
  }
  const copyOwnerBtn = $('pw-copy-owner-code');
  if (copyOwnerBtn) {
    copyOwnerBtn.addEventListener('click', async () => {
      await window.sdr.copyOwnerCode();
      toast('OAuth Owner Approval Code copied');
    });
  }
  const copyBearerBtn = $('pw-copy-bearer');
  if (copyBearerBtn) {
    copyBearerBtn.addEventListener('click', async () => {
      await window.sdr.copyToken();
      toast('Bearer credential copied (paste directly into Claude API Key)');
    });
  }

  ['pw-chk-health', 'pw-chk-oauth', 'pw-chk-dcr', 'pw-chk-init', 'pw-chk-tools'].forEach((id) => {
    const el = $(id);
    if (el) el.className = 'val-chip';
  });
  $('pw-chk-health').textContent = '/health: —';
  $('pw-chk-oauth').textContent = 'OAuth 2.1 Metadata: —';
  $('pw-chk-dcr').textContent = 'DCR: —';
  $('pw-chk-init').textContent = 'initialize: —';
  $('pw-chk-tools').textContent = 'tools/list: —';
  $('pw-test-msg').textContent = 'Click "Run Connection & Tools Test" to verify endpoint reachability, OAuth 2.1 discovery, and MCP tools.';

  $('platform-wizard-modal').classList.remove('hidden');
}

function closePlatformWizard() {
  state.activePlatformWizard = null;
  $('platform-wizard-modal').classList.add('hidden');
  renderPlatformCards();
}

async function runPlatformWizardTest() {
  const platform = state.activePlatformWizard;
  if (!platform) return;
  $('pw-status-pill').className = 'pill missing';
  $('pw-status-pill').textContent = 'Testing Connection';
  $('pw-test-msg').textContent = 'Running /health, OAuth 2.1 metadata discovery, initialize, tools/list, and sample tool check...';

  try {
    const res = await window.sdr.testPlatformConnection(platform);
    const oauthOk = res.oauthProtectedResourceOk && res.oauthServerMetadataOk;
    $('pw-chk-health').className = `val-chip ${res.healthOk ? 'ok' : 'fail'}`;
    $('pw-chk-health').textContent = `/health: ${res.healthOk ? 'OK' : 'FAIL'}`;
    $('pw-chk-oauth').className = `val-chip ${oauthOk ? 'ok' : 'fail'}`;
    $('pw-chk-oauth').textContent = `OAuth 2.1 Metadata: ${oauthOk ? 'OK' : 'FAIL'}`;
    $('pw-chk-dcr').className = `val-chip ${res.dcrSupported ? 'ok' : 'fail'}`;
    $('pw-chk-dcr').textContent = `DCR: ${res.dcrSupported ? 'OK' : 'FAIL'}`;
    $('pw-chk-init').className = `val-chip ${res.initializeOk ? 'ok' : 'fail'}`;
    $('pw-chk-init').textContent = `initialize: ${res.initializeOk ? 'OK' : 'FAIL'}`;
    $('pw-chk-tools').className = `val-chip ${res.toolsListOk ? 'ok' : 'fail'}`;
    $('pw-chk-tools').textContent = `tools/list: ${res.toolsListOk ? `${res.toolsCount} tools` : 'FAIL'}`;

    $('pw-status-pill').className = `pill ${getPlatformPillClass(res.status)}`;
    $('pw-status-pill').textContent = res.status;
    $('pw-test-msg').textContent = res.error
      ? `${res.status}: ${res.error}`
      : `${res.status} — Endpoint ${res.endpoint} verified (${res.toolsCount} MCP tools discovered). Complete authorization inside ${platform.toUpperCase()} to finish connecting.`;

    const fresh = await window.sdr.getState();
    Object.assign(state, fresh);
    renderPlatformCards();
    renderReadinessMatrix();
  } catch (err) {
    $('pw-status-pill').className = 'pill danger';
    $('pw-status-pill').textContent = 'Validation Failed';
    $('pw-test-msg').textContent = `Test failed: ${err.message}`;
  }
}

(async function init() {
  wireUi();
  wireHistoryUi();
  wireEvents();
  const initial = await window.sdr.getState();
  Object.assign(state, initial);
  const pref = state.config?.preferredProvider;
  selectProviderCard(pref === 'cloudflare_named' ? 'cloudflare_named' : 'tailscale');
  renderStats();
  renderToolCalls();
  renderPermissions();
  renderLogs();
  renderPrereqs();
  renderHistoryOverview();
  refreshHistory();

  if (!state.config?.setupComplete) {
    openWizard();
  }
})();

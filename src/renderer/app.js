const state = {
  version: '1.4.0',
  config: null,
  server: null,
  tunnel: null,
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
  wizardSelectedMode: null, // ALWAYS null initially on Screen 1 (no preselection)
  wizardScreen: 'select',   // 'select' | 'flow'
  wizardPoll: null,
};

function getStateMeta(st) {
  switch (st) {
    case 'READY':
      return { label: 'READY (Validated)', pill: 'online', box: 'ok', icon: '✓', isReady: true };
    case 'FAILED':
      return { label: 'FAILED', pill: 'danger', box: 'err', icon: '✕', isReady: false };
    case 'NOT_INSTALLED':
      return { label: 'NOT INSTALLED', pill: 'missing', box: 'warn', icon: '!', isReady: false };
    case 'INSTALLED':
      return { label: 'INSTALLED (Not Active)', pill: 'offline', box: 'warn', icon: '…', isReady: false };
    case 'AUTHENTICATION_REQUIRED':
      return { label: 'AUTH REQUIRED', pill: 'missing', box: 'warn', icon: '!', isReady: false };
    case 'AUTHENTICATING':
      return { label: 'AUTHENTICATING...', pill: 'missing', box: 'warn', icon: '…', isReady: false };
    case 'AUTHENTICATED':
      return { label: 'AUTHENTICATED (Not Connected)', pill: 'missing', box: 'warn', icon: '!', isReady: false };
    case 'CONNECTING':
      return { label: 'CONNECTING...', pill: 'missing', box: 'warn', icon: '…', isReady: false };
    case 'CONNECTED':
      return { label: 'CONNECTED (Tunnel Inactive)', pill: 'missing', box: 'warn', icon: '!', isReady: false };
    case 'ACTIVATING':
      return { label: 'ACTIVATING...', pill: 'missing', box: 'warn', icon: '…', isReady: false };
    case 'ACTIVE':
      return { label: 'ACTIVE (Unvalidated)', pill: 'missing', box: 'warn', icon: '…', isReady: false };
    case 'VALIDATING':
      return { label: 'VALIDATING MCP...', pill: 'missing', box: 'warn', icon: '…', isReady: false };
    case 'STOPPED':
    default:
      return { label: 'STOPPED', pill: 'offline', box: 'warn', icon: '•', isReady: false };
  }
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
  dashboard: 'Dashboard & Connect',
  inspector: 'Live Tool Calls',
  history: 'History & Recovery',
  permissions: 'Permissions & Sandbox',
  logs: 'Live Logs',
  setup: 'System & Setup',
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
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
}

function selectProviderCard(provider) {
  const valid = ['tailscale', 'cloudflare_named', 'cloudflare_quick'];
  const normalized = provider === 'cloudflare' ? 'cloudflare_quick' : provider;
  state.selectedProvider = valid.includes(normalized) ? normalized : 'tailscale';
  valid.forEach((p) => {
    const card = $(`card-provider-${p}`);
    const panel = $(`panel-${p}`);
    if (card) card.classList.toggle('active', state.selectedProvider === p);
    if (panel) panel.classList.toggle('hidden', state.selectedProvider !== p);
  });
  renderStatus();
}

function selectGuideTab(guide) {
  const target = guide === 'gemini' ? 'gemini' : 'chatgpt';
  document.querySelectorAll('.guide-tab').forEach((b) => {
    b.classList.toggle('active', b.dataset.guide === target);
  });
  $('guide-chatgpt').classList.toggle('active', target === 'chatgpt');
  $('guide-gemini').classList.toggle('active', target === 'gemini');
}

function renderValidation(report, prefix = 'val') {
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

function renderCloudflareHistory() {
  const wrap = $('cf-history-list');
  const activeCf = state.tunnel?.provider === 'cloudflare_quick' && state.tunnel?.running ? state.tunnel.mcpUrl : null;
  const hist = (state.config?.cloudflareHistory || []).filter((u) => u && u !== activeCf);
  if (!hist.length) {
    wrap.innerHTML = '<div class="subtitle">No previous Quick Tunnel URLs recorded yet.</div>';
    return;
  }
  wrap.innerHTML = hist
    .map(
      (u) => `
      <div class="history-row">
        <span>${escapeHtml(u)}</span>
        <span class="pill offline">EXPIRED</span>
      </div>`
    )
    .join('');
}

function renderStatus() {
  const srvOn = !!state.server?.running;
  $('dot-server').className = `dot ${srvOn ? 'online' : 'offline'}`;
  $('txt-server-side').textContent = srvOn ? `MCP :${state.server.port}` : 'MCP Stopped';
  $('btn-toggle-server').textContent = srvOn ? 'Stop Server' : 'Start Server';
  $('btn-toggle-server').className = `btn ${srvOn ? 'danger' : 'primary'}`;

  const tunnel = state.tunnel || {};
  const modes = tunnel.modes || {};
  const tsState = state.tailscale?.state || modes.tailscale?.state || 'NOT_INSTALLED';
  const cfnState = state.cloudflareNamed?.state || modes.cloudflare_named?.state || 'NOT_INSTALLED';
  const cfqState = state.cloudflare?.quickState || modes.cloudflare_quick?.state || 'NOT_INSTALLED';

  const tsMeta = getStateMeta(tsState);
  const cfnMeta = getStateMeta(cfnState);
  const cfqMeta = getStateMeta(cfqState);

  if ($('card-pill-tailscale')) {
    $('card-pill-tailscale').className = `pill ${tsMeta.pill}`;
    $('card-pill-tailscale').textContent = tsMeta.label;
  }
  if ($('card-pill-cloudflare_named')) {
    $('card-pill-cloudflare_named').className = `pill ${cfnMeta.pill}`;
    $('card-pill-cloudflare_named').textContent = cfnMeta.label;
  }
  if ($('card-pill-cloudflare_quick')) {
    $('card-pill-cloudflare_quick').className = `pill ${cfqMeta.pill}`;
    $('card-pill-cloudflare_quick').textContent = cfqMeta.label;
  }

  // Sidebar + active provider pill (GREEN ONLY WHEN STATE === READY)
  const activeProv = tunnel.provider;
  const activeState = tunnel.state || 'STOPPED';
  const activeMeta = getStateMeta(activeState);
  if (activeProv && tunnel.running) {
    $('dot-tunnel').className = `dot ${activeMeta.isReady ? 'online' : 'warn'}`;
    const provNames = {
      tailscale: 'Tailscale Funnel',
      cloudflare_named: 'Cloudflare Named',
      cloudflare_quick: 'Cloudflare Quick',
    };
    $('txt-tunnel-side').textContent = `${provNames[activeProv] || activeProv} (${activeState})`;
    $('active-provider-pill').className = `pill ${activeMeta.pill}`;
    $('active-provider-pill').textContent = `${provNames[activeProv] || activeProv}: ${activeMeta.label}`;
  } else {
    $('dot-tunnel').className = 'dot offline';
    $('txt-tunnel-side').textContent = 'Remote Tunnel Offline';
    $('active-provider-pill').className = 'pill offline';
    $('active-provider-pill').textContent = 'No Active Tunnel';
  }

  // Option A: Tailscale panel
  const isTsRunning = activeProv === 'tailscale' && tunnel.running;
  const pubMcp =
    (activeProv === 'tailscale' ? tunnel.mcpUrl : null) ||
    state.tailscale?.mcpUrl ||
    state.config?.permanentMcpUrl ||
    '';
  $('tunnel-pill').className = `pill ${tsMeta.pill}`;
  $('tunnel-pill').textContent = tsMeta.label;
  $('btn-ts-funnel').textContent = isTsRunning || state.tailscale?.funnelActive ? 'Disable Funnel' : 'Activate Funnel';
  $('input-public-url').value = pubMcp;
  if ($('ts-error-msg')) $('ts-error-msg').textContent = state.tailscale?.lastError || modes.tailscale?.lastError || '';

  // Option B: Cloudflare Named panel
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
  if ($('cfn-error-msg')) $('cfn-error-msg').textContent = state.cloudflareNamed?.lastError || modes.cloudflare_named?.lastError || '';

  // Option C: Cloudflare Quick panel
  const isCfqRunning = activeProv === 'cloudflare_quick' && tunnel.running;
  const cfInstalled = !!state.cloudflare?.installed;
  $('cf-install-pill').className = `pill ${cfInstalled ? 'offline' : 'missing'}`;
  $('cf-install-pill').textContent = cfInstalled ? 'BINARY INSTALLED' : 'NOT INSTALLED';
  $('cf-install-info').textContent = cfInstalled
    ? `Binary ready (${state.cloudflare.version}) — click Start Quick Tunnel to activate & validate.`
    : 'Click "Install cloudflared" to download the official SHA-256 verified binary.';
  $('btn-cf-install').textContent = cfInstalled ? 'Reinstall cloudflared' : 'Install cloudflared';

  $('cf-state-pill').className = `pill ${cfqMeta.pill}`;
  $('cf-state-pill').textContent = cfqMeta.label;
  $('btn-cf-start').classList.toggle('hidden', isCfqRunning);
  $('btn-cf-stop').classList.toggle('hidden', !isCfqRunning);

  const cfMcpUrl = isCfqRunning ? tunnel.mcpUrl || '' : '';
  $('input-cf-url').value = cfMcpUrl;
  renderValidation(modes.cloudflare_quick?.validation || (activeProv === 'cloudflare_quick' ? tunnel.lastValidation : null), 'val');
  renderCloudflareHistory();

  // Common URLs & Snippets
  $('input-local-url').value = state.server?.localUrl || 'http://127.0.0.1:8787/mcp';
  $('input-token').value = state.config?.authToken || '';

  const activeUrl =
    (state.selectedProvider === 'cloudflare_quick' && cfMcpUrl) ||
    (state.selectedProvider === 'cloudflare_named' && cfnUrl) ||
    (state.selectedProvider === 'tailscale' && pubMcp) ||
    tunnel.mcpUrl ||
    state.server?.localUrl ||
    'http://127.0.0.1:8787/mcp';
  const tok = state.config?.authToken || '';
  $('snippet-json').value = JSON.stringify(
    {
      mcpServers: {
        'super-desktop-remote': {
          url: activeUrl,
          headers: state.config?.requireAuth ? { Authorization: `Bearer ${tok}` } : {},
        },
      },
    },
    null,
    2
  );
  const authHeader = state.config?.requireAuth ? ` -H "Authorization: Bearer ${tok}"` : '';
  const healthUrl = activeUrl.replace(/\/mcp$/, '/health');
  $('snippet-curl').value = `curl "${healthUrl}"\n\ncurl -X POST "${activeUrl}" -H "Content-Type: application/json"${authHeader} -d "{\\"jsonrpc\\":\\"2.0\\",\\"id\\":1,\\"method\\":\\"tools/list\\"}"`;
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
  const filter = $('log-filter').value;
  const el = $('log-console');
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
  wrap.innerHTML = state.prereqs
    .map((p) => {
      const pillCls = p.status === 'ready' ? 'online' : 'missing';
      const label = p.status === 'ready' ? 'READY' : p.status === 'signin' ? 'SIGN IN NEEDED' : 'MISSING';
      return `
        <div class="prereq-row">
          <div>
            <div class="toggle-title">${escapeHtml(p.name)} <span class="subtitle">(${escapeHtml(p.version)})</span></div>
            <div class="toggle-desc">${escapeHtml(p.note)}</div>
          </div>
          <span class="pill ${pillCls}">${label}</span>
        </div>
      `;
    })
    .join('');
}

/* ---------- ENDPOINT TEST HELPER ---------- */
async function runEndpointTest(url, provider = null) {
  try {
    toast('Testing MCP endpoint...');
    const report = await window.sdr.testEndpoint({ url: url || undefined, provider });
    if (provider === 'cloudflare_quick') renderValidation(report, 'val');
    if (state.wizardScreen === 'flow') renderValidation(report, 'wiz-val');
    const fresh = await window.sdr.getState();
    Object.assign(state, fresh);
    renderStatus();
    if (state.wizardScreen === 'flow') await updateWizardStatus();
    if (report.ok) {
      toast(`Validated READY! ${report.toolsCount} tools available.`);
    } else {
      toast(`Validation failed: ${report.error || 'check logs'}`);
    }
    return report;
  } catch (err) {
    toast(`Test failed: ${err.message}`);
    return null;
  }
}

/* ---------- MANDATORY THREE-MODE SETUP WIZARD ---------- */
function selectWizardMode(mode) {
  const valid = ['tailscale', 'cloudflare_named', 'cloudflare_quick'];
  state.wizardSelectedMode = valid.includes(mode) ? mode : null;
  valid.forEach((m) => {
    const card = $(`wiz-opt-${m}`);
    if (!card) return;
    const isSel = state.wizardSelectedMode === m;
    card.classList.toggle('active', isSel);
    card.setAttribute('aria-checked', isSel ? 'true' : 'false');
  });
  $('wiz-btn-continue').disabled = !state.wizardSelectedMode;
}

function showWizardScreen(screen) {
  state.wizardScreen = screen === 'flow' ? 'flow' : 'select';
  $('wiz-screen-select').classList.toggle('hidden', state.wizardScreen !== 'select');
  $('wiz-screen-flow').classList.toggle('hidden', state.wizardScreen !== 'flow');
  if (state.wizardScreen === 'flow') {
    ['tailscale', 'cloudflare_named', 'cloudflare_quick'].forEach((m) => {
      const el = $(`wiz-flow-${m}`);
      if (el) el.classList.toggle('hidden', state.wizardSelectedMode !== m);
    });
    const labels = {
      tailscale: 'Option A — Tailscale Funnel (Permanent HTTPS)',
      cloudflare_named: 'Option B — Cloudflare Named Tunnel (Permanent HTTPS)',
      cloudflare_quick: 'Option C — Cloudflare Quick Tunnel (Temporary HTTPS · No Account)',
    };
    $('wiz-header-sub').textContent = labels[state.wizardSelectedMode] || '';
    $('wiz-flow-error').textContent = '';
    updateWizardStatus();
  } else {
    $('wiz-header-sub').textContent = 'Choose one remote tunnel mode to configure and validate your MCP endpoint.';
  }
}

function renderWizardStateBanner(st, desc, errText, validation) {
  const meta = getStateMeta(st);
  const box = $('wiz-state-box');
  box.className = `wizard-check-box ${meta.box}`;
  $('wiz-state-icon').textContent = meta.icon;
  $('wiz-state-title').textContent = meta.isReady
    ? 'Tunnel Validated & READY'
    : `Current State: ${st}`;
  $('wiz-state-pill').className = `pill ${meta.pill}`;
  $('wiz-state-pill').textContent = meta.label;
  $('wiz-state-desc').textContent = desc;
  $('wiz-flow-error').textContent = errText || '';
  renderValidation(validation || null, 'wiz-val');

  // STRICT: Finish enabled ONLY when backend state === READY
  $('wiz-btn-finish').disabled = !meta.isReady;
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
    binPill.textContent = ts.installed ? 'BINARY INSTALLED' : 'NOT INSTALLED';
    $('wiz-ts-bin-desc').textContent = ts.installed
      ? `Tailscale binary detected (${ts.path}). Next: sign in and connect this PC to your Tailnet.`
      : 'Tailscale is not installed yet. Click "Install Tailscale" to launch the Windows installer.';

    const connPill = $('wiz-ts-conn-pill');
    if (ts.connected) {
      connPill.className = 'pill offline';
      connPill.textContent = 'DEVICE CONNECTED';
      $('wiz-ts-conn-desc').textContent = `Connected to Tailnet as ${ts.dnsName}. Next: activate Funnel & validate MCP.`;
    } else if (ts.authenticated) {
      connPill.className = 'pill missing';
      connPill.textContent = 'AUTHENTICATED (DISCONNECTED)';
      $('wiz-ts-conn-desc').textContent = 'Account authenticated, but this Windows device is not connected to Tailnet yet.';
    } else {
      connPill.className = 'pill missing';
      connPill.textContent = 'AUTH REQUIRED';
      $('wiz-ts-conn-desc').textContent = 'Sign in to your Tailscale account and connect this Windows PC.';
    }
    $('wiz-ts-url').value = ts.funnelActive && ts.mcpUrl ? ts.mcpUrl : '';

    const descMap = {
      NOT_INSTALLED: 'Tailscale is not installed. Install it first.',
      INSTALLED: 'Binary installed, but authentication & Tailnet connection are required.',
      AUTHENTICATION_REQUIRED: 'Binary installed. Sign in to your Tailscale account to continue.',
      AUTHENTICATING: 'Waiting for Tailscale browser sign-in to complete...',
      AUTHENTICATED: 'Signed in, but Windows device is disconnected from Tailnet.',
      CONNECTING: 'Connecting Windows device to Tailnet...',
      CONNECTED: 'Connected to Tailnet. Click "Activate & Validate Funnel" to expose and verify MCP.',
      ACTIVATING: 'Activating Tailscale Funnel...',
      ACTIVE: 'Funnel active, awaiting MCP endpoint validation.',
      VALIDATING: 'Validating /health, initialize, and tools/list over HTTPS...',
      READY: `Validated permanent HTTPS endpoint: ${ts.mcpUrl}`,
      FAILED: ts.lastError || 'Tailscale Funnel activation or MCP validation failed.',
      STOPPED: 'Tailscale Funnel is stopped.',
    };
    renderWizardStateBanner(ts.state, descMap[ts.state] || ts.state, ts.lastError, ts.validation);
    return;
  }

  if (mode === 'cloudflare_named') {
    const cfn = await window.sdr.getCloudflareNamedInfo();
    state.cloudflareNamed = cfn;
    renderStatus();

    const binPill = $('wiz-cfn-bin-pill');
    binPill.className = `pill ${cfn.installed ? 'offline' : 'missing'}`;
    binPill.textContent = cfn.installed ? 'BINARY INSTALLED' : 'NOT INSTALLED';
    $('wiz-cfn-bin-desc').textContent = cfn.installed
      ? `cloudflared detected (${cfn.path}). Installing the binary does NOT authenticate Cloudflare.`
      : 'cloudflared is not installed yet. Download the official SHA-256 verified binary.';

    const authPill = $('wiz-cfn-auth-pill');
    authPill.className = `pill ${cfn.authenticated ? 'offline' : 'missing'}`;
    authPill.textContent = cfn.authenticated ? 'AUTHENTICATED' : 'AUTH REQUIRED';
    $('wiz-cfn-auth-desc').textContent = cfn.authenticated
      ? `Cloudflare account authorized (${(cfn.tunnels || []).length} existing tunnel(s) found). Configure name & hostname below.`
      : 'Click "Cloudflare Login" to authorize your Cloudflare zone via browser.';

    if (!$('wiz-cfn-name').value && cfn.tunnelName) $('wiz-cfn-name').value = cfn.tunnelName;
    if (!$('wiz-cfn-host').value && cfn.hostname) $('wiz-cfn-host').value = cfn.hostname;
    $('wiz-cfn-url').value = cfn.mcpUrl || '';

    const descMap = {
      NOT_INSTALLED: 'Download cloudflared first.',
      AUTHENTICATION_REQUIRED: 'Binary installed. Cloudflare account login is required before configuring a Named Tunnel.',
      AUTHENTICATING: 'Waiting for Cloudflare browser login (cloudflared tunnel login)...',
      AUTHENTICATED: 'Authenticated. Enter a Tunnel Name and Hostname, then click "Configure & Route DNS".',
      INSTALLED: 'Named Tunnel configured. Click "Activate & Validate" to start and verify MCP.',
      STOPPED: 'Named Tunnel configured but stopped. Click "Activate & Validate".',
      ACTIVATING: 'Starting Cloudflare Named Tunnel and waiting for edge registration...',
      ACTIVE: 'Named Tunnel connected, awaiting MCP validation.',
      VALIDATING: 'Validating /health, initialize, and tools/list over HTTPS...',
      READY: `Validated permanent HTTPS endpoint: ${cfn.mcpUrl}`,
      FAILED: cfn.lastError || 'Cloudflare Named Tunnel setup or MCP validation failed.',
    };
    renderWizardStateBanner(cfn.state, descMap[cfn.state] || cfn.state, cfn.lastError, cfn.validation);
    return;
  }

  if (mode === 'cloudflare_quick') {
    const cf = await window.sdr.getCloudflareInfo();
    state.cloudflare = cf;
    const st = cf.quickState || state.tunnel?.modes?.cloudflare_quick?.state || 'NOT_INSTALLED';
    const qSlot = state.tunnel?.modes?.cloudflare_quick || {};
    renderStatus();

    const binPill = $('wiz-cfq-bin-pill');
    binPill.className = `pill ${cf.installed ? 'offline' : 'missing'}`;
    binPill.textContent = cf.installed ? 'BINARY INSTALLED' : 'NOT INSTALLED';
    $('wiz-cfq-bin-desc').textContent = cf.installed
      ? `cloudflared ready (${cf.version}). No Cloudflare login required — click "Start & Validate Quick Tunnel".`
      : 'Download the official SHA-256 verified cloudflared binary. No account login required.';

    $('wiz-cfq-url').value = qSlot.endpointUrl || '';
    $('wiz-cfq-session').textContent = state.tunnel?.sessionStartedAt && state.tunnel?.provider === 'cloudflare_quick'
      ? `Temporary session started: ${new Date(state.tunnel.sessionStartedAt).toLocaleString()} (expires on stop/restart · JSON-only)`
      : 'Temporary URL expires when tunnel stops or app restarts (JSON-only, no SSE).';

    const descMap = {
      NOT_INSTALLED: 'Download cloudflared first (no Cloudflare account required).',
      INSTALLED: 'Binary installed. Click "Start & Validate Quick Tunnel" to generate and verify a temporary URL.',
      STOPPED: 'Quick Tunnel stopped. Click "Start & Validate Quick Tunnel".',
      ACTIVATING: 'Starting Quick Tunnel and capturing temporary trycloudflare.com URL...',
      ACTIVE: 'Temporary URL captured, awaiting MCP validation.',
      VALIDATING: 'Validating /health, initialize, and tools/list over HTTPS...',
      READY: `Validated temporary HTTPS endpoint: ${qSlot.endpointUrl}`,
      FAILED: qSlot.lastError || 'Quick Tunnel start or MCP validation failed.',
    };
    renderWizardStateBanner(st, descMap[st] || st, qSlot.lastError, qSlot.validation);
  }
}

function openWizard() {
  $('setup-wizard').classList.remove('hidden');
  selectWizardMode(null); // STRICT: zero preselection on Screen 1
  showWizardScreen('select');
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
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
      $(`tab-${tab}`).classList.add('active');
      $('page-title').textContent = TAB_TITLES[tab] || tab;
    });
  });

  document.querySelectorAll('[data-copy-from]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const el = $(btn.dataset.copyFrom);
      if (!el || !el.value) return;
      await window.sdr.copyText(el.value);
      toast('Copied to clipboard!');
    });
  });

  // Three-mode Dashboard provider cards
  $('card-provider-tailscale').addEventListener('click', () => selectProviderCard('tailscale'));
  $('card-provider-cloudflare_named').addEventListener('click', () => selectProviderCard('cloudflare_named'));
  $('card-provider-cloudflare_quick').addEventListener('click', () => selectProviderCard('cloudflare_quick'));

  // Guide tabs
  document.querySelectorAll('.guide-tab').forEach((btn) => {
    btn.addEventListener('click', () => selectGuideTab(btn.dataset.guide));
  });

  // Alert banner actions
  $('btn-dismiss-banner').addEventListener('click', () => $('cf-new-url-banner').classList.add('hidden'));
  $('btn-banner-copy').addEventListener('click', async () => {
    const u = $('input-cf-url').value;
    if (!u) return;
    await window.sdr.copyText(u);
    toast('New Cloudflare MCP URL copied!');
  });
  $('btn-banner-chatgpt').addEventListener('click', () => {
    selectProviderCard('cloudflare_quick');
    selectGuideTab('chatgpt');
    $('cf-guides-box').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
  $('btn-banner-gemini').addEventListener('click', () => {
    selectProviderCard('cloudflare_quick');
    selectGuideTab('gemini');
    $('cf-guides-box').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
  $('btn-banner-test').addEventListener('click', () => runEndpointTest($('input-cf-url').value, 'cloudflare_quick'));

  // Mandatory 3-Mode Setup Wizard handlers
  $('btn-open-wizard').addEventListener('click', openWizard);
  $('btn-reopen-wizard').addEventListener('click', openWizard);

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
  $('wiz-btn-cancel-select').addEventListener('click', handleWizardCancel);
  $('wiz-btn-cancel-flow').addEventListener('click', handleWizardCancel);
  $('wiz-btn-back-select').addEventListener('click', () => showWizardScreen('select'));

  $('wiz-btn-finish').addEventListener('click', async () => {
    try {
      state.config = await window.sdr.completeSetup(state.wizardSelectedMode);
      selectProviderCard(state.wizardSelectedMode);
      closeWizard();
      toast('Setup verified & complete!');
    } catch (err) {
      $('wiz-flow-error').textContent = err.message;
      toast(err.message);
    }
  });

  $('wiz-btn-retry').addEventListener('click', async () => {
    const m = state.wizardSelectedMode;
    if (m === 'tailscale') $('wiz-btn-activate-ts').click();
    else if (m === 'cloudflare_named') $('wiz-btn-activate-cfn').click();
    else if (m === 'cloudflare_quick') $('wiz-btn-start-cfq').click();
  });

  // Path A (Tailscale) Wizard actions
  $('wiz-btn-install-ts').addEventListener('click', async () => {
    const res = await window.sdr.installTailscale();
    toast(res.ok ? 'Tailscale installer launched' : `Install error: ${res.stderr}`);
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
      state.config = (await window.sdr.getState()).config;
      await updateWizardStatus();
    } catch (err) {
      $('wiz-flow-error').textContent = err.message;
      await updateWizardStatus();
    }
  });
  $('wiz-btn-recheck-ts').addEventListener('click', updateWizardStatus);

  // Path B (Cloudflare Named) Wizard actions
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
      state.config = (await window.sdr.getState()).config;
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
      await updateWizardStatus();
    } catch (err) {
      $('wiz-flow-error').textContent = err.message;
      await updateWizardStatus();
    }
  });
  $('wiz-btn-recheck-cfn').addEventListener('click', updateWizardStatus);

  // Path C (Cloudflare Quick) Wizard actions
  $('wiz-btn-install-cfq').addEventListener('click', async () => {
    try {
      toast('Downloading & verifying cloudflared...');
      await window.sdr.installCloudflared();
      await updateWizardStatus();
      toast('cloudflared ready — start Quick Tunnel now');
    } catch (err) {
      $('wiz-flow-error').textContent = err.message;
    }
  });
  $('wiz-btn-start-cfq').addEventListener('click', async () => {
    $('wiz-flow-error').textContent = '';
    try {
      toast('Starting & validating Quick Tunnel...');
      state.tunnel = await window.sdr.startTunnel('cloudflare_quick');
      state.config = (await window.sdr.getState()).config;
      await updateWizardStatus();
    } catch (err) {
      $('wiz-flow-error').textContent = err.message;
      await updateWizardStatus();
    }
  });
  $('wiz-btn-recheck-cfq').addEventListener('click', async () => {
    const u = $('wiz-cfq-url').value;
    if (u) await runEndpointTest(u, 'cloudflare_quick');
    else await updateWizardStatus();
  });

  // Token & Server
  $('btn-toggle-token').addEventListener('click', () => {
    const inp = $('input-token');
    const isPwd = inp.type === 'password';
    inp.type = isPwd ? 'text' : 'password';
    $('btn-toggle-token').textContent = isPwd ? 'Hide' : 'Show';
  });

  $('btn-regen-token').addEventListener('click', async () => {
    state.config = await window.sdr.regenerateToken();
    renderStatus();
    toast('New token generated');
  });

  $('btn-toggle-server').addEventListener('click', async () => {
    if (state.server?.running) state.server = await window.sdr.stopServer();
    else state.server = await window.sdr.startServer();
    renderStatus();
  });

  $('btn-test-shot').addEventListener('click', async () => {
    try {
      await window.sdr.testScreenshot();
      toast('Screenshot captured!');
      document.querySelector('[data-tab="inspector"]').click();
    } catch (err) {
      toast(`Capture error: ${err.message}`);
    }
  });

  // Dashboard Option A: Tailscale actions
  $('btn-test-ts').addEventListener('click', () => runEndpointTest($('input-public-url').value, 'tailscale'));
  $('btn-ts-funnel').addEventListener('click', async () => {
    if ((state.tunnel?.provider === 'tailscale' && state.tunnel?.running) || state.tailscale?.funnelActive) {
      state.tunnel = await window.sdr.stopTunnel('tailscale');
      state.tailscale = await window.sdr.getTailscaleInfo();
      renderStatus();
      toast('Tailscale Funnel disabled');
      return;
    }
    try {
      state.tunnel = await window.sdr.startTunnel('tailscale');
      state.tailscale = await window.sdr.getTailscaleInfo();
      state.config = (await window.sdr.getState()).config;
      $('cf-new-url-banner').classList.add('hidden');
      renderStatus();
      toast(state.tunnel.state === 'READY' ? 'Tailscale Funnel READY!' : `Tailscale state: ${state.tunnel.state}`);
    } catch (err) {
      state.tailscale = await window.sdr.getTailscaleInfo();
      renderStatus();
      toast(err.message);
    }
  });

  // Dashboard Option B: Cloudflare Named actions
  $('btn-cfn-install').addEventListener('click', async () => {
    try {
      toast('Installing & verifying cloudflared...');
      await window.sdr.installCloudflared();
      state.cloudflare = await window.sdr.getCloudflareInfo();
      state.cloudflareNamed = await window.sdr.getCloudflareNamedInfo();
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
      state.cloudflareNamed = await window.sdr.getCloudflareNamedInfo();
      renderStatus();
      toast(state.tunnel.state === 'READY' ? 'Named Tunnel READY!' : `Named Tunnel state: ${state.tunnel.state}`);
    } catch (err) {
      toast(err.message);
    }
  });
  $('btn-cfn-stop').addEventListener('click', async () => {
    state.tunnel = await window.sdr.stopTunnel('cloudflare_named');
    state.cloudflareNamed = await window.sdr.getCloudflareNamedInfo();
    renderStatus();
    toast('Named Tunnel stopped');
  });
  $('btn-cfn-test').addEventListener('click', () => runEndpointTest($('input-cfn-url').value, 'cloudflare_named'));

  // Dashboard Option C: Cloudflare Quick actions
  $('btn-cf-install').addEventListener('click', async () => {
    $('cf-progress-wrap').classList.remove('hidden');
    $('cf-progress-fill').style.width = '2%';
    $('cf-progress-text').textContent = 'Starting download...';
    try {
      await window.sdr.installCloudflared();
      state.cloudflare = await window.sdr.getCloudflareInfo();
      state.cloudflareNamed = await window.sdr.getCloudflareNamedInfo();
      state.prereqs = await window.sdr.checkPrereqs();
      renderStatus();
      renderPrereqs();
      toast('cloudflared installed!');
    } catch (err) {
      $('cf-progress-text').textContent = `Install failed: ${err.message}`;
      toast(`Install failed: ${err.message}`);
    }
  });

  $('btn-cf-start').addEventListener('click', async () => {
    try {
      toast('Starting Cloudflare Quick Tunnel...');
      const res = await window.sdr.startTunnel('cloudflare_quick');
      state.tunnel = res;
      state.cloudflare = await window.sdr.getCloudflareInfo();
      state.config = (await window.sdr.getState()).config;
      renderStatus();
      if (res.urlChanged) {
        $('cf-new-url-banner').classList.remove('hidden');
        toast('New temporary URL — update your connector!');
      } else {
        toast(res.state === 'READY' ? 'Quick Tunnel READY!' : `Quick Tunnel state: ${res.state}`);
      }
    } catch (err) {
      toast(`Cloudflare error: ${err.message}`);
    }
  });

  $('btn-cf-stop').addEventListener('click', async () => {
    state.tunnel = await window.sdr.stopTunnel('cloudflare_quick');
    state.cloudflare = await window.sdr.getCloudflareInfo();
    renderStatus();
    toast('Quick Tunnel stopped');
  });

  $('btn-cf-test').addEventListener('click', () => runEndpointTest($('input-cf-url').value, 'cloudflare_quick'));

  // Security & Permissions
  $('chk-require-auth').addEventListener('change', async (e) => {
    state.config = await window.sdr.updateConfig({ requireAuth: e.target.checked });
    renderStatus();
  });
  $('chk-sandbox').addEventListener('change', async (e) => {
    state.config = await window.sdr.updateConfig({ sandboxEnabled: e.target.checked });
  });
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
    state.prereqs = await window.sdr.checkPrereqs();
    state.tailscale = await window.sdr.getTailscaleInfo();
    state.cloudflare = await window.sdr.getCloudflareInfo();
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
    renderStatus();
  });
  window.sdr.onEvent('event:prereq_progress', (p) => {
    if (p.id === 'cloudflared') {
      $('cf-progress-wrap').classList.remove('hidden');
      $('cf-progress-fill').style.width = `${p.percent || 0}%`;
      $('cf-progress-text').textContent = `${p.percent || 0}% — ${p.status || ''}`;
    }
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

(async function init() {
  wireUi();
  wireHistoryUi();
  wireEvents();
  const initial = await window.sdr.getState();
  Object.assign(state, initial);
  selectProviderCard(state.config?.preferredProvider || 'tailscale');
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

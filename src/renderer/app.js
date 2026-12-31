const state = {
  version: '1.3.0',
  config: null,
  server: null,
  tunnel: null,
  tailscale: null,
  cloudflare: null,
  historyOverview: null,
  historyRuns: [],
  historyCalls: [],
  stats: null,
  logs: [],
  toolCalls: [],
  prereqs: [],
  selectedProvider: 'tailscale',
  wizardStep: 1,
  wizardPoll: null,
};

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
  state.selectedProvider = provider === 'cloudflare' ? 'cloudflare' : 'tailscale';
  $('card-provider-tailscale').classList.toggle('active', state.selectedProvider === 'tailscale');
  $('card-provider-cloudflare').classList.toggle('active', state.selectedProvider === 'cloudflare');
  $('panel-tailscale').classList.toggle('hidden', state.selectedProvider !== 'tailscale');
  $('panel-cloudflare').classList.toggle('hidden', state.selectedProvider !== 'cloudflare');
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

function renderValidation(report) {
  const h = $('val-health');
  const i = $('val-init');
  const t = $('val-tools');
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
  const activeCf = state.tunnel?.provider === 'cloudflare' && state.tunnel?.running ? state.tunnel.mcpUrl : null;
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
  const isCfActive = tunnel.provider === 'cloudflare' && tunnel.running;
  const isTsActive = (tunnel.provider === 'tailscale' && tunnel.running) || !!state.tailscale?.funnelActive;

  // Sidebar + header active provider pill
  if (isCfActive) {
    $('dot-tunnel').className = `dot ${tunnel.cfState === 'connected' ? 'online' : 'warn'}`;
    $('txt-tunnel-side').textContent = 'Cloudflare Temp Live';
    $('active-provider-pill').className = `pill ${tunnel.cfState === 'connected' ? 'online' : 'missing'}`;
    $('active-provider-pill').textContent = 'Active: Cloudflare (Temp)';
  } else if (isTsActive) {
    $('dot-tunnel').className = 'dot online';
    $('txt-tunnel-side').textContent = 'Tailscale Funnel Live';
    $('active-provider-pill').className = 'pill online';
    $('active-provider-pill').textContent = 'Active: Tailscale (Permanent)';
  } else {
    $('dot-tunnel').className = 'dot offline';
    $('txt-tunnel-side').textContent = 'Remote Tunnel Offline';
    $('active-provider-pill').className = 'pill offline';
    $('active-provider-pill').textContent = 'No Active Tunnel';
  }

  // Tailscale panel
  const pubMcp =
    (tunnel.provider === 'tailscale' ? tunnel.mcpUrl : null) ||
    state.tailscale?.mcpUrl ||
    state.config?.permanentMcpUrl ||
    '';
  const tsLabel = isTsActive && pubMcp ? 'Permanent URL Live' : pubMcp ? 'Saved (Offline)' : 'Not Activated';
  $('tunnel-pill').className = `pill ${isTsActive && pubMcp ? 'online' : 'offline'}`;
  $('tunnel-pill').textContent = tsLabel;
  $('btn-ts-funnel').textContent = isTsActive ? 'Disable Funnel' : 'Activate Permanent URL';
  $('input-public-url').value = pubMcp;

  // Cloudflare panel
  const cfInstalled = !!state.cloudflare?.installed;
  $('cf-install-pill').className = `pill ${cfInstalled ? 'online' : 'missing'}`;
  $('cf-install-pill').textContent = cfInstalled ? 'INSTALLED' : 'NOT INSTALLED';
  $('cf-install-info').textContent = cfInstalled
    ? `Ready: ${state.cloudflare.version} (${state.cloudflare.path})`
    : 'Click "Install cloudflared" to download the official Windows binary into app data.';
  $('btn-cf-install').textContent = cfInstalled ? 'Reinstall cloudflared' : 'Install cloudflared';

  const cfState = tunnel.provider === 'cloudflare' ? tunnel.cfState || 'stopped' : 'stopped';
  const cfStateMap = {
    stopped: ['offline', 'Stopped'],
    starting: ['missing', 'Starting...'],
    validating: ['missing', 'Validating...'],
    connected: ['online', 'Live (Validated)'],
    warning: ['missing', 'Live (Check Warning)'],
    failed: ['missing', 'Failed'],
  };
  const [cfPillCls, cfPillTxt] = cfStateMap[cfState] || ['offline', 'Stopped'];
  $('cf-state-pill').className = `pill ${cfPillCls}`;
  $('cf-state-pill').textContent = cfPillTxt;
  $('btn-cf-start').classList.toggle('hidden', isCfActive);
  $('btn-cf-stop').classList.toggle('hidden', !isCfActive);

  const cfMcpUrl = isCfActive ? tunnel.mcpUrl || '' : '';
  $('input-cf-url').value = cfMcpUrl;
  renderValidation(tunnel.lastValidation);
  renderCloudflareHistory();

  // Common URLs & Snippets
  $('input-local-url').value = state.server?.localUrl || 'http://127.0.0.1:8787/mcp';
  $('input-token').value = state.config?.authToken || '';

  const activeUrl =
    (state.selectedProvider === 'cloudflare' && cfMcpUrl) ||
    pubMcp ||
    cfMcpUrl ||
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
async function runEndpointTest(url) {
  try {
    toast('Testing MCP endpoint...');
    const report = await window.sdr.testEndpoint(url || undefined);
    if (state.tunnel) state.tunnel.lastValidation = report;
    renderValidation(report);
    if (report.healthOk && report.initializeOk && report.toolsListOk) {
      toast(`Validated! ${report.toolsCount} tools ready.`);
    } else {
      toast(`Test incomplete: ${report.error || 'check logs'}`);
    }
  } catch (err) {
    toast(`Test failed: ${err.message}`);
  }
}

/* ---------- GUIDED SETUP WIZARD ---------- */
function setWizardStep(step) {
  state.wizardStep = Math.max(1, Math.min(4, step));
  document.querySelectorAll('.wstep').forEach((el) => {
    const n = Number(el.dataset.wstep);
    el.classList.toggle('active', n === state.wizardStep);
    el.classList.toggle('done', n < state.wizardStep);
  });
  document.querySelectorAll('.wpane').forEach((el) => {
    el.classList.toggle('active', Number(el.dataset.wpane) === state.wizardStep);
  });
  $('wiz-btn-back').disabled = state.wizardStep === 1;
  $('wiz-btn-next').textContent = state.wizardStep === 4 ? 'Finish & Open Dashboard' : 'Next';
  updateWizardStatus();
}

async function updateWizardStatus() {
  const ts = await window.sdr.getTailscaleInfo();
  state.tailscale = ts;
  renderStatus();

  const b2 = $('wiz-ts-install-box');
  if (ts.installed) {
    b2.className = 'wizard-check-box ok';
    $('wiz-ts-install-icon').textContent = '✓';
    $('wiz-ts-install-title').textContent = 'Tailscale Installed & Ready';
    $('wiz-ts-install-desc').textContent = 'Click Next to sign in and activate your permanent HTTPS URL.';
    $('wiz-btn-install-ts').classList.add('hidden');
  } else {
    b2.className = 'wizard-check-box warn';
    $('wiz-ts-install-icon').textContent = '!';
    $('wiz-ts-install-title').textContent = 'Tailscale Not Found';
    $('wiz-ts-install-desc').textContent = 'Click "Install Tailscale Now" — it will install once and auto-detect when done.';
    $('wiz-btn-install-ts').classList.remove('hidden');
  }

  const b3 = $('wiz-ts-auth-box');
  if (ts.funnelActive && ts.mcpUrl) {
    b3.className = 'wizard-check-box ok';
    $('wiz-ts-auth-icon').textContent = '✓';
    $('wiz-ts-auth-title').textContent = 'Permanent HTTPS Endpoint Active!';
    $('wiz-ts-auth-desc').textContent = ts.mcpUrl;
  } else if (ts.loggedIn && ts.dnsName) {
    b3.className = 'wizard-check-box ok';
    $('wiz-ts-auth-icon').textContent = '✓';
    $('wiz-ts-auth-title').textContent = 'Signed In — Permanent Host Ready';
    $('wiz-ts-auth-desc').textContent = `Now click "2. Activate Permanent HTTPS Link" for https://${ts.dnsName}/mcp`;
  } else {
    b3.className = 'wizard-check-box warn';
    $('wiz-ts-auth-icon').textContent = '!';
    $('wiz-ts-auth-title').textContent = 'Waiting for Tailscale Sign-In';
    $('wiz-ts-auth-desc').textContent = 'Click "1. Sign In (Free Account)" below and approve in the browser.';
  }

  $('wiz-out-url').value = ts.mcpUrl || state.config?.permanentMcpUrl || '';
  $('wiz-out-token').value = state.config?.authToken || '';
}

function openWizard() {
  $('setup-wizard').classList.remove('hidden');
  setWizardStep(1);
  clearInterval(state.wizardPoll);
  state.wizardPoll = setInterval(() => {
    if (!$('setup-wizard').classList.contains('hidden')) updateWizardStatus();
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

  // Dual provider cards
  $('card-provider-tailscale').addEventListener('click', () => selectProviderCard('tailscale'));
  $('card-provider-cloudflare').addEventListener('click', () => selectProviderCard('cloudflare'));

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
    selectProviderCard('cloudflare');
    selectGuideTab('chatgpt');
    $('cf-guides-box').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
  $('btn-banner-gemini').addEventListener('click', () => {
    selectProviderCard('cloudflare');
    selectGuideTab('gemini');
    $('cf-guides-box').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
  $('btn-banner-test').addEventListener('click', () => runEndpointTest($('input-cf-url').value));

  // Wizard
  $('btn-open-wizard').addEventListener('click', openWizard);
  $('btn-reopen-wizard').addEventListener('click', openWizard);
  $('wiz-btn-skip').addEventListener('click', closeWizard);
  $('wiz-btn-back').addEventListener('click', () => setWizardStep(state.wizardStep - 1));
  $('wiz-btn-next').addEventListener('click', async () => {
    if (state.wizardStep < 4) {
      setWizardStep(state.wizardStep + 1);
    } else {
      state.config = await window.sdr.completeSetup();
      closeWizard();
      toast('Setup complete!');
    }
  });

  $('wiz-btn-install-ts').addEventListener('click', async () => {
    await window.sdr.installTailscale();
    toast('Tailscale installer launched');
  });
  $('wiz-btn-recheck-2').addEventListener('click', updateWizardStatus);
  $('wiz-btn-login-ts').addEventListener('click', async () => {
    try {
      await window.sdr.tailscaleLogin();
      toast('Sign-in window opened');
    } catch (err) {
      $('wiz-step3-msg').textContent = err.message;
    }
  });
  $('wiz-btn-activate-funnel').addEventListener('click', async () => {
    $('wiz-step3-msg').textContent = 'Activating permanent HTTPS endpoint...';
    try {
      state.tunnel = await window.sdr.startTunnel('tailscale');
      state.config = (await window.sdr.getState()).config;
      await updateWizardStatus();
      $('wiz-step3-msg').textContent = '';
      setWizardStep(4);
      toast('Permanent URL Activated!');
    } catch (err) {
      $('wiz-step3-msg').textContent = `Could not activate yet: ${err.message}`;
    }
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

  // Tailscale actions
  $('btn-test-ts').addEventListener('click', () => runEndpointTest($('input-public-url').value));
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
      toast('Permanent URL Live!');
    } catch (err) {
      openWizard();
      setWizardStep(state.tailscale?.installed ? 3 : 2);
      toast(err.message);
    }
  });

  // Cloudflare actions
  $('btn-cf-install').addEventListener('click', async () => {
    $('cf-progress-wrap').classList.remove('hidden');
    $('cf-progress-fill').style.width = '2%';
    $('cf-progress-text').textContent = 'Starting download...';
    try {
      await window.sdr.installCloudflared();
      state.cloudflare = await window.sdr.getCloudflareInfo();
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
      const res = await window.sdr.startTunnel('cloudflare');
      state.tunnel = res;
      state.config = (await window.sdr.getState()).config;
      renderStatus();
      if (res.urlChanged) {
        $('cf-new-url-banner').classList.remove('hidden');
        toast('New temporary URL — update your connector!');
      } else {
        toast('Quick Tunnel active!');
      }
    } catch (err) {
      toast(`Cloudflare error: ${err.message}`);
    }
  });

  $('btn-cf-stop').addEventListener('click', async () => {
    state.tunnel = await window.sdr.stopTunnel('cloudflare');
    renderStatus();
    toast('Quick Tunnel stopped');
  });

  $('btn-cf-test').addEventListener('click', () => runEndpointTest($('input-cf-url').value));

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
  selectProviderCard(state.config?.preferredProvider === 'cloudflare' ? 'cloudflare' : 'tailscale');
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

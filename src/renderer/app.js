const state = {
  config: null,
  server: null,
  tunnel: null,
  tailscale: null,
  stats: null,
  logs: [],
  toolCalls: [],
  prereqs: [],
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
};

const TAB_TITLES = {
  dashboard: 'Dashboard & Connect',
  inspector: 'Live Tool Calls',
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
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2000);
}

function renderStatus() {
  const srvOn = !!state.server?.running;
  $('dot-server').className = `dot ${srvOn ? 'online' : 'offline'}`;
  $('txt-server-side').textContent = srvOn ? `MCP :${state.server.port}` : 'MCP Stopped';
  $('btn-toggle-server').textContent = srvOn ? 'Stop Server' : 'Start Server';
  $('btn-toggle-server').className = `btn ${srvOn ? 'danger' : 'primary'}`;

  const funnelOn = !!state.tunnel?.running || !!state.tailscale?.funnelActive;
  const pubMcp = state.tunnel?.mcpUrl || state.tailscale?.mcpUrl || state.config?.permanentMcpUrl || '';
  const liveLabel = funnelOn && pubMcp ? 'Permanent URL Live' : pubMcp ? 'Saved (Offline)' : 'Not Activated';

  $('dot-tunnel').className = `dot ${funnelOn && pubMcp ? 'online' : 'offline'}`;
  $('txt-tunnel-side').textContent = funnelOn && pubMcp ? 'Permanent URL Live' : 'Permanent Link Offline';
  $('tunnel-pill').className = `pill ${funnelOn && pubMcp ? 'online' : 'offline'}`;
  $('tunnel-pill').textContent = liveLabel;
  $('btn-ts-funnel').textContent = funnelOn ? 'Disable Funnel' : 'Activate Permanent URL';

  $('input-local-url').value = state.server?.localUrl || 'http://127.0.0.1:8787/mcp';
  $('input-public-url').value = pubMcp;
  $('input-token').value = state.config?.authToken || '';

  const activeUrl = pubMcp || state.server?.localUrl || 'http://127.0.0.1:8787/mcp';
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
    $('wiz-ts-auth-title').textContent = `Signed In — Permanent Host Ready`;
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
      state.tunnel = await window.sdr.startTunnel();
      state.config = (await window.sdr.getState()).config;
      await updateWizardStatus();
      $('wiz-step3-msg').textContent = '';
      setWizardStep(4);
      toast('Permanent URL Activated!');
    } catch (err) {
      $('wiz-step3-msg').textContent = `Could not activate yet: ${err.message}`;
    }
  });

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

  $('btn-ts-funnel').addEventListener('click', async () => {
    if (state.tunnel?.running || state.tailscale?.funnelActive) {
      state.tunnel = await window.sdr.stopTunnel();
      state.tailscale = await window.sdr.getTailscaleInfo();
      renderStatus();
      toast('Funnel disabled');
      return;
    }
    try {
      state.tunnel = await window.sdr.startTunnel();
      state.tailscale = await window.sdr.getTailscaleInfo();
      state.config = (await window.sdr.getState()).config;
      renderStatus();
      toast('Permanent URL Live!');
    } catch (err) {
      openWizard();
      setWizardStep(state.tailscale?.installed ? 3 : 2);
      toast(err.message);
    }
  });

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
}

(async function init() {
  wireUi();
  wireEvents();
  const initial = await window.sdr.getState();
  Object.assign(state, initial);
  renderStatus();
  renderStats();
  renderToolCalls();
  renderPermissions();
  renderLogs();
  renderPrereqs();

  if (!state.config?.setupComplete) {
    openWizard();
  }
})();

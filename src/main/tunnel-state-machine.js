'use strict';

const TUNNEL_MODES = Object.freeze({
  TAILSCALE: 'tailscale',
  CLOUDFLARE_NAMED: 'cloudflare_named',
  CLOUDFLARE_QUICK: 'cloudflare_quick',
});

const TUNNEL_STATES = Object.freeze({
  NOT_INSTALLED: 'NOT_INSTALLED',
  INSTALLED: 'INSTALLED',
  AUTHENTICATION_REQUIRED: 'AUTHENTICATION_REQUIRED',
  AUTHENTICATING: 'AUTHENTICATING',
  AUTHENTICATED: 'AUTHENTICATED',
  CONNECTING: 'CONNECTING',
  CONNECTED: 'CONNECTED',
  ACTIVATING: 'ACTIVATING',
  ACTIVE: 'ACTIVE',
  VALIDATING: 'VALIDATING',
  VALIDATION_TIMEOUT: 'VALIDATION_TIMEOUT',
  READY: 'READY',
  FAILED: 'FAILED',
  STOPPED: 'STOPPED',
});

function isValidationPassed(validation) {
  return !!(
    validation &&
    validation.healthOk === true &&
    validation.initializeOk === true &&
    validation.toolsListOk === true
  );
}

function isValidationTimedOut(validation) {
  return !!(validation && !isValidationPassed(validation) && validation.timedOut === true);
}

function isReadyState(state) {
  return state === TUNNEL_STATES.READY;
}

/**
 * Tailscale Funnel state machine:
 * Binary installed != authenticated != connected != funnel active != validated READY.
 * Transient validation timeout yields VALIDATION_TIMEOUT (preserving prior stages) instead of FAILED.
 */
function evaluateTailscaleState({
  installed = false,
  authenticated = false,
  connected = false,
  funnelActive = false,
  endpointUrl = null,
  validation = null,
  inFlightAction = null,
  lastError = null,
  wasStopped = false,
} = {}) {
  if (!installed) return lastError ? TUNNEL_STATES.FAILED : TUNNEL_STATES.NOT_INSTALLED;
  if (inFlightAction === 'authenticating') return TUNNEL_STATES.AUTHENTICATING;
  if (!authenticated) {
    return lastError ? TUNNEL_STATES.FAILED : TUNNEL_STATES.AUTHENTICATION_REQUIRED;
  }
  if (inFlightAction === 'connecting') return TUNNEL_STATES.CONNECTING;
  if (!connected) {
    return lastError ? TUNNEL_STATES.FAILED : TUNNEL_STATES.AUTHENTICATED;
  }
  if (inFlightAction === 'activating') return TUNNEL_STATES.ACTIVATING;
  if (!funnelActive || !endpointUrl) {
    if (lastError) return TUNNEL_STATES.FAILED;
    return wasStopped ? TUNNEL_STATES.STOPPED : TUNNEL_STATES.CONNECTED;
  }
  if (inFlightAction === 'validating') return TUNNEL_STATES.VALIDATING;
  if (isValidationPassed(validation)) return TUNNEL_STATES.READY;
  if (isValidationTimedOut(validation)) return TUNNEL_STATES.VALIDATION_TIMEOUT;
  if (validation && !isValidationPassed(validation)) return TUNNEL_STATES.FAILED;
  if (lastError) return TUNNEL_STATES.FAILED;
  return TUNNEL_STATES.ACTIVE;
}

/**
 * Cloudflare Named Tunnel state machine (Permanent HTTPS):
 * Binary installed != authenticated != tunnel configured != running != validated READY.
 */
function evaluateCloudflareNamedState({
  installed = false,
  authenticated = false,
  tunnelConfigured = false,
  tunnelRunning = false,
  endpointUrl = null,
  validation = null,
  inFlightAction = null,
  lastError = null,
  wasStopped = false,
} = {}) {
  if (!installed) return lastError ? TUNNEL_STATES.FAILED : TUNNEL_STATES.NOT_INSTALLED;
  if (inFlightAction === 'authenticating') return TUNNEL_STATES.AUTHENTICATING;
  if (!authenticated) {
    return lastError ? TUNNEL_STATES.FAILED : TUNNEL_STATES.AUTHENTICATION_REQUIRED;
  }
  if (!tunnelConfigured) {
    return lastError ? TUNNEL_STATES.FAILED : TUNNEL_STATES.AUTHENTICATED;
  }
  if (inFlightAction === 'activating') return TUNNEL_STATES.ACTIVATING;
  if (!tunnelRunning || !endpointUrl) {
    if (lastError) return TUNNEL_STATES.FAILED;
    return wasStopped ? TUNNEL_STATES.STOPPED : TUNNEL_STATES.INSTALLED;
  }
  if (inFlightAction === 'validating') return TUNNEL_STATES.VALIDATING;
  if (isValidationPassed(validation)) return TUNNEL_STATES.READY;
  if (isValidationTimedOut(validation)) return TUNNEL_STATES.VALIDATION_TIMEOUT;
  if (validation && !isValidationPassed(validation)) return TUNNEL_STATES.FAILED;
  if (lastError) return TUNNEL_STATES.FAILED;
  return TUNNEL_STATES.ACTIVE;
}

/**
 * Cloudflare Quick Tunnel state machine (Temporary HTTPS, NO account login):
 * Binary installed != running != URL captured != validated READY.
 */
function evaluateCloudflareQuickState({
  installed = false,
  processRunning = false,
  endpointUrl = null,
  validation = null,
  inFlightAction = null,
  lastError = null,
  wasStopped = false,
} = {}) {
  if (!installed) return lastError ? TUNNEL_STATES.FAILED : TUNNEL_STATES.NOT_INSTALLED;
  if (inFlightAction === 'activating') return TUNNEL_STATES.ACTIVATING;
  if (!processRunning) {
    if (lastError) return TUNNEL_STATES.FAILED;
    return wasStopped ? TUNNEL_STATES.STOPPED : TUNNEL_STATES.INSTALLED;
  }
  if (!endpointUrl) return TUNNEL_STATES.ACTIVATING;
  if (inFlightAction === 'validating') return TUNNEL_STATES.VALIDATING;
  if (isValidationPassed(validation)) return TUNNEL_STATES.READY;
  if (isValidationTimedOut(validation)) return TUNNEL_STATES.VALIDATION_TIMEOUT;
  if (validation && !isValidationPassed(validation)) return TUNNEL_STATES.FAILED;
  if (lastError) return TUNNEL_STATES.FAILED;
  return TUNNEL_STATES.ACTIVE;
}

/**
 * Safely encode a PowerShell script to UTF-16LE Base64 for `-EncodedCommand`.
 */
function encodePowerShellScript(script) {
  return Buffer.from(String(script || ''), 'utf16le').toString('base64');
}

function psSingleQuote(value) {
  return `'${String(value ?? '').replace(/'/g, "''")}'`;
}

function buildVisiblePowerShellLauncherArgs(innerScript, { noExit = true } = {}) {
  const innerEncoded = encodePowerShellScript(innerScript);
  const innerFlags = noExit
    ? `@('-NoProfile', '-NoExit', '-EncodedCommand', '${innerEncoded}')`
    : `@('-NoProfile', '-EncodedCommand', '${innerEncoded}')`;
  const outerScript = [
    `$p = Start-Process -FilePath 'powershell.exe' -ArgumentList ${innerFlags} -PassThru`,
    `if (-not $p) { Write-Error 'Failed to launch PowerShell window.'; exit 1 }`,
    `Write-Output ("LAUNCHED_PID=" + $p.Id)`,
  ].join('\n');
  return ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellScript(outerScript)];
}

function buildDirectPowerShellArgs(script) {
  return ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellScript(script)];
}

/**
 * Central State-to-Human-Readable-Label mapping (BUG-UI-002).
 * NEVER expose raw uppercase enum identifiers to ordinary users.
 */
function getStateDisplayMeta(state) {
  switch (state) {
    case TUNNEL_STATES.READY:
      return { label: 'Ready — Validated', pillClass: 'online', boxClass: 'ok', isReady: true, retryable: false };
    case TUNNEL_STATES.VALIDATION_TIMEOUT:
      return {
        label: 'MCP Validation Timed Out — Retry Available',
        pillClass: 'missing',
        boxClass: 'warn',
        isReady: false,
        retryable: true,
      };
    case TUNNEL_STATES.FAILED:
      return { label: 'Connection Failed', pillClass: 'danger', boxClass: 'err', isReady: false, retryable: true };
    case TUNNEL_STATES.NOT_INSTALLED:
      return { label: 'Not Installed', pillClass: 'missing', boxClass: 'warn', isReady: false, retryable: false };
    case TUNNEL_STATES.INSTALLED:
      return { label: 'Installed', pillClass: 'offline', boxClass: 'warn', isReady: false, retryable: false };
    case TUNNEL_STATES.AUTHENTICATION_REQUIRED:
      return { label: 'Login Required', pillClass: 'missing', boxClass: 'warn', isReady: false, retryable: false };
    case TUNNEL_STATES.AUTHENTICATING:
      return { label: 'Authenticating', pillClass: 'missing', boxClass: 'warn', isReady: false, retryable: false };
    case TUNNEL_STATES.AUTHENTICATED:
      return { label: 'Authenticated', pillClass: 'missing', boxClass: 'warn', isReady: false, retryable: false };
    case TUNNEL_STATES.CONNECTING:
      return { label: 'Connecting', pillClass: 'missing', boxClass: 'warn', isReady: false, retryable: false };
    case TUNNEL_STATES.CONNECTED:
      return { label: 'Connected', pillClass: 'missing', boxClass: 'warn', isReady: false, retryable: false };
    case TUNNEL_STATES.ACTIVATING:
      return { label: 'Activating Tunnel', pillClass: 'missing', boxClass: 'warn', isReady: false, retryable: false };
    case TUNNEL_STATES.ACTIVE:
      return { label: 'Tunnel Active', pillClass: 'missing', boxClass: 'warn', isReady: false, retryable: true };
    case TUNNEL_STATES.VALIDATING:
      return { label: 'Testing MCP Connection', pillClass: 'missing', boxClass: 'warn', isReady: false, retryable: false };
    case TUNNEL_STATES.STOPPED:
    default:
      return { label: 'Stopped', pillClass: 'offline', boxClass: 'warn', isReady: false, retryable: false };
  }
}

module.exports = {
  TUNNEL_MODES,
  TUNNEL_STATES,
  isValidationPassed,
  isValidationTimedOut,
  isReadyState,
  evaluateTailscaleState,
  evaluateCloudflareNamedState,
  evaluateCloudflareQuickState,
  encodePowerShellScript,
  psSingleQuote,
  buildVisiblePowerShellLauncherArgs,
  buildDirectPowerShellArgs,
  getStateDisplayMeta,
};

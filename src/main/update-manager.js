'use strict';

/**
 * Super-Desktop-Remote v1.6.0 — In-App GitHub Releases Update Manager
 * Checks GitHub Releases API over HTTPS, downloads installer with real byte progress,
 * verifies SHA-256 when published, handles interrupted downloads, and preserves user config.
 * Never claims an update succeeded until the new installed version is running.
 */

const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { version: APP_VERSION } = require('../../package.json');

const DEFAULT_REPO = 'sourish987/Super-Desktop-Remote';
const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

function parseSemver(v) {
  const m = String(v || '').trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

function resolveExpectedSha256(exeAsset, releaseBody = '') {
  const digestStr = String((exeAsset && exeAsset.digest) || '').trim();
  const digestMatch = digestStr.match(/^sha256:([a-fA-F0-9]{64})$/);
  if (digestMatch) {
    return { sha256: digestMatch[1].toUpperCase(), source: 'github_asset_digest' };
  }
  const bodyMatch = String(releaseBody || '').match(/\b([a-fA-F0-9]{64})\b/);
  if (bodyMatch) {
    return { sha256: bodyMatch[1].toUpperCase(), source: 'release_notes' };
  }
  return { sha256: null, source: null };
}

function fetchJsonHttps(urlStr, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:') return reject(new Error('Only HTTPS update endpoints are allowed.'));
    const req = https.get(
      u,
      {
        headers: {
          'User-Agent': `Super-Desktop-Remote-Updater/${APP_VERSION}`,
          Accept: 'application/vnd.github+json',
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode < 200 || res.statusCode >= 300) {
            return reject(new Error(`GitHub API HTTP ${res.statusCode}`));
          }
          try { resolve(JSON.parse(text)); }
          catch (err) { reject(new Error(`Invalid JSON from update server: ${err.message}`)); }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Update check timed out')));
    req.on('error', reject);
  });
}

class UpdateManager {
  constructor({ currentVersion = APP_VERSION, userDataPath, repo = DEFAULT_REPO, onProgress = null }) {
    this.currentVersion = currentVersion;
    this.userDataPath = userDataPath;
    this.updatesDir = path.join(userDataPath, 'updates');
    this.repo = repo;
    this.onProgress = onProgress;
    this.state = {
      status: 'idle', // idle | checking | available | up_to_date | downloading | downloaded | error
      currentVersion,
      availableVersion: null,
      releaseUrl: null,
      releaseNotes: '',
      assetName: null,
      assetUrl: null,
      expectedSha256: null,
      checksumSource: null,
      downloadedPath: null,
      verifiedSha256: null,
      percent: 0,
      bytesDownloaded: 0,
      bytesTotal: 0,
      lastCheckedAt: null,
      error: null,
    };
  }

  getStatus() {
    return { ...this.state };
  }

  emitProgress(patch) {
    Object.assign(this.state, patch);
    if (typeof this.onProgress === 'function') {
      try { this.onProgress(this.getStatus()); } catch {}
    }
  }

  async checkForUpdates() {
    this.emitProgress({ status: 'checking', error: null });
    try {
      const release = await fetchJsonHttps(`https://api.github.com/repos/${this.repo}/releases/latest`);
      const latestTag = String(release.tag_name || '').replace(/^v/i, '');
      const assets = Array.isArray(release.assets) ? release.assets : [];
      const exeAsset = assets.find((a) => /\.exe$/i.test(String(a.name || '')));
      const checksumInfo = resolveExpectedSha256(exeAsset, release.body);
      const isNewer = latestTag && compareSemver(latestTag, this.currentVersion) > 0;

      this.emitProgress({
        status: isNewer ? 'available' : 'up_to_date',
        availableVersion: latestTag || this.currentVersion,
        releaseUrl: release.html_url || `https://github.com/${this.repo}/releases`,
        releaseNotes: String(release.body || '').slice(0, 1500),
        assetName: exeAsset ? exeAsset.name : null,
        assetUrl: exeAsset ? exeAsset.browser_download_url : null,
        expectedSha256: checksumInfo.sha256,
        checksumSource: checksumInfo.source,
        lastCheckedAt: new Date().toISOString(),
        error: isNewer && exeAsset && !checksumInfo.sha256
          ? 'Release found, but no published SHA-256 checksum is available. Download is blocked until a verified checksum is published.'
          : null,
      });
      return this.getStatus();
    } catch (err) {
      this.emitProgress({
        status: 'error',
        lastCheckedAt: new Date().toISOString(),
        error: `Update check failed: ${err.message}`,
      });
      return this.getStatus();
    }
  }

  finalizeDownloadedFile(tmpPath, destPath, actualSha) {
    const cleanupTmp = () => { try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {} };
    const expected = String(this.state.expectedSha256 || '').trim().toUpperCase();
    const actual = String(actualSha || '').trim().toUpperCase();
    if (!/^[A-F0-9]{64}$/.test(expected)) {
      cleanupTmp();
      throw new Error('Update integrity check failed: missing or invalid expected SHA-256 checksum.');
    }
    if (actual !== expected) {
      cleanupTmp();
      throw new Error(`SHA-256 mismatch: expected ${expected}, got ${actual}`);
    }
    fs.renameSync(tmpPath, destPath);
    return { path: destPath, sha256: actual };
  }

  downloadFileVerified(urlStr, destPath, redirectsLeft = 4) {
    return new Promise((resolve, reject) => {
      let u;
      try { u = new URL(urlStr); } catch { return reject(new Error('Invalid download URL')); }
      if (u.protocol !== 'https:' || !ALLOWED_DOWNLOAD_HOSTS.has(u.hostname.toLowerCase())) {
        return reject(new Error(`Untrusted update download host: ${u.hostname}`));
      }
      const req = https.get(u, { headers: { 'User-Agent': `Super-Desktop-Remote-Updater/${APP_VERSION}` }, timeout: 30000 }, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) return reject(new Error('Too many redirects during update download'));
          return this.downloadFileVerified(res.headers.location, destPath, redirectsLeft - 1).then(resolve, reject);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`Download HTTP ${res.statusCode}`));
        }
        const total = Number(res.headers['content-length'] || 0);
        const tmpPath = `${destPath}.part`;
        const hash = crypto.createHash('sha256');
        const out = fs.createWriteStream(tmpPath);
        let received = 0;

        res.on('data', (chunk) => {
          received += chunk.length;
          hash.update(chunk);
          const pct = total > 0 ? Math.min(99, Math.round((received / total) * 100)) : 0;
          this.emitProgress({ status: 'downloading', bytesDownloaded: received, bytesTotal: total, percent: pct });
        });
        res.pipe(out);

        const cleanupTmp = () => { try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {} };
        out.on('error', (err) => { cleanupTmp(); reject(err); });
        res.on('error', (err) => { out.destroy(); cleanupTmp(); reject(err); });
        out.on('finish', () => {
          out.close(() => {
            try {
              const actualSha = hash.digest('hex').toUpperCase();
              const finalized = this.finalizeDownloadedFile(tmpPath, destPath, actualSha);
              resolve({ path: finalized.path, sha256: finalized.sha256, bytes: received });
            } catch (err) {
              reject(err);
            }
          });
        });
      });
      req.on('timeout', () => req.destroy(new Error('Update download timed out')));
      req.on('error', reject);
    });
  }

  async downloadAvailableUpdate() {
    if (!this.state.assetUrl || !this.state.assetName) {
      throw new Error('No downloadable installer asset found. Run Check for Updates first.');
    }
    const expected = String(this.state.expectedSha256 || '').trim().toUpperCase();
    if (!/^[A-F0-9]{64}$/.test(expected)) {
      const msg = 'Update blocked: release does not include a valid published SHA-256 checksum.';
      this.emitProgress({ status: 'error', error: msg });
      return this.getStatus();
    }
    fs.mkdirSync(this.updatesDir, { recursive: true });
    const safeName = path.basename(this.state.assetName).replace(/[^a-zA-Z0-9._-]/g, '_');
    const destPath = path.join(this.updatesDir, safeName);
    this.emitProgress({ status: 'downloading', percent: 0, bytesDownloaded: 0, error: null });
    try {
      const done = await this.downloadFileVerified(this.state.assetUrl, destPath);
      this.emitProgress({
        status: 'downloaded',
        downloadedPath: done.path,
        verifiedSha256: done.sha256,
        percent: 100,
        error: null,
      });
      return this.getStatus();
    } catch (err) {
      this.emitProgress({ status: 'error', error: err.message });
      return this.getStatus();
    }
  }
}

module.exports = { UpdateManager, parseSemver, compareSemver, resolveExpectedSha256 };

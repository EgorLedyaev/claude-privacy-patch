/**
 * Cross-Platform Claude Code CLI Privacy & Telemetry Hardener
 * Works on Windows, macOS, and Linux.
 * - Merges hardened env vars into ~/.claude/settings.json
 * - Sets autoUpdates: false in ~/.claude.json
 * - Installs geo-guarded `claude` & `claude-safe` wrappers into ~/.claude-privacy/bin ahead of PATH
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  PLATFORM,
  HOME,
  getShimDir,
  applyEnterprisePolicies,
  ensureDirInFrontOfPath
} = require('../shared/platform');
const { DEFAULT_PROXY, DEFAULT_TIMEZONE, getClaudeCodePrivacyEnv } = require('../shared/env-presets');

const REPO_ROOT = path.resolve(__dirname, '..');

function removeIfExists(filePath) {
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {}
}

async function patchCode(opts = {}) {
  const proxyUrl = opts.proxy || process.env.CLAUDE_PROXY || DEFAULT_PROXY;
  const timezone = opts.tz || DEFAULT_TIMEZONE;
  const resetIds = Boolean(opts.resetIds);

  const claudeDir = path.join(HOME, '.claude');
  const settingsPath = path.join(claudeDir, 'settings.json');
  const statePath = path.join(HOME, '.claude.json');
  const shimDir = getShimDir();

  console.log(`=== CLAUDE CODE CLI PRIVACY & TELEMETRY HARDENER (${PLATFORM}) ===`);
  console.log(`Proxy: ${proxyUrl} | Timezone: ${timezone}`);

  // 1. Merge hardened env into ~/.claude/settings.json
  console.log('[1/4] Hardening ~/.claude/settings.json...');
  fs.mkdirSync(claudeDir, { recursive: true });
  let settings = {};
  if (fs.existsSync(settingsPath)) {
    try {
      settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    } catch {
      fs.copyFileSync(settingsPath, `${settingsPath}.bak`);
      settings = {};
    }
  }

  settings.env = {
    ...(settings.env || {}),
    ...getClaudeCodePrivacyEnv({ proxy: proxyUrl, tz: timezone })
  };
  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf8');
  console.log(`      Updated ${settingsPath}`);

  // 2. Harden ~/.claude.json (autoUpdates: false + optional ID rotation)
  console.log('[2/4] Updating ~/.claude.json...');
  let claudeJson = {};
  if (fs.existsSync(statePath)) {
    try {
      claudeJson = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    } catch {
      claudeJson = {};
    }
  }
  claudeJson.autoUpdates = false;
  if (resetIds) {
    claudeJson.userID = crypto.randomBytes(32).toString('hex');
    claudeJson.machineID = crypto.randomBytes(32).toString('hex');
    console.log('      Rotated userID + machineID in ~/.claude.json');
  }
  fs.writeFileSync(statePath, JSON.stringify(claudeJson, null, 2), 'utf8');

  // 3. Clean up obsolete HKCU ClaudeCode DWORDs that Claude Code does not read
  console.log('[3/4] Cleaning native policy store...');
  applyEnterprisePolicies('code');

  // 4. Install wrappers into ~/.claude-privacy/bin ahead of ~/.local/bin in PATH
  console.log(`[4/4] Installing claude & claude-safe geo-guarded wrappers in ${shimDir}...`);
  fs.mkdirSync(shimDir, { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, 'shared', 'env-presets.js'), path.join(shimDir, 'env-presets.js'));
  fs.copyFileSync(path.join(REPO_ROOT, 'shared', 'geo-guard.js'), path.join(shimDir, 'geo-guard.js'));
  fs.copyFileSync(path.join(REPO_ROOT, 'shared', 'platform.js'), path.join(shimDir, 'platform.js'));
  fs.copyFileSync(path.join(__dirname, 'claude-safe.js'), path.join(shimDir, 'claude-safe.js'));

  const legacyBin = path.join(HOME, '.local', 'bin');
  if (PLATFORM === 'win32') {
    const cmdBody = '@echo off\r\nnode "%~dp0claude-safe.js" %*\r\n';
    fs.writeFileSync(path.join(shimDir, 'claude.cmd'), cmdBody, 'utf8');
    fs.writeFileSync(path.join(shimDir, 'claude-safe.cmd'), cmdBody, 'utf8');
    // Remove only our old shims in ~/.local/bin; never touch native claude.exe
    for (const stale of ['claude.cmd', 'claude-safe.cmd', 'claude-safe.js', 'geo-guard.js', 'platform.js']) {
      removeIfExists(path.join(legacyBin, stale));
    }
    const pathRes = ensureDirInFrontOfPath(shimDir);
    console.log(`      Installed claude.cmd + claude-safe.cmd (User PATH: ${pathRes}, WM_SETTINGCHANGE sent)`);
  } else {
    const shBody = '#!/usr/bin/env bash\nexec node "$(dirname "$0")/claude-safe.js" "$@"\n';
    fs.writeFileSync(path.join(shimDir, 'claude'), shBody, { mode: 0o755 });
    fs.writeFileSync(path.join(shimDir, 'claude-safe'), shBody, { mode: 0o755 });
    const pathRes = ensureDirInFrontOfPath(shimDir);
    console.log(`      Installed claude + claude-safe in ${shimDir} (Shell PATH block: ${pathRes})`);
  }

  console.log('=== CLAUDE CODE CLI HARDENING COMPLETE ===\n');
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const getArg = (name, fb) => {
    const i = args.indexOf(name);
    return i !== -1 && args[i + 1] ? args[i + 1] : fb;
  };
  patchCode({
    proxy: getArg('--proxy', undefined),
    tz: getArg('--tz', undefined),
    resetIds: args.includes('--reset-ids')
  }).catch(err => {
    console.error('ERROR:', err.message);
    process.exit(1);
  });
}

module.exports = { patchCode };

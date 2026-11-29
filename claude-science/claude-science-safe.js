#!/usr/bin/env node
/**
 * Cross-Platform Geo-Guarded Claude Science Wrapper
 * Sits in ~/.claude-privacy/bin/ ahead of the raw binary in PATH.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { verifyEgress } = require('./geo-guard');
const { getSciencePaths, PLATFORM } = require('./platform');
const { DEFAULT_PROXY, DEFAULT_TIMEZONE, getSciencePrivacyEnv } = require('./env-presets');

function readProxyFromToml(configFile) {
  try {
    if (fs.existsSync(configFile)) {
      const m = /^proxy\s*=\s*"([^"]+)"/m.exec(fs.readFileSync(configFile, 'utf8'));
      if (m) return m[1];
    }
  } catch {}
  return process.env.HTTPS_PROXY || process.env.HTTP_PROXY || DEFAULT_PROXY;
}

function readConfiguredTimezone(scienceDir) {
  try {
    const metaPath = path.join(scienceDir, 'privacy-patch.json');
    if (fs.existsSync(metaPath)) {
      return JSON.parse(fs.readFileSync(metaPath, 'utf8')).timezone || DEFAULT_TIMEZONE;
    }
  } catch {}
  return DEFAULT_TIMEZONE;
}

async function main() {
  const sp = getSciencePaths();
  const target = (PLATFORM === 'win32' && fs.existsSync(sp.cliPath)) ? sp.cliPath : sp.exePath;
  if (!fs.existsSync(target)) {
    console.error('[claude-science-safe] Claude Science binary not found:', target);
    process.exit(1);
  }

  const args = process.argv.slice(2);
  const sub = (args[0] || '').toLowerCase();
  const skipGeo = ['status', 'stop', 'logs', '--help', '-h', '--version'].includes(sub);
  const proxy = readProxyFromToml(sp.configFile);
  const tz = readConfiguredTimezone(sp.scienceDir);

  if (!skipGeo) {
    const check = await verifyEgress(proxy);
    if (!check.ok) {
      console.error(`\x1b[31m[claude-science-safe] BLOCKED:\x1b[0m ${check.message}`);
      process.exit(2);
    }
  }

  const res = spawnSync(target, args, {
    stdio: 'inherit',
    env: {
      ...process.env,
      ...getSciencePrivacyEnv({ proxy, tz })
    }
  });
  process.exit(res.status ?? 0);
}

main();

#!/usr/bin/env node
/**
 * Cross-Platform Geo-Guarded Claude Science Wrapper
 * Sits in ~/.local/bin/ ahead of the raw binary in PATH.
 * Enforces proxy/Geo-Guard before launching daemon, UI, or updates.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { verifyEgress } = require('./geo-guard');
const { getSciencePaths, PLATFORM } = require('./platform');

function readProxyFromToml(configFile) {
  try {
    if (fs.existsSync(configFile)) {
      const m = /proxy\s*=\s*"([^"]+)"/.exec(fs.readFileSync(configFile, 'utf8'));
      if (m) return m[1];
    }
  } catch {}
  return process.env.HTTPS_PROXY || process.env.HTTP_PROXY || 'http://127.0.0.1:10809';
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
      HTTP_PROXY: proxy,
      HTTPS_PROXY: proxy,
      NO_PROXY: 'localhost,127.0.0.1,::1',
      TZ: 'Europe/Berlin'
    }
  });
  process.exit(res.status ?? 0);
}

main();

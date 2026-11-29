#!/usr/bin/env node
/**
 * Cross-Platform Geo-Guarded Claude Code CLI Wrapper (claude / claude-safe)
 * Verifies proxy + non-RU/BY egress IP and enforces privacy env vars without
 * polluting stdout (safe for JSON/piped usage).
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const { verifyEgress } = require('./geo-guard');
const { findClaudeCodeExe } = require('./platform');
const { DEFAULT_PROXY, DEFAULT_TIMEZONE, getClaudeCodePrivacyEnv } = require('./env-presets');

function getConfiguredSettings() {
  try {
    const settingsPath = path.join(os.homedir(), '.claude', 'settings.json');
    if (fs.existsSync(settingsPath)) {
      const s = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      return s.env || {};
    }
  } catch {}
  return {};
}

function shouldSuppressBanner(args) {
  return args.some(a =>
    ['-p', '--print', '--output-format', '--version', '-v', '--help', '-h', 'mcp'].includes(a) ||
    a.startsWith('--output-format=')
  );
}

async function main() {
  const args = process.argv.slice(2);
  const cfgEnv = getConfiguredSettings();
  const proxy = cfgEnv.HTTPS_PROXY || cfgEnv.HTTP_PROXY || process.env.HTTPS_PROXY || process.env.HTTP_PROXY || DEFAULT_PROXY;
  const tz = cfgEnv.TZ || DEFAULT_TIMEZONE;

  const check = await verifyEgress(proxy);
  if (!check.ok) {
    console.error(`\x1b[31m[claude-safe] BLOCKED:\x1b[0m ${check.message}`);
    process.exit(2);
  }

  const exe = findClaudeCodeExe();
  if (!exe) {
    console.error('[claude-safe] Claude Code binary not found.');
    process.exit(1);
  }

  if (process.stderr.isTTY && !shouldSuppressBanner(args)) {
    process.stderr.write(`\x1b[32m[claude-safe]\x1b[0m Egress verified: ${check.ip} (${check.country}) via ${proxy}\n`);
  }

  const res = spawnSync(exe, args, {
    stdio: 'inherit',
    env: {
      ...process.env,
      ...getClaudeCodePrivacyEnv({ proxy, tz })
    }
  });
  process.exit(res.status ?? 0);
}

main();

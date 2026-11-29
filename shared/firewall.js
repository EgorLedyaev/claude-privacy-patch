/**
 * Firewall UDP Kill-Switch for Claude Apps
 * - Windows: manages netsh advfirewall outbound UDP block rules per binary
 * - macOS / Linux: reports status and provides safe PF / nftables hints
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const {
  PLATFORM,
  getDesktopTarget,
  getSciencePaths,
  findAllClaudeCodeExes
} = require('./platform');

const RULE_PREFIX = 'ClaudePrivacyPatch_BlockUDP_';

function isAdmin() {
  if (PLATFORM === 'win32') {
    try { execSync('net session', { stdio: 'ignore' }); return true; } catch { return false; }
  }
  return typeof process.getuid === 'function' && process.getuid() === 0;
}

function getTargetBinaries() {
  const bins = [];
  const seen = new Set();
  const addBin = (name, exe) => {
    if (!exe || !fs.existsSync(exe)) return;
    const norm = path.resolve(exe).toLowerCase();
    if (seen.has(norm)) return;
    seen.add(norm);
    bins.push({ name, exe: path.resolve(exe) });
  };

  const dt = getDesktopTarget();
  addBin('Desktop', dt.exePath);
  if (PLATFORM === 'win32' && dt.stubExe) {
    addBin('DesktopStub', dt.stubExe);
  }
  for (const helper of ['chrome-native-host.exe', 'claude-ssh-broker.exe', 'claude-ssh-proxy.exe']) {
    addBin(`Desktop_${helper.replace(/\.exe$/i, '')}`, path.join(dt.dir, 'resources', helper));
  }

  const sp = getSciencePaths();
  addBin('Science', sp.exePath);
  if (PLATFORM === 'win32') {
    const electronBase = path.join(sp.scienceDir, 'electron');
    if (fs.existsSync(electronBase)) {
      for (const v of fs.readdirSync(electronBase)) {
        addBin(`ScienceElectron_${v}`, path.join(electronBase, v, 'claude-science.exe'));
      }
    }
  }

  const codeBins = findAllClaudeCodeExes();
  codeBins.forEach((entry, idx) => {
    addBin(`ClaudeCode_${idx + 1}`, entry.path);
  });

  return bins;
}

function getFirewallStatus() {
  if (PLATFORM !== 'win32') {
    return { supported: false, installed: false, rules: [] };
  }
  try {
    const out = execSync('netsh advfirewall firewall show rule name=all', { stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8');
    const lines = out.split(/\r?\n/).filter(l => l.includes(RULE_PREFIX));
    return {
      supported: true,
      installed: lines.length > 0,
      rules: lines.map(l => l.replace(/^Rule Name:\s*/i, '').trim())
    };
  } catch {
    return { supported: true, installed: false, rules: [] };
  }
}

function enableFirewall(elevateIfNeeded = false) {
  if (PLATFORM !== 'win32') {
    console.log(`[Firewall] Per-binary UDP rules via netsh are Windows-only. On ${PLATFORM}, enforce WebRTC UDP blocking via Chromium flags (already active) or PF/nftables.`);
    return false;
  }

  if (!isAdmin()) {
    if (elevateIfNeeded) {
      const cliPath = path.resolve(__dirname, '..', 'cli.js');
      execSync(`powershell -NoProfile -Command "Start-Process node -ArgumentList '\"${cliPath}\" firewall enable' -Verb RunAs -Wait"`, { stdio: 'inherit' });
      return true;
    }
    throw new Error('Administrator privileges required. Run in elevated terminal or pass --elevate.');
  }

  const bins = getTargetBinaries();
  if (bins.length === 0) {
    console.log('No target Claude binaries found.');
    return false;
  }

  // Clear older rules first so stale versioned rules never accumulate
  const existing = getFirewallStatus();
  for (const oldRule of existing.rules) {
    try { execSync(`netsh advfirewall firewall delete rule name="${oldRule}"`, { stdio: 'ignore' }); } catch {}
  }

  for (const b of bins) {
    const ruleName = `${RULE_PREFIX}${b.name}`;
    execSync(
      `netsh advfirewall firewall add rule name="${ruleName}" dir=out action=block program="${b.exe}" protocol=UDP enable=yes`,
      { stdio: 'ignore' }
    );
    console.log(`[OK] Blocked outbound UDP: ${ruleName} -> ${b.exe}`);
  }
  return true;
}

function disableFirewall(elevateIfNeeded = false) {
  if (PLATFORM !== 'win32') {
    console.log(`[Firewall] No Windows rules on ${PLATFORM}.`);
    return false;
  }

  if (!isAdmin()) {
    if (elevateIfNeeded) {
      const cliPath = path.resolve(__dirname, '..', 'cli.js');
      execSync(`powershell -NoProfile -Command "Start-Process node -ArgumentList '\"${cliPath}\" firewall disable' -Verb RunAs -Wait"`, { stdio: 'inherit' });
      return true;
    }
    throw new Error('Administrator privileges required. Run in elevated terminal or pass --elevate.');
  }

  const status = getFirewallStatus();
  for (const ruleName of status.rules) {
    try {
      execSync(`netsh advfirewall firewall delete rule name="${ruleName}"`, { stdio: 'ignore' });
      console.log(`[OK] Removed firewall rule: ${ruleName}`);
    } catch {}
  }
  if (status.rules.length === 0) console.log('No ClaudePrivacyPatch firewall rules found.');
  return true;
}

module.exports = { isAdmin, getTargetBinaries, getFirewallStatus, enableFirewall, disableFirewall };

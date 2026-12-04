#!/usr/bin/env node
/**
 * claude-privacy-patch CLI
 * Cross-platform (Windows, macOS, Linux) in-place privacy, built-in Geo-Guard,
 * self-patching updater, and audit suite for Claude Desktop, Claude Science, and Claude Code CLI.
 */
if (process.versions.electron) {
  process.noAsar = true;
}

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync, spawnSync } = require('child_process');
const {
  PLATFORM,
  HOME,
  getShimDir,
  getFirstUserPathEntry,
  getWindowsSystemProxyStatus,
  readVersionInDir,
  findDesktopSources,
  getDesktopTarget,
  getSciencePaths,
  findClaudeCodeExe
} = require('./shared/platform');
const { DEFAULT_PROXY, DEFAULT_TIMEZONE, getSciencePrivacyEnv } = require('./shared/env-presets');
const { patchDesktop } = require('./claude-desktop/patch-desktop');
const { patchScience } = require('./claude-science/patch-science');
const { patchCode } = require('./claude-code/patch-code');
const { loadArchiveIndex, exportScienceArchive } = require('./claude-science/science-archive');
const { startScienceReader } = require('./claude-science/science-reader-server');
const { verifyEgress } = require('./shared/geo-guard');
const { getFirewallStatus, enableFirewall, disableFirewall } = require('./shared/firewall');
const { verifyDarwinAsarIntegrity, verifyMacAppSignature } = require('./shared/macos-sign');

const args = process.argv.slice(2);
const cmd = args[0] || 'help';
const sub = args[1] || '';

function getFlag(name, fallback) {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
}

function checkRegValue(keyPath, valueName) {
  try {
    const out = execSync(`reg query "${keyPath}" /v "${valueName}"`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
    return out.includes('0x1');
  } catch {
    return false;
  }
}

async function runDoctor() {
  console.log(`=== CLAUDE PRIVACY & ANTI-DETECT DOCTOR (${PLATFORM}) ===\n`);
  const shimDir = getShimDir();

  // 1. OS Enterprise Policies
  console.log('[1] OS Enterprise Policies:');
  if (PLATFORM === 'win32') {
    const deskTel = ['disableEssentialTelemetry', 'disableNonessentialTelemetry', 'disableNonessentialServices']
      .every(k => checkRegValue('HKCU\\SOFTWARE\\Policies\\Claude', k));
    const deskUpdLocked = checkRegValue('HKCU\\SOFTWARE\\Policies\\Claude', 'disableAutoUpdates');
    console.log(`    ${deskTel ? '[OK]' : '[MISSING]'} HKCU\\SOFTWARE\\Policies\\Claude telemetry=OFF | autoUpdates=${deskUpdLocked ? 'LOCKED' : 'ALLOWED'}`);

    const legacyCodeKeys = ['disableEssentialTelemetry', 'disableNonessentialTelemetry', 'disableNonessentialServices', 'disableAutoUpdates']
      .some(k => checkRegValue('HKCU\\SOFTWARE\\Policies\\ClaudeCode', k));
    console.log(`    ${legacyCodeKeys ? '[WARN] Stale unused DWORDs present in HKCU\\SOFTWARE\\Policies\\ClaudeCode' : '[OK] ClaudeCode configured natively via ~/.claude/settings.json & ~/.claude.json'}`);
  } else if (PLATFORM === 'darwin') {
    let ok = false;
    try {
      ok = execSync('defaults read com.anthropic.claudefordesktop disableEssentialTelemetry', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() === '1';
    } catch {}
    console.log(`    ${ok ? '[OK]' : '[WARN]'} macOS defaults com.anthropic.claudefordesktop`);
  } else {
    console.log('    [INFO] Linux enforces privacy/no-telemetry at runtime via loader.js & env vars.');
  }

  // 2. Claude Desktop + Fuses + ASAR deep check
  console.log('\n[2] Claude Desktop:');
  const dst = getDesktopTarget();
  const sources = findDesktopSources();
  const loaderPath = path.join(dst.enhancementsDir, 'loader.js');
  const preloadSpoofPath = path.join(dst.enhancementsDir, 'preload-spoof.js');
  const envPresetsPath = path.join(dst.enhancementsDir, 'env-presets.js');
  const geoCheckPath = path.join(dst.enhancementsDir, 'geo-check.js');
  const cfgPath = path.join(dst.enhancementsDir, 'config.json');

  console.log(`    [INFO] Mode: ${dst.inPlace ? `IN-PLACE (${dst.dir})` : `COPIED (${dst.dir})`}`);
  console.log(`    ${fs.existsSync(dst.exePath) ? '[OK]' : '[MISSING]'} binary (${dst.exePath})`);
  const shieldOk = fs.existsSync(loaderPath) && fs.existsSync(geoCheckPath) && fs.existsSync(preloadSpoofPath) && fs.existsSync(envPresetsPath);
  console.log(`    ${shieldOk ? '[OK]' : '[MISSING]'} in-process Geo-Guard + Privacy Shield + Preload Spoof`);
  console.log(`    ${fs.existsSync(cfgPath) ? '[OK]' : '[WARN]'} enhancements/config.json`);

  if (PLATFORM === 'win32' && sources.some(s => s.kind === 'msix') && dst.kind === 'squirrel') {
    console.log('    [WARN] Unpatched Microsoft Store MSIX package also installed (may appear in Windows Search).');
  } else if (PLATFORM === 'win32' && dst.kind === 'squirrel') {
    console.log('    [OK] No unpatched Store MSIX duplicate in Windows Search');
  }

  // Check userData claude_desktop_config.json hygiene
  const userDataDesktopCfg = PLATFORM === 'win32'
    ? path.join(process.env.APPDATA || '', 'Claude', 'claude_desktop_config.json')
    : PLATFORM === 'darwin'
      ? path.join(HOME, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
      : path.join(HOME, '.config', 'Claude', 'claude_desktop_config.json');
  if (fs.existsSync(userDataDesktopCfg)) {
    try {
      const dcfg = JSON.parse(fs.readFileSync(userDataDesktopCfg, 'utf8'));
      const prefs = (dcfg && dcfg.preferences) || {};
      const realHost = os.hostname().toLowerCase();
      const devName = String(prefs.remoteToolsDeviceName || '').toLowerCase();
      const cleanHost = !devName || (devName !== realHost && !/^win-[a-z0-9]+$|^desktop-[a-z0-9]+$/i.test(devName));
      const cleanLatch = prefs.errorReportsToIntakeLatched !== true;
      console.log(`    ${cleanHost && cleanLatch ? '[OK]' : '[WARN]'} userData claude_desktop_config.json hygiene (hostnameMasked=${cleanHost}, errorIntakeUnlatched=${cleanLatch})`);
    } catch {}
  }

  if (fs.existsSync(dst.exePath)) {
    try {
      const { getCurrentFuseWire, FuseV1Options, FuseState } = require('@electron/fuses');
      const fuseExe = PLATFORM === 'darwin' && dst.dir.endsWith('.app') ? dst.dir : dst.exePath;
      const wire = await getCurrentFuseWire(fuseExe);
      const asarOff = wire[FuseV1Options.EnableEmbeddedAsarIntegrityValidation] === FuseState.DISABLE;
      const onlyOff = wire[FuseV1Options.OnlyLoadAppFromAsar] === FuseState.DISABLE;
      console.log(`    ${asarOff && onlyOff ? '[OK]' : '[FAIL]'} Electron Fuses disabled (integrity=${asarOff}, onlyAsar=${onlyOff})`);
    } catch (e) {
      console.log(`    [WARN] Could not inspect Electron Fuses: ${e.message}`);
    }
  }

  if (PLATFORM === 'darwin' && fs.existsSync(dst.dir)) {
    try {
      const integrity = verifyDarwinAsarIntegrity(dst.dir);
      if (!integrity.present) {
        console.log('    [OK] Info.plist ElectronAsarIntegrity absent (fuse-disabled)');
      } else {
        console.log(`    ${integrity.ok ? '[OK]' : '[FAIL]'} Info.plist ElectronAsarIntegrity hash ${integrity.ok ? 'matches repacked app.asar' : 'mismatch'}`);
      }
    } catch (e) {
      console.log(`    [WARN] Could not inspect Info.plist ElectronAsarIntegrity: ${e.message}`);
    }

    const sig = verifyMacAppSignature(dst.dir);
    console.log(`    ${sig.valid ? (sig.quarantined ? '[WARN]' : '[OK]') : '[FAIL]'} macOS code signature ${sig.valid ? (sig.quarantined ? 'valid (com.apple.quarantine present)' : 'valid (inside-out ad-hoc)') : `invalid (${sig.error})`}`);
  }

  if (fs.existsSync(dst.asarPath)) {
    try {
      const asar = require('@electron/asar');
      const tmp = path.join(os.tmpdir(), `claude_doc_${Date.now()}`);
      asar.extractAll(dst.asarPath, tmp);

      let mainRel = path.join('.vite', 'build', 'index.pre.js');
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8'));
        if (pkg.main) mainRel = pkg.main;
      } catch {}

      const cacheCleared = !fs.existsSync(path.join(tmp, 'compile-cache'));
      const entrySrc = fs.readFileSync(path.join(tmp, mainRel), 'utf8');
      const entryHooked = entrySrc.includes('HOOK EXTERNAL') || entrySrc.includes('loader.js');
      const buildDir = path.dirname(path.join(tmp, mainRel));
      const jsFiles = fs.existsSync(buildDir) ? fs.readdirSync(buildDir).filter(f => f.endsWith('.js')) : [];
      let netStubbed = false;
      let didDisabled = false;
      for (const f of jsFiles) {
        const fp = path.join(buildDir, f);
        if (!fs.statSync(fp).isFile()) continue;
        const s = fs.readFileSync(fp, 'utf8');
        if (s.includes('()=>({})')) netStubbed = true;
        if (/00000000-0000-0000-0000-000000000000",[a-zA-Z0-9_$]+,[a-zA-Z0-9_$]+=!1/.test(s)) didDisabled = true;
      }
      fs.rmSync(tmp, { recursive: true, force: true });
      console.log(`    ${cacheCleared ? '[OK]' : '[WARN]'} app.asar compile-cache cleared`);
      console.log(`    ${entryHooked ? '[OK]' : '[FAIL]'} app.asar ${mainRel} hooked`);
      console.log(`    ${netStubbed ? '[OK]' : '[FAIL]'} app.asar networkInterfaces stubbed`);
      console.log(`    ${didDisabled ? '[OK]' : '[WARN]'} app.asar device-id flag disabled`);
    } catch (e) {
      console.log(`    [WARN] ASAR inspection error: ${e.message}`);
    }
  }

  const ver = readVersionInDir(dst.dir);
  if (ver) console.log(`    [OK] Patched version: ${ver}`);

  // 3. Claude Science
  console.log('\n[3] Claude Science:');
  const sp = getSciencePaths();
  const sciCliShim = path.join(shimDir, PLATFORM === 'win32' ? 'claude-science.cmd' : 'claude-science');
  let sciTelOff = false;
  if (fs.existsSync(sp.configFile)) {
    const rawToml = fs.readFileSync(sp.configFile, 'utf8');
    // Must appear before any [section] header
    const firstSec = rawToml.search(/^\s*\[/m);
    const topBlock = firstSec === -1 ? rawToml : rawToml.slice(0, firstSec);
    sciTelOff = /^\s*disable_telemetry\s*=\s*true\b/m.test(topBlock);
  }
  console.log(`    ${sciTelOff ? '[OK]' : '[WARN]'} ~/.claude-science/config.toml (top-level disable_telemetry = true)`);
  console.log(`    ${fs.existsSync(path.join(shimDir, 'launch-guarded.js')) ? '[OK]' : '[MISSING]'} GUI Geo-Guard launcher`);
  console.log(`    ${fs.existsSync(sciCliShim) ? '[OK]' : '[MISSING]'} CLI wrapper (${sciCliShim})`);
  const sciReaderShim = path.join(shimDir, PLATFORM === 'win32' ? 'claude-science-reader.cmd' : 'claude-science-reader');
  console.log(`    ${fs.existsSync(sciReaderShim) ? '[OK]' : '[INFO]'} Read-Only Archive viewer (${sciReaderShim})`);
  try {
    const idx = loadArchiveIndex({});
    console.log(`    [INFO] Local archive: ${idx.projects.length} projects, ${idx.chats.length} chats, ${idx.artifacts.length} files`);
  } catch {}

  if (PLATFORM === 'win32') {
    const sysProxy = getWindowsSystemProxyStatus();
    if (sysProxy && !sysProxy.enabled) {
      console.log('    [INFO] Windows WinINet System Proxy is OFF: Electron 42 OAuth popups rely on global TUN routing (daemon itself uses config.toml proxy).');
    } else if (sysProxy && sysProxy.enabled) {
      console.log(`    [OK] Windows WinINet System Proxy enabled (${sysProxy.server})`);
    }
  }

  // 4. Claude Code CLI
  console.log('\n[4] Claude Code CLI:');
  const codeSettings = path.join(HOME, '.claude', 'settings.json');
  const codeState = path.join(HOME, '.claude.json');
  const codeCliShim = path.join(shimDir, PLATFORM === 'win32' ? 'claude.cmd' : 'claude');
  const safeBin = path.join(shimDir, PLATFORM === 'win32' ? 'claude-safe.cmd' : 'claude-safe');
  const foundCode = findClaudeCodeExe();
  let codeEnvOk = false;
  if (fs.existsSync(codeSettings)) {
    try {
      const s = JSON.parse(fs.readFileSync(codeSettings, 'utf8'));
      const e = s.env || {};
      codeEnvOk = Boolean(e.HTTPS_PROXY && e.DISABLE_TELEMETRY === '1' && e.DISABLE_GROWTHBOOK === '1' && e.DISABLE_UPDATES === '1' && e.DO_NOT_TRACK === '1');
    } catch {}
  }
  let codeAutoOff = false;
  if (fs.existsSync(codeState)) {
    try {
      codeAutoOff = JSON.parse(fs.readFileSync(codeState, 'utf8')).autoUpdates === false;
    } catch {}
  }
  console.log(`    ${codeEnvOk ? '[OK]' : '[MISSING]'} ~/.claude/settings.json (proxy + telemetry + GrowthBook + auto-update env)`);
  console.log(`    ${codeAutoOff ? '[OK]' : '[WARN]'} ~/.claude.json (autoUpdates=false)`);
  console.log(`    ${fs.existsSync(codeCliShim) && fs.existsSync(safeBin) ? '[OK]' : '[MISSING]'} CLI wrappers (${codeCliShim} + claude-safe)`);
  console.log(`    ${foundCode ? `[OK] Real binary: ${foundCode}` : '[INFO] Standalone CLI binary not detected'}`);

  const firstPath = getFirstUserPathEntry();
  console.log(`    ${firstPath.toLowerCase() === shimDir.toLowerCase() ? '[OK]' : '[WARN]'} User PATH priority (${shimDir} is ${firstPath.toLowerCase() === shimDir.toLowerCase() ? 'first' : 'NOT first'})`);

  // 5. Firewall
  console.log('\n[5] Firewall UDP Kill-Switch:');
  const fw = getFirewallStatus();
  if (!fw.supported) {
    console.log(`    [INFO] Per-binary netsh rules are Windows-only; ${PLATFORM} relies on Chromium WebRTC/DNS locks.`);
  } else {
    console.log(`    ${fw.installed ? `[OK] Active (${fw.rules.length} rules)` : '[INFO] Not installed (optional: run "node cli.js firewall enable --elevate")'}`);
  }

  // 6. Live Proxy & Egress Geo Check
  let proxyUrl = DEFAULT_PROXY;
  try {
    if (fs.existsSync(cfgPath)) proxyUrl = JSON.parse(fs.readFileSync(cfgPath, 'utf8')).proxy || proxyUrl;
  } catch {}
  console.log(`\n[6] Live Egress Verification (${proxyUrl}):`);
  const egress = await verifyEgress(proxyUrl);
  if (egress.ok) {
    console.log(`    [OK] Egress IP: ${egress.ip} | Country: ${egress.country} ${egress.org ? `(${egress.org})` : ''}`);
  } else {
    console.log(`    [FAIL] ${egress.message}`);
  }
  console.log('');
}

async function runUpdate(target, opts) {
  const proxyUrl = opts.proxy || process.env.CLAUDE_PROXY || DEFAULT_PROXY;
  const timezone = opts.tz || DEFAULT_TIMEZONE;
  console.log(`=== SAFE UPDATE + RE-PATCH (${target} on ${PLATFORM}) ===`);
  const egress = await verifyEgress(proxyUrl);
  if (!egress.ok) {
    throw new Error(`Update aborted by Geo-Guard: ${egress.message}`);
  }
  console.log(`[Geo-Guard] Egress verified: ${egress.ip} (${egress.country})\n`);

  const proxyEnv = { ...process.env, ...getSciencePrivacyEnv({ proxy: proxyUrl, tz: timezone }) };

  if (target === 'desktop' || target === 'all') {
    console.log('[Update] Checking OS package manager for Claude Desktop update...');
    if (PLATFORM === 'win32') {
      spawnSync('winget', ['upgrade', 'Anthropic.Claude', '--accept-source-agreements', '--accept-package-agreements'], { stdio: 'inherit', env: proxyEnv });
    } else if (PLATFORM === 'darwin') {
      spawnSync('brew', ['upgrade', '--cask', 'claude'], { stdio: 'inherit', env: proxyEnv });
    } else {
      console.log('      Update Claude Desktop via your Linux package manager, then patchDesktop re-applies in-place.');
    }
    await patchDesktop({ ...opts, sync: true });
  }

  if (target === 'science' || target === 'all') {
    const sp = getSciencePaths();
    if (fs.existsSync(sp.cliPath)) {
      console.log('[Update] Running claude-science update via proxy...');
      spawnSync(sp.cliPath, ['update'], { stdio: 'inherit', env: proxyEnv });
    }
    await patchScience(opts);
  }

  if (target === 'code' || target === 'all') {
    const codeExe = findClaudeCodeExe();
    if (codeExe) {
      console.log('[Update] Running claude update via proxy...');
      spawnSync(codeExe, ['update'], { stdio: 'inherit', env: proxyEnv });
    }
    await patchCode(opts);
  }
}

function printHelp() {
  console.log(`claude-privacy-patch — Cross-Platform In-Place Privacy, Geo-Guard & Auto-Patch Suite

USAGE:
  node cli.js patch  <desktop|science|code|all> [--sync] [--no-kill] [--lock-updates] [--reset-ids] [--target-dir DIR] [--proxy URL] [--tz TZ] [--lang LANG]
  node cli.js update <desktop|science|code|all> [--proxy URL] [--tz TZ] [--lang LANG]
  node cli.js reader science [--port PORT] [--org-id ID] [--no-open]
  node cli.js export science [--out DIR] [--org-id ID] [--include-examples] [--include-ephemeral] [--include-tools] [--include-thinking]
  node cli.js doctor                             Full audit (Fuses, ASAR, Preloads, Policies, Shortcuts, PATH, Egress IP)
  node cli.js firewall <enable|disable|status> [--elevate]
`);
}

async function main() {
  const opts = {
    sync: args.includes('--sync'),
    noKill: args.includes('--no-kill'),
    resetIds: args.includes('--reset-ids'),
    lockUpdates: args.includes('--lock-updates') ? true : undefined,
    targetDir: getFlag('--target-dir', undefined),
    proxy: getFlag('--proxy', undefined),
    tz: getFlag('--tz', undefined),
    lang: getFlag('--lang', undefined)
  };

  if (cmd === 'patch') {
    if (sub === 'desktop') await patchDesktop(opts);
    else if (sub === 'science') await patchScience(opts);
    else if (sub === 'code') await patchCode(opts);
    else if (sub === 'all' || !sub) {
      await patchDesktop(opts);
      await patchScience(opts);
      await patchCode(opts);
    } else {
      printHelp();
      process.exit(1);
    }
  } else if (cmd === 'update') {
    const t = sub || 'all';
    if (!['desktop', 'science', 'code', 'all'].includes(t)) {
      printHelp();
      process.exit(1);
    }
    await runUpdate(t, opts);
  } else if (cmd === 'reader' || cmd === 'view') {
    if (sub && sub !== 'science') {
      console.error('Reader is currently supported for: science');
      process.exit(1);
    }
    await startScienceReader({
      port: parseInt(getFlag('--port', '0'), 10) || 0,
      orgId: getFlag('--org-id', ''),
      open: !args.includes('--no-open')
    });
  } else if (cmd === 'export') {
    if (sub && sub !== 'science') {
      console.error('Export is currently supported for: science');
      process.exit(1);
    }
    const res = exportScienceArchive({
      outDir: getFlag('--out', undefined),
      orgId: getFlag('--org-id', ''),
      includeExamples: args.includes('--include-examples'),
      includeEphemeral: args.includes('--include-ephemeral'),
      includeTools: args.includes('--include-tools'),
      includeThinking: args.includes('--include-thinking')
    });
    console.log('=== CLAUDE SCIENCE ARCHIVE EXPORT COMPLETE ===');
    console.log(`Organization: ${res.orgName}`);
    console.log(`Projects:     ${res.projectsCount}`);
    console.log(`Chats (.md):  ${res.chatsCount}`);
    console.log(`Files:        ${res.filesCount} (missing: ${res.missingFiles})`);
    console.log(`Output dir:   ${res.outDir}`);
    console.log(`Offline UI:   ${res.indexHtml}`);
  } else if (cmd === 'doctor' || cmd === 'status' || cmd === 'verify') {
    await runDoctor();
  } else if (cmd === 'firewall') {
    const elevate = args.includes('--elevate');
    if (sub === 'enable') enableFirewall(elevate);
    else if (sub === 'disable') disableFirewall(elevate);
    else {
      const fw = getFirewallStatus();
      if (!fw.supported) console.log(`Firewall netsh rules are Windows-only (current OS: ${PLATFORM}).`);
      else {
        console.log('Firewall UDP Kill-Switch:', fw.installed ? `ACTIVE (${fw.rules.length} rules)` : 'INACTIVE');
        for (const r of fw.rules) console.log(' -', r);
      }
    }
  } else {
    printHelp();
  }
}

main().catch(err => {
  console.error('ERROR:', err.message);
  process.exit(1);
});

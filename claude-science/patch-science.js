/**
 * Cross-Platform Claude Science Privacy, Proxy & Update-Lock Configurator
 * Works on Windows, macOS, and Linux.
 * - Sets top-level disable_telemetry = true, [network] proxy/no_proxy, and [update] auto_update = false
 * - Installs Geo-Guarded GUI & CLI launchers into ~/.claude-privacy/bin ahead of raw binaries in PATH
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const {
  PLATFORM,
  HOME,
  getShimDir,
  terminateProcess,
  getSciencePaths,
  applyEnterprisePolicies,
  createWindowsShortcut,
  ensureDirInFrontOfPath
} = require('../shared/platform');
const {
  DEFAULT_PROXY,
  DEFAULT_TIMEZONE,
  DEFAULT_NO_PROXY,
  getSciencePrivacyEnv
} = require('../shared/env-presets');

const REPO_ROOT = path.resolve(__dirname, '..');

function removeIfExists(filePath) {
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {}
}

async function patchScience(opts = {}) {
  const proxyUrl = opts.proxy || process.env.CLAUDE_PROXY || DEFAULT_PROXY;
  const timezone = opts.tz || DEFAULT_TIMEZONE;
  const sp = getSciencePaths();
  const shimDir = getShimDir();

  console.log(`=== CLAUDE SCIENCE PRIVACY & PROXY CONFIGURATOR (${PLATFORM}) ===`);
  console.log(`Proxy: ${proxyUrl} | Timezone: ${timezone}`);

  // 1. Stop running daemon/app cleanly
  console.log('[1/4] Stopping running Claude Science daemon (if active)...');
  try {
    if (fs.existsSync(sp.cliPath)) {
      execSync(`"${sp.cliPath}" stop`, { stdio: 'ignore' });
    }
  } catch {}
  await terminateProcess(['claude-science.exe', 'claude-science']);

  // 2. Write ~/.claude-science/config.toml (disable_telemetry MUST stay top-level before [sections])
  console.log('[2/4] Writing ~/.claude-science/config.toml...');
  fs.mkdirSync(sp.scienceDir, { recursive: true });
  const configToml = `disable_telemetry = true

[network]
proxy = "${proxyUrl}"
no_proxy = "${DEFAULT_NO_PROXY}"

[update]
auto_update = false

[conda]
ssl_no_revoke = true
`;
  fs.writeFileSync(sp.configFile, configToml, 'utf8');
  fs.writeFileSync(path.join(sp.scienceDir, 'privacy-patch.json'), JSON.stringify({ proxy: proxyUrl, timezone }, null, 2), 'utf8');
  console.log(`      Saved ${sp.configFile}`);

  // 3. Apply OS Enterprise Policies
  console.log('[3/4] Enforcing OS Enterprise Policies...');
  applyEnterprisePolicies('science');

  // 4. Install Geo-Guarded GUI & CLI wrappers into ~/.claude-privacy/bin ahead of PATH
  console.log(`[4/4] Installing Geo-Guarded launchers in ${shimDir}...`);
  fs.mkdirSync(shimDir, { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, 'shared', 'env-presets.js'), path.join(shimDir, 'env-presets.js'));
  fs.copyFileSync(path.join(REPO_ROOT, 'shared', 'geo-guard.js'), path.join(shimDir, 'geo-guard.js'));
  fs.copyFileSync(path.join(REPO_ROOT, 'shared', 'geo-check.js'), path.join(shimDir, 'geo-check.js'));
  fs.copyFileSync(path.join(REPO_ROOT, 'shared', 'launch-guarded.js'), path.join(shimDir, 'launch-guarded.js'));
  fs.copyFileSync(path.join(REPO_ROOT, 'shared', 'platform.js'), path.join(shimDir, 'platform.js'));
  fs.copyFileSync(path.join(__dirname, 'claude-science-safe.js'), path.join(shimDir, 'claude-science-safe.js'));
  fs.copyFileSync(path.join(__dirname, 'science-archive.js'), path.join(shimDir, 'science-archive.js'));
  fs.copyFileSync(path.join(__dirname, 'science-reader-ui.js'), path.join(shimDir, 'science-reader-ui.js'));
  fs.copyFileSync(path.join(__dirname, 'science-reader-server.js'), path.join(shimDir, 'science-reader-server.js'));

  if (PLATFORM === 'win32') {
    const cmdBody = '@echo off\r\nnode "%~dp0claude-science-safe.js" %*\r\n';
    const readerCmdBody = '@echo off\r\nnode "%~dp0science-reader-server.js" %*\r\n';
    fs.writeFileSync(path.join(shimDir, 'claude-science.cmd'), cmdBody, 'utf8');
    fs.writeFileSync(path.join(shimDir, 'claude-science-safe.cmd'), cmdBody, 'utf8');
    fs.writeFileSync(path.join(shimDir, 'claude-science-reader.cmd'), readerCmdBody, 'utf8');

    // Clean up legacy shims in ~/.local/bin and legacy scripts in Programs/ClaudeScience
    const legacyBin = path.join(HOME, '.local', 'bin');
    for (const stale of ['claude-science.cmd', 'claude-science-safe.cmd', 'claude-science-safe.js']) {
      removeIfExists(path.join(legacyBin, stale));
    }
    for (const stale of [
      'auto-patcher-science.js',
      'Update-And-Patch-Claude-Science.bat',
      'geo-check.js',
      'geo-guard.js',
      'launch-guarded.js',
      'run-claude-science.vbs'
    ]) {
      removeIfExists(path.join(sp.progDir, stale));
    }
    ensureDirInFrontOfPath(shimDir);
  } else {
    const sh = '#!/usr/bin/env bash\nexec node "$(dirname "$0")/claude-science-safe.js" "$@"\n';
    const readerSh = '#!/usr/bin/env bash\nexec node "$(dirname "$0")/science-reader-server.js" "$@"\n';
    fs.writeFileSync(path.join(shimDir, 'claude-science'), sh, { mode: 0o755 });
    fs.writeFileSync(path.join(shimDir, 'claude-science-safe'), sh, { mode: 0o755 });
    fs.writeFileSync(path.join(shimDir, 'claude-science-reader'), readerSh, { mode: 0o755 });
    ensureDirInFrontOfPath(shimDir);
  }

  if (!fs.existsSync(sp.exePath)) {
    console.warn(`      WARNING: Claude Science binary not found (${sp.exePath}). Install Claude Science first, then re-run.`);
  } else if (PLATFORM === 'win32') {
    const launchJs = path.join(shimDir, 'launch-guarded.js');
    const launcherVbs = path.join(shimDir, 'run-claude-science.vbs');
    const envFlags = Object.entries(getSciencePrivacyEnv({ proxy: proxyUrl, tz: timezone }))
      .map(([k, v]) => `--env ""${k}=${v}""`)
      .join(' ');
    const vbsLauncher = `Set oShell = CreateObject("WScript.Shell")
oShell.CurrentDirectory = "${sp.progDir}"
oShell.Run "node ""${launchJs}"" --target ""${sp.exePath}"" --cwd ""${sp.progDir}"" --proxy ""${proxyUrl}"" --title ""Claude Science"" ${envFlags}", 0, False
`;
    fs.writeFileSync(launcherVbs, vbsLauncher, 'utf8');

    const shortcuts = [
      path.join(HOME, 'Desktop', 'Claude Science.lnk'),
      path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Claude Science.lnk')
    ];
    for (const lnk of shortcuts) {
      createWindowsShortcut(lnk, {
        targetPath: 'wscript.exe',
        args: `"${launcherVbs}"`,
        workDir: sp.progDir,
        iconLocation: `${sp.exePath},0`,
        description: 'Claude Science (Proxy & Geo-Guard Protected)'
      });
    }
    createWindowsShortcut(
      path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Claude Science (Read-Only).lnk'),
      {
        targetPath: process.execPath,
        args: `"${path.join(shimDir, 'science-reader-server.js')}"`,
        workDir: shimDir,
        iconLocation: `${sp.exePath},0`,
        description: 'Claude Science Local Read-Only Archive Viewer'
      }
    );
    console.log('      Updated Desktop + Start Menu shortcuts ->', launcherVbs);
  } else if (PLATFORM === 'linux') {
    const appDir = path.join(HOME, '.local', 'share', 'applications');
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(
      path.join(appDir, 'claude-science-patched.desktop'),
      `[Desktop Entry]\nName=Claude Science (Privacy Guarded)\nExec=${path.join(shimDir, 'claude-science-safe')} %u\nType=Application\nTerminal=false\nCategories=Science;Education;\n`
    );
  }

  console.log('=== CLAUDE SCIENCE CONFIGURATION COMPLETE ===\n');
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const getArg = (name, fb) => {
    const i = args.indexOf(name);
    return i !== -1 && args[i + 1] ? args[i + 1] : fb;
  };
  patchScience({
    proxy: getArg('--proxy', undefined),
    tz: getArg('--tz', undefined)
  }).catch(err => {
    console.error('ERROR:', err.message);
    process.exit(1);
  });
}

module.exports = { patchScience };

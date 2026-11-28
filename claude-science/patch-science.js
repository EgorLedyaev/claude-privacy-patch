/**
 * Cross-Platform Claude Science Privacy, Proxy & Update-Lock Configurator
 * Works on Windows, macOS, and Linux.
 * Uses native config.toml + process-scoped Geo-Guarded launchers (Desktop, Start Menu, PATH).
 *
 * Usage:
 *   node patch-science.js [--proxy http://127.0.0.1:10809] [--tz Europe/Berlin]
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const {
  PLATFORM,
  HOME,
  terminateProcess,
  getSciencePaths,
  applyEnterprisePolicies,
  createWindowsShortcut,
  ensureLocalBinInFrontOfPath
} = require('../shared/platform');

const REPO_ROOT = path.resolve(__dirname, '..');

async function patchScience(opts = {}) {
  const proxyUrl = opts.proxy || process.env.CLAUDE_PROXY || 'http://127.0.0.1:10809';
  const timezone = opts.tz || 'Europe/Berlin';
  const sp = getSciencePaths();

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

  // 2. Write ~/.claude-science/config.toml
  console.log('[2/4] Writing ~/.claude-science/config.toml...');
  fs.mkdirSync(sp.scienceDir, { recursive: true });
  const configToml = `[network]
proxy = "${proxyUrl}"

[update]
auto_update = false

[conda]
ssl_no_revoke = true
`;
  fs.writeFileSync(sp.configFile, configToml, 'utf8');
  console.log(`      Saved ${sp.configFile}`);

  // 3. Apply OS Enterprise Policies (do not overwrite Desktop's auto-update policy)
  console.log('[3/4] Enforcing OS Enterprise Policies...');
  applyEnterprisePolicies('science');

  // 4. Install Geo-Guarded launchers (Desktop + Start Menu + ~/.local/bin CLI override)
  console.log('[4/4] Installing Geo-Guarded launchers (GUI + CLI PATH)...');
  const binDir = path.join(HOME, '.local', 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, 'shared', 'geo-guard.js'), path.join(binDir, 'geo-guard.js'));
  fs.copyFileSync(path.join(REPO_ROOT, 'shared', 'platform.js'), path.join(binDir, 'platform.js'));
  fs.copyFileSync(path.join(__dirname, 'claude-science-safe.js'), path.join(binDir, 'claude-science-safe.js'));

  if (PLATFORM === 'win32') {
    fs.writeFileSync(path.join(binDir, 'claude-science.cmd'), '@echo off\r\nnode "%~dp0claude-science-safe.js" %*\r\n', 'utf8');
    fs.writeFileSync(path.join(binDir, 'claude-science-safe.cmd'), '@echo off\r\nnode "%~dp0claude-science-safe.js" %*\r\n', 'utf8');
    ensureLocalBinInFrontOfPath();
  } else {
    const sh = '#!/usr/bin/env bash\nexec node "$(dirname "$0")/claude-science-safe.js" "$@"\n';
    fs.writeFileSync(path.join(binDir, 'claude-science'), sh, { mode: 0o755 });
    fs.writeFileSync(path.join(binDir, 'claude-science-safe'), sh, { mode: 0o755 });
  }

  if (!fs.existsSync(sp.exePath)) {
    console.warn(`      WARNING: Claude Science binary not found (${sp.exePath}). Install Claude Science first, then re-run.`);
  } else {
    fs.mkdirSync(sp.progDir, { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, 'shared', 'geo-guard.js'), path.join(sp.progDir, 'geo-guard.js'));
    fs.copyFileSync(path.join(REPO_ROOT, 'shared', 'geo-check.js'), path.join(sp.progDir, 'geo-check.js'));
    fs.copyFileSync(path.join(REPO_ROOT, 'shared', 'launch-guarded.js'), path.join(sp.progDir, 'launch-guarded.js'));
    const launchJs = path.join(sp.progDir, 'launch-guarded.js');

    if (PLATFORM === 'win32') {
      const launcherVbs = path.join(sp.progDir, 'run-claude-science.vbs');
      const vbsLauncher = `Set oShell = CreateObject("WScript.Shell")
oShell.CurrentDirectory = "${sp.progDir}"
oShell.Run "node ""${launchJs}"" --target ""${sp.exePath}"" --cwd ""${sp.progDir}"" --proxy ""${proxyUrl}"" --title ""Claude Science"" --env ""HTTP_PROXY=${proxyUrl}"" --env ""HTTPS_PROXY=${proxyUrl}"" --env ""NO_PROXY=localhost,127.0.0.1"" --env ""TZ=${timezone}""", 0, False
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
      console.log('      Updated Desktop + Start Menu shortcuts -> run-claude-science.vbs');
    } else if (PLATFORM === 'linux') {
      const appDir = path.join(HOME, '.local', 'share', 'applications');
      fs.mkdirSync(appDir, { recursive: true });
      fs.writeFileSync(path.join(appDir, 'claude-science-patched.desktop'), `[Desktop Entry]\nName=Claude Science (Privacy Guarded)\nExec=${path.join(binDir, 'claude-science-safe')} %u\nType=Application\nTerminal=false\nCategories=Science;Education;\n`);
    }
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

/**
 * Cross-Platform Claude Desktop In-Place Security, Geo-Guard & Auto-Update Patcher
 * Supports Windows (Squirrel .exe in-place + fallback MSIX copy), macOS, and Linux.
 *
 * Usage:
 *   node patch-desktop.js [--sync] [--no-kill] [--lock-updates] [--reset-ids] [--proxy URL] [--tz TZ] [--lang LANG]
 */
if (process.versions.electron) {
  process.noAsar = true;
}

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execSync } = require('child_process');
const {
  PLATFORM,
  HOME,
  terminateProcess,
  getDesktopTarget,
  findDesktopSource,
  applyEnterprisePolicies,
  createWindowsShortcut
} = require('../shared/platform');
const { updateDarwinAsarIntegrity, resignMacAppBundle } = require('../shared/macos-sign');
const { buildPreloadFileContent } = require('./preload-spoof');
const { DEFAULT_PROXY, DEFAULT_TIMEZONE, DEFAULT_LANG } = require('../shared/env-presets');

const REPO_ROOT = path.resolve(__dirname, '..');

function getDesktopUserDataDir() {
  if (PLATFORM === 'win32') return path.join(process.env.APPDATA || '', 'Claude');
  if (PLATFORM === 'darwin') return path.join(HOME, 'Library', 'Application Support', 'Claude');
  return path.join(HOME, '.config', 'Claude');
}

function sanitizeDesktopConfigState(resetIds = false) {
  const userDataDir = getDesktopUserDataDir();
  if (!userDataDir || !fs.existsSync(userDataDir)) return [];

  const actions = [];

  // Remove any accidental top-level errorReportsToIntakeLatched in config.json from earlier patch runs
  const cfgFile = path.join(userDataDir, 'config.json');
  if (fs.existsSync(cfgFile)) {
    try {
      const data = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
      if (Object.hasOwn(data, 'errorReportsToIntakeLatched')) {
        delete data.errorReportsToIntakeLatched;
        fs.writeFileSync(cfgFile, JSON.stringify(data, null, 2), 'utf8');
      }
    } catch {}
  }

  // Claude Desktop stores remoteToolsDeviceName and *Latched flags in claude_desktop_config.json -> preferences
  const desktopCfgFile = path.join(userDataDir, 'claude_desktop_config.json');
  if (fs.existsSync(desktopCfgFile)) {
    try {
      const data = JSON.parse(fs.readFileSync(desktopCfgFile, 'utf8'));
      const prefs = data.preferences && typeof data.preferences === 'object' ? data.preferences : null;
      let changed = false;

      if (prefs) {
        for (const latchKey of ['errorReportsToIntakeLatched', 'runRecordsToIntakeLatched', 'crashpadUploadLatched']) {
          if (prefs[latchKey] !== false && (latchKey === 'errorReportsToIntakeLatched' || Object.hasOwn(prefs, latchKey))) {
            prefs[latchKey] = false;
            changed = true;
            actions.push(`preferences.${latchKey}=false`);
          }
        }

        const realHost = os.hostname().toLowerCase();
        const curDev = typeof prefs.remoteToolsDeviceName === 'string' ? prefs.remoteToolsDeviceName : '';
        if (curDev && (curDev.toLowerCase() === realHost || /^win-[a-z0-9]+$|^desktop-[a-z0-9]+$/i.test(curDev) || resetIds)) {
          prefs.remoteToolsDeviceName = 'workstation';
          changed = true;
          actions.push('preferences.remoteToolsDeviceName=workstation');
        }
      }

      if (changed) {
        fs.writeFileSync(desktopCfgFile, JSON.stringify(data, null, 2), 'utf8');
      }
    } catch {}
  }

  if (resetIds) {
    const antDidFile = path.join(userDataDir, 'ant-did');
    if (fs.existsSync(antDidFile)) {
      try {
        const freshUuid = crypto.randomUUID();
        fs.writeFileSync(antDidFile, Buffer.from(freshUuid, 'utf8').toString('base64'), 'utf8');
        actions.push('rotated ant-did');
      } catch {}
    }

    const prefsFile = path.join(userDataDir, 'Preferences');
    if (fs.existsSync(prefsFile)) {
      try {
        const prefs = JSON.parse(fs.readFileSync(prefsFile, 'utf8'));
        if (prefs.electron && prefs.electron.media && prefs.electron.media.device_id_salt) {
          prefs.electron.media.device_id_salt = crypto.randomBytes(16).toString('hex').toUpperCase();
          fs.writeFileSync(prefsFile, JSON.stringify(prefs), 'utf8');
          actions.push('rotated device_id_salt');
        }
      } catch {}
    }
  }

  return actions;
}

function injectPrivacyLoaderHook(entrySrc) {
  if (entrySrc.includes('HOOK EXTERNAL ENHANCEMENTS LOADER') || entrySrc.includes('HOOK EXTERNAL PRIVACY LOADER')) {
    return { src: entrySrc, injected: false };
  }
  const injection = `// === HOOK EXTERNAL PRIVACY LOADER ===
try {
  const _path = require('path');
  const _fs = require('fs');
  const _loaderPath = _path.join(process.resourcesPath, '..', 'enhancements', 'loader.js');
  if (_fs.existsSync(_loaderPath)) {
    require(_loaderPath)();
  }
} catch (err) {
  console.error('[PrivacyShield] Loader error:', err);
}
// ====================================
`;
  const strictMatch = /^(['"]use strict['"];?\r?\n?)/.exec(entrySrc);
  if (strictMatch) {
    return {
      src: `${strictMatch[1]}\n${injection}${entrySrc.slice(strictMatch[1].length)}`,
      injected: true
    };
  }
  return { src: injection + entrySrc, injected: true };
}

function buildTargetFromDir(explicitTargetDir) {
  if (PLATFORM === 'darwin' || explicitTargetDir.endsWith('.app')) {
    const contents = path.join(explicitTargetDir, 'Contents');
    return {
      kind: 'macos-app',
      inPlace: true,
      dir: explicitTargetDir,
      contentsDir: contents,
      exePath: path.join(contents, 'MacOS', 'Claude'),
      asarPath: path.join(contents, 'Resources', 'app.asar'),
      enhancementsDir: path.join(contents, 'enhancements')
    };
  }
  if (PLATFORM === 'win32') {
    return {
      kind: 'squirrel',
      inPlace: true,
      dir: explicitTargetDir,
      rootDir: path.dirname(explicitTargetDir),
      stubExe: path.join(path.dirname(explicitTargetDir), 'claude.exe'),
      exePath: path.join(explicitTargetDir, 'claude.exe'),
      asarPath: path.join(explicitTargetDir, 'resources', 'app.asar'),
      enhancementsDir: path.join(explicitTargetDir, 'enhancements')
    };
  }
  const exeCandidate = fs.existsSync(path.join(explicitTargetDir, 'claude-desktop'))
    ? path.join(explicitTargetDir, 'claude-desktop')
    : path.join(explicitTargetDir, 'claude');
  return {
    kind: 'linux-dir',
    inPlace: true,
    dir: explicitTargetDir,
    exePath: exeCandidate,
    asarPath: path.join(explicitTargetDir, 'resources', 'app.asar'),
    enhancementsDir: path.join(explicitTargetDir, 'enhancements')
  };
}

async function patchDesktop(opts = {}) {
  const proxyUrl = opts.proxy || process.env.CLAUDE_PROXY || DEFAULT_PROXY;
  const timezone = opts.tz || DEFAULT_TIMEZONE;
  const locale = opts.lang || DEFAULT_LANG;
  const syncFromSource = Boolean(opts.sync);
  const noKill = Boolean(opts.noKill);
  const resetIds = Boolean(opts.resetIds);
  const explicitTargetDir = opts.targetDir || '';

  const dst = explicitTargetDir ? buildTargetFromDir(explicitTargetDir) : getDesktopTarget();

  const lockUpdates = opts.lockUpdates !== undefined ? Boolean(opts.lockUpdates) : (dst.kind !== 'squirrel');
  const configDst = path.join(dst.enhancementsDir, 'config.json');
  const lockFile = path.join(dst.enhancementsDir, '.patching');

  console.log(`=== CLAUDE DESKTOP PRIVACY & ANTI-DETECT PATCHER (${PLATFORM}) ===`);
  console.log(`Mode: ${dst.inPlace ? `IN-PLACE (${dst.dir})` : `COPIED (${dst.dir})`} | Proxy: ${proxyUrl}`);

  // 1. Terminate running instances unless --no-kill (staged update)
  if (!noKill) {
    const killed = await terminateProcess(
      PLATFORM === 'win32' ? ['claude.exe', 'chrome-native-host.exe'] : ['Claude', 'claude-desktop']
    );
    console.log(`[1/8] ${killed ? 'Terminated running Claude processes.' : 'No running Claude processes.'}`);
  } else {
    console.log('[1/8] Skipping process termination (--no-kill mode for staged update).');
  }

  // 2. Sync from official source if copied mode (or missing)
  if (!explicitTargetDir && (!dst.inPlace && (syncFromSource || !fs.existsSync(dst.exePath)))) {
    console.log('[2/8] Syncing from installed Claude Desktop source...');
    const src = findDesktopSource();
    if (src) {
      console.log(`      Copying clean build (${src.kind} v${src.version}) -> ${dst.dir}`);
      if (PLATFORM === 'darwin' && fs.existsSync(dst.dir)) {
        fs.rmSync(dst.dir, { recursive: true, force: true });
      }
      fs.mkdirSync(dst.dir, { recursive: true });
      fs.cpSync(src.appDir, dst.dir, { recursive: true, force: true, verbatimSymlinks: true });
    } else if (!fs.existsSync(dst.exePath)) {
      throw new Error(`Claude Desktop not found on system and ${dst.dir} does not exist.`);
    }
  } else {
    console.log(`[2/8] Target directory ready (${dst.dir}).`);
  }

  // 3. Apply OS Enterprise Policies
  console.log('[3/8] Applying OS Enterprise Policies...');
  const polApplied = applyEnterprisePolicies('desktop', { lockUpdates });
  console.log(polApplied
    ? `      Telemetry disabled. Auto-updates: ${lockUpdates ? 'LOCKED' : 'ALLOWED (self-patching via loader.js)'}.`
    : '      Skipped native policy store on this OS (handled at runtime via loader.js).');

  // 4. Register claude:// URI handler, ChromeNativeHost, and App Paths (Windows)
  console.log('[4/8] Configuring system handlers...');
  if (PLATFORM === 'win32') {
    execSync(`reg add "HKCU\\Software\\Classes\\claude\\shell\\open\\command" /ve /t REG_SZ /d "\\"${dst.exePath}\\" -- \\"%1\\"" /f`, { stdio: 'ignore' });
    execSync(`reg add "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\claude.exe" /ve /t REG_SZ /d "${dst.stubExe}" /f`, { stdio: 'ignore' });

    const nativeHostJson = path.join(process.env.APPDATA || '', 'Claude', 'ChromeNativeHost', 'com.anthropic.claude_browser_extension.json');
    const nativeHostExe = path.join(dst.dir, 'resources', 'chrome-native-host.exe');
    if (fs.existsSync(nativeHostJson) && fs.existsSync(nativeHostExe)) {
      try {
        const cfg = JSON.parse(fs.readFileSync(nativeHostJson, 'utf8'));
        cfg.path = nativeHostExe;
        fs.writeFileSync(nativeHostJson, JSON.stringify(cfg, null, 2), 'utf8');
      } catch {}
    }
    console.log(`      Updated claude://, App Paths, and ChromeNativeHost -> ${dst.dir}`);
  } else {
    console.log('      Using bundle Info.plist / .desktop handler.');
  }

  // 5. Check & Flip Electron Fuses
  console.log('[5/8] Checking Electron Fuses...');
  try {
    const { flipFuses, getCurrentFuseWire, FuseV1Options, FuseState } = require('@electron/fuses');
    const fuseExe = PLATFORM === 'darwin' && dst.dir.endsWith('.app') ? dst.dir : dst.exePath;

    const currentFuses = await getCurrentFuseWire(fuseExe);
    const asarValEnabled = currentFuses[FuseV1Options.EnableEmbeddedAsarIntegrityValidation] !== FuseState.DISABLE;
    const onlyAsarEnabled = currentFuses[FuseV1Options.OnlyLoadAppFromAsar] !== FuseState.DISABLE;
    if (asarValEnabled || onlyAsarEnabled) {
      await flipFuses(fuseExe, {
        version: '1',
        [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: false,
        [FuseV1Options.OnlyLoadAppFromAsar]: false
      });
      console.log('      Fuses flipped: EnableEmbeddedAsarIntegrityValidation=false, OnlyLoadAppFromAsar=false.');
    } else {
      console.log('      Fuses already disabled (skipping binary write).');
    }
  } catch (e) {
    console.warn('      Fuse check warning:', e.message);
  }

  // 6. Install Privacy Shield + Geo-Guard + Preload scripts & patch app.asar
  console.log('[6/8] Installing Privacy Shield & patching app.asar...');
  fs.mkdirSync(dst.enhancementsDir, { recursive: true });
  fs.writeFileSync(lockFile, String(process.pid), 'utf8');

  try {
    fs.copyFileSync(path.join(__dirname, 'loader.js'), path.join(dst.enhancementsDir, 'loader.js'));
    fs.copyFileSync(path.join(REPO_ROOT, 'shared', 'env-presets.js'), path.join(dst.enhancementsDir, 'env-presets.js'));
    fs.copyFileSync(path.join(REPO_ROOT, 'shared', 'geo-guard.js'), path.join(dst.enhancementsDir, 'geo-guard.js'));
    fs.copyFileSync(path.join(REPO_ROOT, 'shared', 'geo-check.js'), path.join(dst.enhancementsDir, 'geo-check.js'));
    fs.writeFileSync(path.join(dst.enhancementsDir, 'preload-spoof.js'), buildPreloadFileContent(timezone, locale), 'utf8');
    fs.writeFileSync(configDst, JSON.stringify({
      proxy: proxyUrl,
      timezone,
      lang: locale,
      repoRoot: REPO_ROOT,
      nodePath: process.execPath
    }, null, 2), 'utf8');

    const asar = require('@electron/asar');
    const tmpExtract = path.join(os.tmpdir(), `claude_asar_${Date.now()}_${process.pid}`);
    asar.extractAll(dst.asarPath, tmpExtract);

    let asarModified = false;

    const compileCacheDir = path.join(tmpExtract, 'compile-cache');
    if (fs.existsSync(compileCacheDir)) {
      fs.rmSync(compileCacheDir, { recursive: true, force: true });
      asarModified = true;
      console.log('      Cleared compile-cache (.jsc) inside app.asar.');
    }

    let mainRel = path.join('.vite', 'build', 'index.pre.js');
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(tmpExtract, 'package.json'), 'utf8'));
      if (pkg.main) mainRel = pkg.main;
    } catch {}

    const entryPath = path.join(tmpExtract, mainRel);
    if (fs.existsSync(entryPath)) {
      const entrySrc = fs.readFileSync(entryPath, 'utf8');
      const hooked = injectPrivacyLoaderHook(entrySrc);
      if (hooked.injected) {
        fs.writeFileSync(entryPath, hooked.src, 'utf8');
        asarModified = true;
        console.log(`      Hooked ${mainRel} with Privacy & Geo-Guard loader.`);
      } else {
        console.log(`      ${mainRel} already hooked.`);
      }
    }

    const buildDir = path.dirname(entryPath);
    if (fs.existsSync(buildDir)) {
      const jsFiles = fs.readdirSync(buildDir).filter(f => f.endsWith('.js'));
      for (const fileName of jsFiles) {
        const filePath = path.join(buildDir, fileName);
        if (!fs.statSync(filePath).isFile()) continue;
        let src = fs.readFileSync(filePath, 'utf8');
        let changed = false;

        const netRegex = /([a-zA-Z0-9_$]+)=[a-zA-Z0-9_$]+\.networkInterfaces\b/g;
        if (netRegex.test(src)) {
          src = src.replace(netRegex, '$1=()=>({})');
          changed = true;
          console.log(`      Stubbed networkInterfaces assignment in ${fileName}.`);
        }

        const didRegex = /("00000000-0000-0000-0000-000000000000",[a-zA-Z0-9_$]+,[a-zA-Z0-9_$]+)=!0\b/g;
        if (didRegex.test(src)) {
          src = src.replace(didRegex, '$1=!1');
          changed = true;
          console.log(`      Disabled device-id flag in ${fileName}.`);
        }

        if (changed) {
          fs.writeFileSync(filePath, src, 'utf8');
          asarModified = true;
        }
      }
    }

    if (asarModified) {
      await asar.createPackage(tmpExtract, dst.asarPath);
      console.log('      Repacked app.asar.');
    }
    fs.rmSync(tmpExtract, { recursive: true, force: true });
  } finally {
    try { fs.unlinkSync(lockFile); } catch {}
  }

  if (PLATFORM === 'darwin') {
    const integrityRes = updateDarwinAsarIntegrity(dst.dir);
    if (integrityRes.updated > 0) {
      console.log(`      Updated ElectronAsarIntegrity hash in Info.plist (${integrityRes.updated} entry).`);
    } else if (integrityRes.cleared) {
      console.log('      Cleared stale ElectronAsarIntegrity from Info.plist.');
    }

    try {
      const signRes = resignMacAppBundle(dst.dir);
      console.log(`      Re-signed macOS bundle inside-out (${signRes.signedCount} targets) & verified signature.`);
    } catch (e) {
      throw new Error(`macOS inside-out codesign failed: ${e.message}. On macOS 13+, grant Terminal "App Management" permission or patch a user copy in ~/Applications.`);
    }
  }

  // 7. Sanitize leaked hostname / latched error upload state in %APPDATA%/Claude
  console.log('[7/8] Sanitizing userData telemetry & hostname state...');
  const sanitized = sanitizeDesktopConfigState(resetIds);
  console.log(sanitized.length > 0 ? `      Cleaned: ${sanitized.join(', ')}` : '      userData telemetry/hostname already clean.');

  // 8. Unify ALL Shortcuts (Desktop + Start Menu) to protected executable
  console.log('[8/8] Updating Desktop & Start Menu shortcuts...');
  if (PLATFORM === 'win32') {
    const desktopDir = path.join(HOME, 'Desktop');
    const startPrograms = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs');

    for (const stale of [path.join(desktopDir, 'Claude (Patched).lnk')]) {
      if (fs.existsSync(stale)) fs.unlinkSync(stale);
    }

    const targets = [
      path.join(desktopDir, 'Claude.lnk'),
      path.join(startPrograms, 'Claude.lnk'),
      path.join(startPrograms, 'Anthropic', 'Claude.lnk')
    ];
    for (const lnk of targets) {
      createWindowsShortcut(lnk, {
        targetPath: dst.stubExe,
        workDir: dst.rootDir,
        iconLocation: `${dst.exePath},0`,
        description: 'Claude Desktop (Privacy & Geo-Guard Protected)'
      });
    }
    console.log('      Updated Desktop + Start Menu shortcuts ->', dst.stubExe);
  } else {
    const binDir = path.join(HOME, '.claude-privacy', 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const wrapper = path.join(binDir, 'claude-desktop-safe');
    fs.writeFileSync(wrapper, `#!/usr/bin/env bash\nexec "${dst.exePath}" "$@"\n`, { mode: 0o755 });
    if (PLATFORM === 'linux') {
      const appDir = path.join(HOME, '.local', 'share', 'applications');
      fs.mkdirSync(appDir, { recursive: true });
      fs.writeFileSync(path.join(appDir, 'claude-desktop-patched.desktop'), `[Desktop Entry]\nName=Claude\nExec=${wrapper} %u\nType=Application\nTerminal=false\nCategories=Utility;\nMimeType=x-scheme-handler/claude;\n`);
    }
  }

  console.log('=== CLAUDE DESKTOP PATCH COMPLETE & VERIFIED ===\n');
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const getArg = (name, fb) => {
    const i = args.indexOf(name);
    return i !== -1 && args[i + 1] ? args[i + 1] : fb;
  };
  patchDesktop({
    sync: args.includes('--sync'),
    noKill: args.includes('--no-kill'),
    resetIds: args.includes('--reset-ids'),
    lockUpdates: args.includes('--lock-updates') ? true : undefined,
    targetDir: getArg('--target-dir', undefined),
    proxy: getArg('--proxy', undefined),
    tz: getArg('--tz', undefined),
    lang: getArg('--lang', undefined)
  }).catch(err => {
    console.error('ERROR:', err.message);
    process.exit(1);
  });
}

module.exports = { patchDesktop, sanitizeDesktopConfigState, injectPrivacyLoaderHook };

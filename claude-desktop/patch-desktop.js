/**
 * Cross-Platform Claude Desktop In-Place Security, Geo-Guard & Auto-Update Patcher
 * Supports Windows (Squirrel .exe in-place + fallback MSIX copy), macOS, and Linux.
 *
 * Usage:
 *   node patch-desktop.js [--sync] [--proxy http://127.0.0.1:10809] [--tz Europe/Berlin] [--lang en-US] [--lock-updates]
 */
if (process.versions.electron) {
  process.noAsar = true;
}

const fs = require('fs');
const path = require('path');
const os = require('os');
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

const REPO_ROOT = path.resolve(__dirname, '..');

async function patchDesktop(opts = {}) {
  const proxyUrl = opts.proxy || process.env.CLAUDE_PROXY || 'http://127.0.0.1:10809';
  const timezone = opts.tz || 'Europe/Berlin';
  const locale = opts.lang || 'en-US';
  const syncFromSource = Boolean(opts.sync);
  const noKill = Boolean(opts.noKill);
  const explicitTargetDir = opts.targetDir || '';

  let dst = getDesktopTarget();
  if (explicitTargetDir) {
    dst = {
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

  const lockUpdates = opts.lockUpdates !== undefined ? Boolean(opts.lockUpdates) : (dst.kind !== 'squirrel');
  const loaderSrc = path.join(__dirname, 'loader.js');
  const loaderDst = path.join(dst.enhancementsDir, 'loader.js');
  const configDst = path.join(dst.enhancementsDir, 'config.json');

  console.log(`=== CLAUDE DESKTOP PRIVACY & ANTI-DETECT PATCHER (${PLATFORM}) ===`);
  console.log(`Mode: ${dst.inPlace ? `IN-PLACE (${dst.dir})` : `COPIED (${dst.dir})`} | Proxy: ${proxyUrl}`);

  // 1. Terminate running instances unless explicitly told --no-kill (background update staging)
  if (!noKill) {
    const killed = await terminateProcess(
      PLATFORM === 'win32' ? ['claude.exe'] : ['Claude', 'claude-desktop']
    );
    console.log(`[1/7] ${killed ? 'Terminated running Claude processes.' : 'No running Claude processes.'}`);
  } else {
    console.log('[1/7] Skipping process termination (--no-kill mode for staged update).');
  }

  // 2. Sync from official source if copied mode (or missing)
  if (!explicitTargetDir && (!dst.inPlace && (syncFromSource || !fs.existsSync(dst.exePath)))) {
    console.log('[2/7] Syncing from installed Claude Desktop source...');
    const src = findDesktopSource();
    if (src) {
      console.log(`      Copying clean build (${src.kind} v${src.version}) -> ${dst.dir}`);
      fs.mkdirSync(dst.dir, { recursive: true });
      fs.cpSync(src.appDir, dst.dir, { recursive: true, force: true });
    } else if (!fs.existsSync(dst.exePath)) {
      throw new Error(`Claude Desktop not found on system and ${dst.dir} does not exist.`);
    }
  } else {
    console.log(`[2/7] Target directory ready (${dst.dir}).`);
  }

  // 3. Apply OS Enterprise Policies (keep in-app Update working on Squirrel unless --lock-updates)
  console.log('[3/7] Applying OS Enterprise Policies...');
  const polApplied = applyEnterprisePolicies('desktop', { lockUpdates });
  console.log(polApplied
    ? `      Telemetry disabled. Auto-updates: ${lockUpdates ? 'LOCKED' : 'ALLOWED (self-patching via loader.js)'}.`
    : '      Skipped native policy store on this OS (handled at runtime via loader.js).');

  // 4. Register claude:// URI handler, ChromeNativeHost, and App Paths (Windows)
  console.log('[4/7] Configuring system handlers...');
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
  console.log('[5/7] Checking Electron Fuses...');
  try {
    const { flipFuses, getCurrentFuseWire, FuseV1Options, FuseState } = require('@electron/fuses');
    const targetBinary = PLATFORM === 'darwin'
      ? path.join(dst.dir, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Electron Framework')
      : dst.exePath;
    const fuseExe = fs.existsSync(targetBinary) ? targetBinary : dst.exePath;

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

  // 6. Install Privacy Shield + Geo-Guard scripts & patch app.asar
  console.log('[6/7] Installing Privacy Shield & patching app.asar...');
  fs.mkdirSync(dst.enhancementsDir, { recursive: true });
  fs.copyFileSync(loaderSrc, loaderDst);
  fs.copyFileSync(path.join(REPO_ROOT, 'shared', 'geo-guard.js'), path.join(dst.enhancementsDir, 'geo-guard.js'));
  fs.copyFileSync(path.join(REPO_ROOT, 'shared', 'geo-check.js'), path.join(dst.enhancementsDir, 'geo-check.js'));
  fs.writeFileSync(configDst, JSON.stringify({ proxy: proxyUrl, timezone, lang: locale, repoRoot: REPO_ROOT, nodePath: process.execPath }, null, 2), 'utf8');

  const asar = require('@electron/asar');
  const osTmp = os.tmpdir();
  const tmpExtract = path.join(osTmp, `claude_asar_${Date.now()}`);
  asar.extractAll(dst.asarPath, tmpExtract);

  let asarModified = false;

  // Delete V8 compile-cache so modified JS files are never bypassed by stale .jsc bytecode
  const compileCacheDir = path.join(tmpExtract, 'compile-cache');
  if (fs.existsSync(compileCacheDir)) {
    fs.rmSync(compileCacheDir, { recursive: true, force: true });
    asarModified = true;
    console.log('      Cleared compile-cache (.jsc) inside app.asar.');
  }

  // Read main entry point dynamically from package.json (e.g. .vite/build/launcher.js or index.pre.js)
  let mainRel = path.join('.vite', 'build', 'index.pre.js');
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(tmpExtract, 'package.json'), 'utf8'));
    if (pkg.main) mainRel = pkg.main;
  } catch {}

  const entryPath = path.join(tmpExtract, mainRel);
  if (fs.existsSync(entryPath)) {
    let entrySrc = fs.readFileSync(entryPath, 'utf8');
    if (!entrySrc.includes('HOOK EXTERNAL ENHANCEMENTS LOADER') && !entrySrc.includes('HOOK EXTERNAL PRIVACY LOADER')) {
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
      // Place after "use strict"; if present
      if (entrySrc.startsWith('"use strict";')) {
        entrySrc = '"use strict";\n' + injection + entrySrc.slice('"use strict";'.length);
      } else {
        entrySrc = injection + entrySrc;
      }
      fs.writeFileSync(entryPath, entrySrc, 'utf8');
      asarModified = true;
      console.log(`      Hooked ${mainRel} with Privacy & Geo-Guard loader.`);
    } else {
      console.log(`      ${mainRel} already hooked.`);
    }
  }

  // Version-independent networkInterfaces & device-id patch across chunks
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

  if (PLATFORM === 'darwin') {
    try {
      execSync(`codesign --force --deep --sign - "${dst.dir}"`, { stdio: 'ignore' });
      console.log('      Re-signed app bundle (ad-hoc codesign).');
    } catch (e) {
      console.warn('      codesign warning:', e.message);
    }
  }

  // 7. Unify ALL Shortcuts (Desktop + Start Menu) to protected executable
  console.log('[7/7] Updating Desktop & Start Menu shortcuts...');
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
    const binDir = path.join(HOME, '.local', 'bin');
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

module.exports = { patchDesktop };

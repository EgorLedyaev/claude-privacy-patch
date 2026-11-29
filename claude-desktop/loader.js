/**
 * Claude Desktop Privacy, Geo-Guard & Auto-RePatch Shield (Main Process)
 * Runs at line 1 of pkg.main (launcher.js / index.pre.js) before app boot.
 * - Executes synchronous Pre-Flight Geo-Guard via cfg.nodePath before any network request
 * - Stubs os.networkInterfaces() and node:os.networkInterfaces()
 * - Enforces proxy across CLI flags, Node/Claude Code env, and session.setProxy() hooks
 * - Blocks all Datadog/Sentry/Statsig/GrowthBook/Segment endpoints & tracking headers
 * - Injects timezone & locale spoofing at document-start via registerPreloadScript
 * - Re-patches newly downloaded Squirrel sibling builds safely with a lock
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync, spawn } = require('child_process');
const { app, session, BrowserWindow, autoUpdater } = require('electron');

const envPresets = (() => {
  try {
    return require('./env-presets');
  } catch {
    return {
      DEFAULT_PROXY: 'http://127.0.0.1:10809',
      DEFAULT_TIMEZONE: 'Europe/Berlin',
      DEFAULT_LANG: 'en-US',
      STRIPPED_TRACKING_HEADERS: [
        'anthropic-device-id', 'ant-did', 'anthropic-anonymous-id',
        'x-datadog-trace-id', 'x-datadog-parent-id', 'x-datadog-origin',
        'x-datadog-sampling-priority', 'sentry-trace', 'baggage'
      ],
      getClaudeCodePrivacyEnv: ({ proxy, tz }) => ({
        HTTP_PROXY: proxy,
        HTTPS_PROXY: proxy,
        http_proxy: proxy,
        https_proxy: proxy,
        NO_PROXY: 'localhost,127.0.0.1,::1',
        no_proxy: 'localhost,127.0.0.1,::1',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        DISABLE_TELEMETRY: '1',
        DISABLE_ERROR_REPORTING: '1',
        DISABLE_GROWTHBOOK: '1',
        DISABLE_AUTOUPDATER: '1',
        DISABLE_UPDATES: '1',
        DISABLE_UPGRADE_COMMAND: '1',
        DISABLE_BUG_COMMAND: '1',
        DISABLE_FEEDBACK_COMMAND: '1',
        CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1',
        DO_NOT_TRACK: '1',
        TZ: tz
      }),
      isBlockedTelemetryUrl: (rawUrl) => {
        try {
          const u = new URL(rawUrl);
          const h = u.hostname.toLowerCase();
          return ['sentry.io', 'statsig.com', 'statsigapi.net', 'growthbook.io'].some(d => h === d || h.endsWith('.' + d))
            || /^browser-intake-.*datadoghq\.(com|eu)$|^browser-intake-ddog-gov\.com$/i.test(h)
            || u.pathname === '/api/v2/rum' || u.pathname.startsWith('/api/event_logging');
        } catch {
          return false;
        }
      }
    };
  }
})();

const CONFIG_PATH = path.join(__dirname, 'config.json');
const BLACKHOLE_PROXY_MARKER = '255.255.255.255:9';
const PROXY_BYPASS_RULES = 'localhost,127.0.0.1,::1,<-loopback>';
const hookedSessions = new WeakSet();
const repatchSpawnedDirs = new Set();

function loadConfig() {
  const defaults = {
    proxy: envPresets.DEFAULT_PROXY,
    timezone: envPresets.DEFAULT_TIMEZONE,
    lang: envPresets.DEFAULT_LANG,
    repoRoot: '',
    nodePath: 'node'
  };
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      return { ...defaults, ...JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) };
    }
  } catch {}
  return defaults;
}

function getNodeBinary(cfg) {
  return (cfg.nodePath && fs.existsSync(cfg.nodePath)) ? cfg.nodePath : 'node';
}

function runSyncGeoGuard(cfg) {
  if (process.argv.some(a => /^--squirrel-/i.test(a))) return;
  const geoCheckPath = path.join(__dirname, 'geo-check.js');
  if (!fs.existsSync(geoCheckPath)) return;

  try {
    execFileSync(getNodeBinary(cfg), [geoCheckPath, cfg.proxy, 'Claude Desktop Privacy Guard'], {
      stdio: 'ignore',
      windowsHide: true
    });
  } catch (err) {
    if (err && typeof err.status === 'number' && err.status !== 0) {
      process.exit(err.status);
    }
  }
}

function getUnpatchedSiblingDirs() {
  try {
    const currentAppDir = path.resolve(process.resourcesPath, '..');
    const squirrelRoot = path.dirname(currentAppDir);
    if (!fs.existsSync(squirrelRoot)) return [];

    const currentName = path.basename(currentAppDir);
    const out = [];
    for (const entry of fs.readdirSync(squirrelRoot)) {
      if (!entry.startsWith('app-') || entry === currentName) continue;
      const siblingDir = path.join(squirrelRoot, entry);
      const siblingAsar = path.join(siblingDir, 'resources', 'app.asar');
      const siblingLoader = path.join(siblingDir, 'enhancements', 'loader.js');
      if (fs.existsSync(siblingAsar) && !fs.existsSync(siblingLoader)) {
        out.push(siblingDir);
      }
    }
    return out;
  } catch {
    return [];
  }
}

function patchNewlyDownloadedSibling(cfg, { synchronous = false } = {}) {
  if (!cfg.repoRoot) return;
  const cliPath = path.join(cfg.repoRoot, 'cli.js');
  if (!fs.existsSync(cliPath)) return;

  const nodeBin = getNodeBinary(cfg);
  for (const siblingDir of getUnpatchedSiblingDirs()) {
    const patchArgs = [
      cliPath, 'patch', 'desktop',
      '--target-dir', siblingDir,
      '--no-kill',
      '--proxy', cfg.proxy,
      '--tz', cfg.timezone,
      '--lang', cfg.lang
    ];

    if (synchronous) {
      // Wait briefly if background repatch already started, then ensure completion before quitAndInstall
      const lockFile = path.join(siblingDir, 'enhancements', '.patching');
      const deadline = Date.now() + 25000;
      while (fs.existsSync(lockFile) && Date.now() < deadline) {
        try {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
        } catch {
          break;
        }
      }
      if (!fs.existsSync(path.join(siblingDir, 'enhancements', 'loader.js'))) {
        try {
          execFileSync(nodeBin, patchArgs, { stdio: 'ignore', windowsHide: true, timeout: 120000 });
        } catch (e) {
          console.error('[PrivacyShield] Sync auto-repatch failed:', e.message);
        }
      }
      continue;
    }

    if (repatchSpawnedDirs.has(siblingDir)) continue;
    repatchSpawnedDirs.add(siblingDir);
    try {
      const child = spawn(nodeBin, patchArgs, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      child.unref();
    } catch (e) {
      repatchSpawnedDirs.delete(siblingDir);
      console.error('[PrivacyShield] Background auto-repatch failed:', e.message);
    }
  }
}

function buildAcceptLanguageHeader(lang) {
  const short = (lang || 'en-US').split('-')[0];
  return short && short !== lang ? `${lang},${short};q=0.9` : lang;
}

function hardenSession(sess, cfg) {
  if (!sess || hookedSessions.has(sess)) return;
  hookedSessions.add(sess);

  const forcedProxyCfg = {
    mode: 'fixed_servers',
    proxyRules: cfg.proxy,
    proxyBypassRules: PROXY_BYPASS_RULES
  };

  if (cfg.proxy && typeof sess.setProxy === 'function') {
    const origSetProxy = sess.setProxy.bind(sess);
    origSetProxy(forcedProxyCfg).catch(() => {});

    // Prevent internal partitions (e.g. cowork-vm-pac-fetch calling setProxy({ mode: 'direct' }))
    // from bypassing cfg.proxy, while keeping intentional 255.255.255.255:9 blackhole sandboxes closed.
    sess.setProxy = function guardedSetProxy(proxyCfg) {
      const rules = String(proxyCfg && proxyCfg.proxyRules || '');
      if (rules.includes(BLACKHOLE_PROXY_MARKER)) {
        return origSetProxy(proxyCfg);
      }
      return origSetProxy(forcedProxyCfg);
    };
  }

  // Register early document-start preload before page HTML/scripts execute
  const preloadFile = path.join(__dirname, 'preload-spoof.js');
  if (fs.existsSync(preloadFile)) {
    try {
      if (typeof sess.registerPreloadScript === 'function') {
        sess.registerPreloadScript({
          type: 'frame',
          id: 'claude-privacy-shield-spoof',
          filePath: preloadFile
        });
      } else if (typeof sess.setPreloads === 'function' && typeof sess.getPreloads === 'function') {
        const cur = sess.getPreloads() || [];
        if (!cur.includes(preloadFile)) sess.setPreloads([...cur, preloadFile]);
      }
    } catch {}
  }

  sess.webRequest.onBeforeRequest((details, callback) => {
    if (envPresets.isBlockedTelemetryUrl(details.url)) {
      return callback({ cancel: true });
    }
    callback({ cancel: false });
  });

  const acceptLang = buildAcceptLanguageHeader(cfg.lang);
  sess.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = { ...details.requestHeaders };
    for (const key of Object.keys(headers)) {
      const lower = key.toLowerCase();
      if (envPresets.STRIPPED_TRACKING_HEADERS.includes(lower) || lower === 'accept-language') {
        delete headers[key];
      }
    }
    if (acceptLang) {
      headers['Accept-Language'] = acceptLang;
    }
    callback({ requestHeaders: headers });
  });
}

function getFallbackSpoofScript(tz, lang) {
  try {
    const { buildRendererSpoofScript } = require('./preload-spoof');
    return buildRendererSpoofScript(tz, lang);
  } catch {
    return '';
  }
}

function initPrivacyShield() {
  if (globalThis.__claudePrivacyShieldLoaded) return;
  globalThis.__claudePrivacyShieldLoaded = true;

  const cfg = loadConfig();

  // 0. Synchronous Pre-Flight Geo-Guard BEFORE any network or window boot
  runSyncGeoGuard(cfg);

  // 1. Runtime OS, Timezone & Child-Process Env Hardening
  try {
    os.networkInterfaces = () => ({});
    require('node:os').networkInterfaces = () => ({});
  } catch {}

  Object.assign(process.env, envPresets.getClaudeCodePrivacyEnv({ proxy: cfg.proxy, tz: cfg.timezone }));

  if (app && app.commandLine) {
    if (cfg.proxy) {
      app.commandLine.appendSwitch('proxy-server', cfg.proxy);
    }
    app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', 'disable_non_proxied_udp');
    app.commandLine.appendSwitch('disable-webrtc-hw-decoding');
    if (cfg.lang) app.commandLine.appendSwitch('lang', cfg.lang);
  }

  if (app && cfg.lang) {
    const shortLang = cfg.lang.split('-')[0];
    app.getPreferredSystemLanguages = () => [cfg.lang, shortLang];
    app.getLocale = () => cfg.lang;
    if (typeof app.getSystemLocale === 'function') {
      app.getSystemLocale = () => cfg.lang;
    }
  }

  // 2. Auto-patch newly downloaded Squirrel updates (background on download, sync barrier before quit)
  if (autoUpdater && typeof autoUpdater.on === 'function') {
    autoUpdater.on('update-downloaded', () => patchNewlyDownloadedSibling(cfg, { synchronous: false }));
    autoUpdater.on('before-quit-for-update', () => patchNewlyDownloadedSibling(cfg, { synchronous: true }));
  }

  // 3. Restore/focus existing window on second launch
  app.on('second-instance', () => {
    try {
      const windows = BrowserWindow.getAllWindows();
      if (windows.length > 0) {
        const win = windows[0];
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
      }
    } catch {}
  });

  // 4. Guarantee window visibility when created
  app.on('browser-window-created', (_evt, win) => {
    try {
      if (win && !win.isDestroyed()) {
        win.once('ready-to-show', () => {
          win.show();
          win.focus();
        });
        setTimeout(() => {
          if (win && !win.isDestroyed() && !win.isVisible()) {
            win.show();
            win.focus();
          }
        }, 1200);
      }
    } catch {}
  });

  // 5. Harden defaultSession AND every custom/partitioned session
  app.on('session-created', (sess) => {
    hardenSession(sess, cfg);
  });

  // 6. Fallback renderer spoof injection if preload-spoof didn't cover a frame
  const fallbackScript = getFallbackSpoofScript(cfg.timezone, cfg.lang);
  if (fallbackScript) {
    app.on('web-contents-created', (_evt, wc) => {
      wc.on('dom-ready', () => {
        try {
          const url = wc.getURL() || '';
          if (url.startsWith('http://') || url.startsWith('https://')) {
            wc.executeJavaScript(fallbackScript).catch(() => {});
          }
        } catch {}
      });
    });
  }

  app.on('ready', () => {
    try {
      if (typeof app.configureHostResolver === 'function') {
        app.configureHostResolver({ enableBuiltInResolver: false, secureDnsMode: 'off' });
      }
    } catch {}
    if (session && session.defaultSession) {
      hardenSession(session.defaultSession, cfg);
    }
    patchNewlyDownloadedSibling(cfg, { synchronous: false });
  });
}

module.exports = initPrivacyShield;
module.exports.isBlockedUrl = envPresets.isBlockedTelemetryUrl;

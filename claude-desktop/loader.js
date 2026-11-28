/**
 * Claude Desktop Privacy, Geo-Guard & Auto-RePatch Shield (Main Process)
 * Runs at line 1 of pkg.main (launcher.js / index.pre.js) before app boot.
 * - Executes synchronous Pre-Flight Geo-Guard via ELECTRON_RUN_AS_NODE=1 before any network request
 * - Stubs os.networkInterfaces() and node:os.networkInterfaces()
 * - Enforces proxy on Chromium CLI, Node env (incl. Claude Code), and all Electron sessions
 * - Prevents Chromium local DNS leaks via host-resolver-rules
 * - Spoofs Intl.DateTimeFormat, getTimezoneOffset, and navigator.languages in renderer
 * - Hooks electron.autoUpdater ('update-downloaded') to automatically patch newly downloaded app-* builds
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync, spawn } = require('child_process');
const { app, session, BrowserWindow, autoUpdater } = require('electron');

const CONFIG_PATH = path.join(__dirname, 'config.json');

function loadConfig() {
  const defaults = {
    proxy: 'http://127.0.0.1:10809',
    timezone: 'Europe/Berlin',
    lang: 'en-US',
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

const BLOCKED_HOSTS = [
  'sentry.io',
  'ingest.sentry.io',
  'ingest.us.sentry.io',
  'datadoghq.com',
  'browser-intake-datadoghq.com',
  'statsig.com',
  'statsigapi.net',
  'growthbook.io'
];

const STRIPPED_HEADERS = [
  'anthropic-device-id',
  'ant-did',
  'anthropic-anonymous-id',
  'x-datadog-trace-id',
  'x-datadog-parent-id',
  'x-datadog-origin',
  'x-datadog-sampling-priority',
  'sentry-trace',
  'baggage'
];

const hookedSessions = new WeakSet();

function runSyncGeoGuard(cfg) {
  // Never block Squirrel install/uninstall internal lifecycle hooks
  if (process.argv.some(a => /^--squirrel-/i.test(a))) return;
  const geoCheckPath = path.join(__dirname, 'geo-check.js');
  if (!fs.existsSync(geoCheckPath)) return;

  const nodeBin = (cfg.nodePath && fs.existsSync(cfg.nodePath)) ? cfg.nodePath : 'node';
  try {
    execFileSync(nodeBin, [geoCheckPath, cfg.proxy, 'Claude Desktop Privacy Guard'], {
      stdio: 'ignore',
      windowsHide: true
    });
  } catch (err) {
    // Only fail closed if geo-check actively ran and exited non-zero (status 2 = Geo-Guard block)
    if (err && typeof err.status === 'number' && err.status !== 0) {
      process.exit(err.status);
    }
  }
}

function patchNewlyDownloadedSibling(cfg) {
  if (!cfg.repoRoot) return;
  const cliPath = path.join(cfg.repoRoot, 'cli.js');
  if (!fs.existsSync(cliPath)) return;

  const nodeBin = (cfg.nodePath && fs.existsSync(cfg.nodePath)) ? cfg.nodePath : 'node';
  try {
    const currentAppDir = path.resolve(process.resourcesPath, '..');
    const squirrelRoot = path.dirname(currentAppDir);
    if (!fs.existsSync(squirrelRoot)) return;

    const currentName = path.basename(currentAppDir);
    for (const entry of fs.readdirSync(squirrelRoot)) {
      if (!entry.startsWith('app-') || entry === currentName) continue;
      const siblingDir = path.join(squirrelRoot, entry);
      const siblingAsar = path.join(siblingDir, 'resources', 'app.asar');
      const siblingLoader = path.join(siblingDir, 'enhancements', 'loader.js');
      if (fs.existsSync(siblingAsar) && !fs.existsSync(siblingLoader)) {
        const child = spawn(nodeBin, [
          cliPath, 'patch', 'desktop',
          '--target-dir', siblingDir,
          '--no-kill',
          '--proxy', cfg.proxy,
          '--tz', cfg.timezone,
          '--lang', cfg.lang
        ], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true
        });
        child.unref();
      }
    }
  } catch (e) {
    console.error('[PrivacyShield] Auto-repatch check failed:', e.message);
  }
}

function hardenSession(sess, proxyUrl) {
  if (!sess || hookedSessions.has(sess)) return;
  hookedSessions.add(sess);

  if (proxyUrl && typeof sess.setProxy === 'function') {
    sess.setProxy({ proxyRules: proxyUrl, proxyBypassRules: 'localhost,127.0.0.1' }).catch(() => {});
  }

  sess.webRequest.onBeforeRequest((details, callback) => {
    try {
      const url = new URL(details.url);
      if (
        BLOCKED_HOSTS.some(h => url.hostname === h || url.hostname.endsWith('.' + h)) ||
        url.pathname === '/api/v2/rum' ||
        url.pathname.startsWith('/api/event_logging')
      ) {
        return callback({ cancel: true });
      }
    } catch {}
    callback({ cancel: false });
  });

  sess.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = { ...details.requestHeaders };
    for (const key of Object.keys(headers)) {
      if (STRIPPED_HEADERS.includes(key.toLowerCase())) {
        delete headers[key];
      }
    }
    callback({ requestHeaders: headers });
  });
}

function buildRendererSpoofScript(tz, lang) {
  const shortLang = lang.split('-')[0];
  return `(() => {
    if (window.__claudePrivacySpoofed) return;
    window.__claudePrivacySpoofed = true;
    const TARGET_TZ = ${JSON.stringify(tz)};
    const TARGET_LANG = ${JSON.stringify(lang)};
    const TARGET_LANGS = Object.freeze([TARGET_LANG, ${JSON.stringify(shortLang)}]);

    try {
      Object.defineProperty(navigator, 'language', { get: () => TARGET_LANG, configurable: true });
      Object.defineProperty(navigator, 'languages', { get: () => TARGET_LANGS, configurable: true });
    } catch {}

    try {
      const OrigDTF = Intl.DateTimeFormat;
      const PatchedDTF = function(locales, options) {
        const opts = options ? { ...options } : {};
        if (!opts.timeZone) opts.timeZone = TARGET_TZ;
        return new OrigDTF(locales || TARGET_LANG, opts);
      };
      PatchedDTF.prototype = OrigDTF.prototype;
      PatchedDTF.supportedLocalesOf = OrigDTF.supportedLocalesOf.bind(OrigDTF);
      Intl.DateTimeFormat = PatchedDTF;

      Date.prototype.getTimezoneOffset = function() {
        try {
          const parts = new OrigDTF('en-US', { timeZone: TARGET_TZ, timeZoneName: 'shortOffset' }).formatToParts(this);
          const tzPart = parts.find(p => p.type === 'timeZoneName')?.value || '';
          const m = /GMT([+-])(\\d{1,2})(?::(\\d{2}))?/.exec(tzPart);
          if (m) {
            const sign = m[1] === '+' ? -1 : 1;
            return sign * (parseInt(m[2], 10) * 60 + parseInt(m[3] || '0', 10));
          }
        } catch {}
        return -60;
      };
    } catch {}
  })();`;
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

  if (cfg.proxy) {
    process.env.HTTP_PROXY = cfg.proxy;
    process.env.HTTPS_PROXY = cfg.proxy;
    process.env.NO_PROXY = 'localhost,127.0.0.1,::1';
  }
  if (cfg.timezone) {
    process.env.TZ = cfg.timezone;
  }

  // Harden built-in Claude Code & MCP child processes
  process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
  process.env.DISABLE_TELEMETRY = '1';
  process.env.DISABLE_ERROR_REPORTING = '1';
  process.env.DISABLE_AUTOUPDATER = '1';
  process.env.DISABLE_BUG_COMMAND = '1';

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

  // 2. Auto-patch newly downloaded Squirrel updates before restart
  if (autoUpdater && typeof autoUpdater.on === 'function') {
    autoUpdater.on('update-downloaded', () => patchNewlyDownloadedSibling(cfg));
    autoUpdater.on('before-quit-for-update', () => patchNewlyDownloadedSibling(cfg));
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
    hardenSession(sess, cfg.proxy);
  });

  // 6. Inject renderer TZ & language spoof into web pages
  const spoofScript = buildRendererSpoofScript(cfg.timezone, cfg.lang);
  app.on('web-contents-created', (_evt, wc) => {
    wc.on('dom-ready', () => {
      try {
        const url = wc.getURL() || '';
        if (url.startsWith('http://') || url.startsWith('https://')) {
          wc.executeJavaScript(spoofScript).catch(() => {});
        }
      } catch {}
    });
  });

  app.on('ready', () => {
    try {
      if (typeof app.configureHostResolver === 'function') {
        app.configureHostResolver({ enableBuiltInResolver: false, secureDnsMode: 'off' });
      }
    } catch {}
    if (session && session.defaultSession) {
      hardenSession(session.defaultSession, cfg.proxy);
    }
    patchNewlyDownloadedSibling(cfg);
  });
}

module.exports = initPrivacyShield;

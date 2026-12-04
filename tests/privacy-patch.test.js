const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const Module = require('node:module');
const vm = require('node:vm');
const crypto = require('node:crypto');

const envPresets = require('../shared/env-presets');
const geoGuard = require('../shared/geo-guard');
const platform = require('../shared/platform');
const macosSign = require('../shared/macos-sign');
const scienceArchive = require('../claude-science/science-archive');
const { renderReaderHtml } = require('../claude-science/science-reader-ui');
const { createReaderServer } = require('../claude-science/science-reader-server');
const preloadSpoof = require('../claude-desktop/preload-spoof');
const { injectPrivacyLoaderHook } = require('../claude-desktop/patch-desktop');

function makeSelfSignedCert(domains) {
  const derLen = (n) => {
    if (n < 128) return Buffer.from([n]);
    const bytes = [];
    let v = n;
    while (v > 0) { bytes.unshift(v & 0xff); v >>= 8; }
    return Buffer.from([0x80 | bytes.length, ...bytes]);
  };
  const tlv = (tag, ...parts) => {
    const body = Buffer.concat(parts);
    return Buffer.concat([Buffer.from([tag]), derLen(body.length), body]);
  };
  const seq = (...p) => tlv(0x30, ...p);
  const set = (...p) => tlv(0x31, ...p);
  const intBuf = (buf) => tlv(0x02, buf[0] & 0x80 ? Buffer.concat([Buffer.from([0]), buf]) : buf);
  const bitStr = (buf) => tlv(0x03, Buffer.concat([Buffer.from([0]), buf]));
  const oid = (...nums) => {
    const out = [nums[0] * 40 + nums[1]];
    for (let i = 2; i < nums.length; i++) {
      let v = nums[i];
      const tmp = [v & 0x7f];
      while ((v >>= 7) > 0) tmp.unshift((v & 0x7f) | 0x80);
      out.push(...tmp);
    }
    return tlv(0x06, Buffer.from(out));
  };
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const algSha256Ecdsa = seq(oid(1, 2, 840, 10045, 4, 3, 2));
  const cn = seq(set(seq(oid(2, 5, 4, 3), tlv(0x0c, Buffer.from(domains[0], 'utf8')))));
  const validity = seq(tlv(0x17, Buffer.from('250101000000Z', 'ascii')), tlv(0x17, Buffer.from('350101000000Z', 'ascii')));
  const sanExtValue = seq(...domains.map(d => tlv(0x82, Buffer.from(d, 'ascii'))));
  const extBasic = seq(oid(2, 5, 29, 19), Buffer.from([0x01, 0x01, 0xff]), tlv(0x04, seq(Buffer.from([0x01, 0x01, 0xff]))));
  const extSan = seq(oid(2, 5, 29, 17), tlv(0x04, sanExtValue));
  const tbs = seq(
    tlv(0xa0, intBuf(Buffer.from([2]))),
    intBuf(crypto.randomBytes(8).map((b, i) => (i === 0 ? (b & 0x7f) || 1 : b))),
    algSha256Ecdsa,
    cn,
    validity,
    cn,
    spki,
    tlv(0xa3, seq(extBasic, extSan))
  );
  const sig = crypto.sign('sha256', tbs, privateKey);
  const certDer = seq(tbs, algSha256Ecdsa, bitStr(sig));
  return {
    certPem: `-----BEGIN CERTIFICATE-----\n${certDer.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`,
    keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' })
  };
}

test('env-presets blocks all 7 Datadog regional intake domains and telemetry paths', () => {
  const mustBlock = [
    'https://browser-intake-datadoghq.com/api/v2/rum',
    'https://browser-intake-us3-datadoghq.com/api/v2/logs',
    'https://browser-intake-us5-datadoghq.com/api/v2/rum',
    'https://browser-intake-ap1-datadoghq.com/api/v2/rum',
    'https://browser-intake-ap2-datadoghq.com/api/v2/rum',
    'https://browser-intake-datadoghq.eu/api/v2/rum',
    'https://browser-intake-ddog-gov.com/api/v2/rum',
    'https://o1158394.ingest.us.sentry.io/api/4507368973008896/envelope/',
    'https://claude.ai/api/v2/rum',
    'https://claude.ai/api/landfill/desktop/v1?sentry_key=abc',
    'https://api.anthropic.com/api/event_logging/v2/batch',
    'https://statsigapi.net/v1/initialize',
    'https://cdn.growthbook.io/api/features/prod'
  ];
  for (const u of mustBlock) {
    assert.equal(envPresets.isBlockedTelemetryUrl(u), true, `Expected blocked: ${u}`);
  }

  const mustAllow = [
    'https://claude.ai/api/organizations',
    'https://api.anthropic.com/v1/messages',
    'https://assets.claude.ai/bundle.js',
    'https://accounts.google.com/o/oauth2/v2/auth',
    'https://login.microsoftonline.com/common/oauth2/v2.0/authorize'
  ];
  for (const u of mustAllow) {
    assert.equal(envPresets.isBlockedTelemetryUrl(u), false, `Expected allowed: ${u}`);
  }
});

test('env-presets includes all required suppression flags for Code and Science', () => {
  const codeEnv = envPresets.getClaudeCodePrivacyEnv({ proxy: 'http://127.0.0.1:10809', tz: 'Europe/Berlin' });
  for (const k of [
    'HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'NO_PROXY', 'no_proxy',
    'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'DISABLE_TELEMETRY', 'DISABLE_ERROR_REPORTING',
    'DISABLE_GROWTHBOOK', 'DISABLE_AUTOUPDATER', 'DISABLE_UPDATES', 'DISABLE_UPGRADE_COMMAND',
    'DISABLE_BUG_COMMAND', 'DISABLE_FEEDBACK_COMMAND', 'CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY', 'DO_NOT_TRACK', 'TZ'
  ]) {
    assert.ok(codeEnv[k], `Missing ${k} in Code env`);
  }

  const sciEnv = envPresets.getSciencePrivacyEnv({ proxy: 'http://127.0.0.1:10809', tz: 'Europe/Berlin' });
  assert.equal(sciEnv.OPERON_DISABLE_TELEMETRY, '1');
  assert.equal(sciEnv.OPERON_DISABLE_NONESSENTIAL_TRAFFIC, '1');
  assert.equal(sciEnv.DO_NOT_TRACK, '1');
});

test('preload-spoof produces valid JS and spoofs navigator + Intl + Date offset cleanly', () => {
  const generated = preloadSpoof.buildPreloadFileContent('America/New_York', 'en-GB');
  assert.doesNotThrow(() => new vm.Script(generated));

  const sandbox = { window: {}, navigator: {}, Intl, Date, Object };
  sandbox.window = sandbox;
  vm.runInNewContext(preloadSpoof.buildRendererSpoofScript('America/New_York', 'en-GB'), sandbox);

  assert.equal(sandbox.navigator.language, 'en-GB');
  assert.deepEqual([...sandbox.navigator.languages], ['en-GB', 'en']);
  const opts = new sandbox.Intl.DateTimeFormat().resolvedOptions();
  assert.equal(opts.timeZone, 'America/New_York');
  const janOffset = new sandbox.Date('2026-01-15T12:00:00Z').getTimezoneOffset();
  assert.equal(janOffset, 300);
});

test('injectPrivacyLoaderHook supports double quotes, single quotes, no quotes, and stays idempotent', () => {
  const a = injectPrivacyLoaderHook('"use strict";console.log(1);');
  assert.equal(a.injected, true);
  assert.ok(a.src.startsWith('"use strict";'));
  assert.ok(a.src.includes('enhancements'));

  const a2 = injectPrivacyLoaderHook(a.src);
  assert.equal(a2.injected, false);

  const b = injectPrivacyLoaderHook("'use strict';console.log(1);");
  assert.equal(b.injected, true);
  assert.ok(b.src.startsWith("'use strict';"));

  const c = injectPrivacyLoaderHook('console.log(1);');
  assert.equal(c.injected, true);
  assert.ok(c.src.includes('loader.js'));
});

test('platform helpers handle versions and dedicated shim directory cleanly', () => {
  assert.equal(platform.compareVersions('6.28899.6', '6.28899.5'), 1);
  assert.equal(platform.compareVersions('6.28899.6', '6.29000.0'), -1);
  assert.equal(platform.compareVersions('v2.1.308', '2.1.308'), 0);
  const normalizedShim = platform.getShimDir().replace(/\\/g, '/');
  assert.ok(normalizedShim.endsWith('/.claude-privacy/bin'), `Unexpected shim dir: ${normalizedShim}`);
});

test('loader hardenSession prevents direct proxy bypass while preserving 255.255.255.255:9 blackhole', async () => {
  const origLoad = Module._load;
  const events = {};
  const fakeElectron = {
    app: {
      commandLine: { appendSwitch() {} },
      on(ev, fn) { (events[ev] ||= []).push(fn); }
    },
    session: { defaultSession: null },
    BrowserWindow: { getAllWindows: () => [] },
    autoUpdater: { on() {} }
  };

  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return fakeElectron;
    return origLoad.apply(this, arguments);
  };

  try {
    const loaderPath = require.resolve('../claude-desktop/loader.js');
    delete require.cache[loaderPath];
    const initPrivacyShield = require('../claude-desktop/loader.js');

    const recordedProxyCalls = [];
    let beforeReqCb = null;
    let beforeSendCb = null;
    const fakeSess = {
      setProxy: async (cfg) => { recordedProxyCalls.push(cfg); },
      webRequest: {
        onBeforeRequest(cb) { beforeReqCb = cb; },
        onBeforeSendHeaders(cb) { beforeSendCb = cb; }
      }
    };

    initPrivacyShield();
    for (const fn of events['session-created'] || []) fn(fakeSess);

    // Caller tries to set mode: 'direct' (like cowork-vm-pac-fetch) -> forced back to fixed proxy
    await fakeSess.setProxy({ mode: 'direct' });
    assert.equal(recordedProxyCalls.at(-1).mode, 'fixed_servers');
    assert.equal(recordedProxyCalls.at(-1).proxyRules, 'http://127.0.0.1:10809');

    // Intentional blackhole sandbox -> preserved
    await fakeSess.setProxy({ mode: 'fixed_servers', proxyRules: 'http://255.255.255.255:9' });
    assert.equal(recordedProxyCalls.at(-1).proxyRules, 'http://255.255.255.255:9');

    // Request blocker + header stripper
    let reqVerdict;
    beforeReqCb({ url: 'https://browser-intake-us5-datadoghq.com/api/v2/rum' }, v => { reqVerdict = v; });
    assert.equal(reqVerdict.cancel, true);

    let sentHeaders;
    beforeSendCb({
      requestHeaders: {
        'anthropic-device-id': 'leak',
        'Accept-Language': 'ru-RU,ru;q=0.9',
        'X-Custom': 'ok'
      }
    }, v => { sentHeaders = v.requestHeaders; });
    assert.equal(sentHeaders['anthropic-device-id'], undefined);
    assert.equal(sentHeaders['Accept-Language'], 'en-US,en;q=0.9');
    assert.equal(sentHeaders['X-Custom'], 'ok');

    // Runtime claude_desktop_config.json write + atomic rename hooks unlatch intake telemetry flags
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cpp-cfg-'));
    try {
      const targetCfg = path.join(tmpDir, 'claude_desktop_config.json');
      await fs.promises.writeFile(targetCfg, JSON.stringify({
        preferences: {
          errorReportsToIntakeLatched: true,
          runRecordsToIntakeLatched: true,
          crashpadUploadLatched: true,
          remoteToolsDeviceName: os.hostname()
        }
      }), 'utf8');
      const written = JSON.parse(fs.readFileSync(targetCfg, 'utf8'));
      assert.equal(written.preferences.errorReportsToIntakeLatched, false);
      assert.equal(written.preferences.runRecordsToIntakeLatched, false);
      assert.equal(written.preferences.crashpadUploadLatched, false);
      assert.equal(written.preferences.remoteToolsDeviceName, 'workstation');

      const tmpAtomic = path.join(tmpDir, 'claude_desktop_config.json.tmp');
      fs.writeFileSync(tmpAtomic, JSON.stringify({
        preferences: { errorReportsToIntakeLatched: true }
      }), 'utf8');
      fs.renameSync(tmpAtomic, targetCfg);
      const renamed = JSON.parse(fs.readFileSync(targetCfg, 'utf8'));
      assert.equal(renamed.preferences.errorReportsToIntakeLatched, false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  } finally {
    Module._load = origLoad;
    delete globalThis.__claudePrivacyShieldLoaded;
  }
});

test('geo-guard rejects invalid URLs and unreachable ports', async () => {
  const badUrl = await geoGuard.verifyEgress('not-a-url');
  assert.equal(badUrl.ok, false);
  assert.equal(badUrl.reason, 'invalid_proxy_url');

  const tmpSrv = net.createServer();
  await new Promise(r => tmpSrv.listen(0, '127.0.0.1', r));
  const deadPort = tmpSrv.address().port;
  await new Promise(r => tmpSrv.close(r));

  const closed = await geoGuard.verifyEgress(`http://127.0.0.1:${deadPort}`);
  assert.equal(closed.ok, false);
  assert.equal(closed.reason, 'proxy_unreachable');
});

test('geo-guard decodes chunked TLS-over-CONNECT responses, blocks RU, and allows NL', async () => {
  const { certPem, keyPem } = makeSelfSignedCert(['ipapi.co', 'ipinfo.io']);
  let countryReply = 'RU';
  let mockHttpsHits = 0;

  const httpsSrv = https.createServer({ key: keyPem, cert: certPem }, (_req, res) => {
    mockHttpsHits += 1;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' });
    res.write('{"ip":"185.10.');
    setTimeout(() => {
      res.end(`20.30","country_code":"${countryReply}","country":"${countryReply}","org":"TestISP"}`);
    }, 10);
  });
  await new Promise(r => httpsSrv.listen(0, '127.0.0.1', r));
  const httpsPort = httpsSrv.address().port;

  const proxySrv = http.createServer((_req, res) => res.end('ok'));
  proxySrv.on('connect', (_req, clientSocket) => {
    const upstream = net.connect(httpsPort, '127.0.0.1', () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on('error', () => clientSocket.destroy());
    clientSocket.on('error', () => upstream.destroy());
  });
  await new Promise(r => proxySrv.listen(0, '127.0.0.1', r));
  const proxyPort = proxySrv.address().port;

  try {
    const blocked = await geoGuard.verifyEgress(`http://127.0.0.1:${proxyPort}`, {
      tlsOptions: { ca: certPem }
    });
    assert.equal(mockHttpsHits, 1, 'verifyEgress must hit the tunneled mock server directly via CONNECT');
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, 'blocked_country');
    assert.equal(blocked.country, 'RU');

    countryReply = 'NL';
    const allowed = await geoGuard.verifyEgress(`http://127.0.0.1:${proxyPort}`, {
      tlsOptions: { ca: certPem }
    });
    assert.equal(mockHttpsHits, 2);
    assert.equal(allowed.ok, true);
    assert.equal(allowed.country, 'NL');
    assert.equal(allowed.ip, '185.10.20.30');
  } finally {
    await new Promise(r => proxySrv.close(r));
    await new Promise(r => httpsSrv.close(r));
  }
});

test('macos-sign preserves public entitlements, strips restricted keys, and hashes ASAR header', async () => {
  const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>com.apple.application-identifier</key>
  <string>Q6L2SF6YDW.com.anthropic.claudefordesktop</string>
  <key>com.apple.developer.team-identifier</key>
  <string>Q6L2SF6YDW</string>
  <key>com.apple.security.application-groups</key>
  <array><string>group.anthropic</string></array>
  <key>com.apple.security.virtualization</key>
  <true/>
  <key>com.apple.security.temporary-exception.mach-lookup.global-name</key>
  <array>
    <string>com.anthropic.helper</string>
  </array>
</dict>
</plist>`;

  const patched = macosSign.patchEntitlementsXml(sampleXml);
  assert.ok(!patched.includes('com.apple.application-identifier'));
  assert.ok(!patched.includes('com.apple.developer.team-identifier'));
  assert.ok(!patched.includes('com.apple.security.application-groups'));
  assert.ok(patched.includes('<key>com.apple.security.virtualization</key>'));
  assert.ok(patched.includes('<string>com.anthropic.helper</string>'));
  assert.ok(patched.includes('<key>com.apple.security.cs.disable-library-validation</key>'));
  assert.ok(patched.includes('<key>com.apple.security.cs.allow-jit</key>'));

  const mach64 = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01]);
  const fatMach = Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x02]);
  const javaClass = Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x41]);
  assert.equal(macosSign.isMachOBuffer(mach64), true);
  assert.equal(macosSign.isMachOBuffer(fatMach), true);
  assert.equal(macosSign.isMachOBuffer(javaClass), false);
  assert.equal(macosSign.isMachOBuffer(Buffer.from('#!/bin/sh\n')), false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cpp-asar-hash-'));
  try {
    const srcDir = path.join(tmpDir, 'src');
    const asarOut = path.join(tmpDir, 'app.asar');
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'package.json'), JSON.stringify({ name: 'claude-test', version: '1.0.0' }), 'utf8');
    await require('@electron/asar').createPackage(srcDir, asarOut);

    const digest = macosSign.computeAsarHeaderSha256(asarOut);
    assert.match(digest, /^[a-f0-9]{64}$/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('macos-sign clears quarantine, updates ElectronAsarIntegrity, and signs inside-out', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cpp-mac-bundle-'));
  const appDir = path.join(tmpRoot, 'Claude.app');
  const mach64 = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01, 0, 0, 0, 0]);

  try {
    fs.mkdirSync(path.join(appDir, 'Contents', 'MacOS'), { recursive: true });
    fs.mkdirSync(path.join(appDir, 'Contents', 'Resources'), { recursive: true });
    fs.mkdirSync(path.join(appDir, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Libraries'), { recursive: true });
    fs.mkdirSync(path.join(appDir, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Helpers'), { recursive: true });
    fs.mkdirSync(path.join(appDir, 'Contents', 'Frameworks', 'Claude Helper.app', 'Contents', 'MacOS'), { recursive: true });

    const infoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>Claude</string>
</dict></plist>`;
    fs.writeFileSync(path.join(appDir, 'Contents', 'Info.plist'), infoPlist, 'utf8');
    fs.writeFileSync(path.join(appDir, 'Contents', 'MacOS', 'Claude'), mach64);
    fs.writeFileSync(path.join(appDir, 'Contents', 'Resources', 'claude-ssh-broker'), mach64);
    fs.writeFileSync(path.join(appDir, 'Contents', 'Resources', 'run.sh'), '#!/bin/sh\necho ok\n', 'utf8');
    fs.writeFileSync(path.join(appDir, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Libraries', 'libffmpeg.dylib'), mach64);
    fs.writeFileSync(path.join(appDir, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Helpers', 'chrome_crashpad_handler'), mach64);
    fs.writeFileSync(path.join(appDir, 'Contents', 'Frameworks', 'Claude Helper.app', 'Contents', 'Info.plist'), '<plist><dict><key>CFBundleExecutable</key><string>Claude Helper</string></dict></plist>', 'utf8');
    fs.writeFileSync(path.join(appDir, 'Contents', 'Frameworks', 'Claude Helper.app', 'Contents', 'MacOS', 'Claude Helper'), mach64);

    const srcAsarDir = path.join(tmpRoot, 'asar-src');
    const asarFile = path.join(appDir, 'Contents', 'Resources', 'app.asar');
    fs.mkdirSync(srcAsarDir, { recursive: true });
    fs.writeFileSync(path.join(srcAsarDir, 'package.json'), '{"name":"desktop"}', 'utf8');
    await require('@electron/asar').createPackage(srcAsarDir, asarFile);

    const commands = [];
    const seenEntPlists = [];
    const mockRunCmd = (bin, args) => {
      commands.push({ bin, args: [...args] });
      if (bin === '/usr/bin/plutil') {
        return JSON.stringify({
          ElectronAsarIntegrity: { 'Resources/app.asar': { algorithm: 'SHA256', hash: '0'.repeat(64) } }
        });
      }
      if (bin === 'codesign' && args.includes('--entitlements') && args.includes('-d')) {
        return '<plist><dict><key>com.apple.security.virtualization</key><true/><key>com.apple.application-identifier</key><string>TEAM.id</string></dict></plist>';
      }
      if (bin === 'codesign' && args.includes('--sign')) {
        const entIdx = args.indexOf('--entitlements');
        if (entIdx !== -1 && args[entIdx + 1]) {
          seenEntPlists.push(fs.readFileSync(args[entIdx + 1], 'utf8'));
        }
      }
      return '';
    };

    const integ = macosSign.updateDarwinAsarIntegrity(appDir, { runCmd: mockRunCmd });
    assert.equal(integ.updated, 1);
    const pbCall = commands.find(c => c.bin === '/usr/libexec/PlistBuddy');
    assert.ok(pbCall && pbCall.args[1].includes(macosSign.computeAsarHeaderSha256(asarFile)));

    const res = macosSign.resignMacAppBundle(appDir, {
      runCmd: mockRunCmd,
      checkRuntime: () => true
    });
    assert.equal(res.verified, true);
    assert.equal(commands.find(c => c.bin === 'xattr').args[0], '-cr');

    const signTargets = commands
      .filter(c => c.bin === 'codesign' && c.args.includes('--sign'))
      .map(c => ({ target: c.args[c.args.length - 1], args: c.args }));

    // Every --sign call must avoid --deep and run strictly bottom-up
    for (const s of signTargets) {
      assert.ok(!s.args.includes('--deep'), `unexpected --deep flag on ${s.target}`);
    }

    const idxLib = signTargets.findIndex(s => s.target.endsWith('libffmpeg.dylib'));
    const idxHelperBin = signTargets.findIndex(s => s.target.endsWith('claude-ssh-broker'));
    const idxCrashpad = signTargets.findIndex(s => s.target.endsWith('chrome_crashpad_handler'));
    const idxFramework = signTargets.findIndex(s => s.target.endsWith('Electron Framework.framework'));
    const idxHelperApp = signTargets.findIndex(s => s.target.endsWith('Claude Helper.app'));
    const idxRoot = signTargets.findIndex(s => s.target === appDir);

    assert.ok(idxLib !== -1 && idxHelperBin !== -1 && idxCrashpad !== -1 && idxFramework !== -1 && idxHelperApp !== -1 && idxRoot !== -1);
    assert.equal(signTargets.some(s => s.target.endsWith('run.sh')), false, 'non-Mach-O scripts must not be signed');
    assert.ok(idxLib < idxFramework && idxCrashpad < idxFramework);
    assert.ok(idxFramework < idxHelperApp && idxHelperApp < idxRoot);
    assert.equal(idxRoot, signTargets.length - 1);

    assert.ok(seenEntPlists.length > 0);
    assert.ok(seenEntPlists.every(xml => xml.includes('disable-library-validation') && !xml.includes('application-identifier')));

    const lastCmd = commands[commands.length - 1];
    assert.equal(lastCmd.bin, 'codesign');
    assert.ok(lastCmd.args.includes('--verify'));
    assert.equal(lastCmd.args[lastCmd.args.length - 1], appDir);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('science-reader UI renders syntactically valid inline JS for both live and static modes', () => {
  for (const mode of ['live', 'static']) {
    const html = renderReaderHtml({ mode });
    assert.ok(html.includes('Read-Only Archive'));
    const scripts = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)]
      .map(m => m[1])
      .filter(s => s.trim().length > 0);
    assert.equal(scripts.length, 1);
    assert.doesNotThrow(() => new vm.Script(scripts[0]));
    if (mode === 'static') {
      assert.ok(html.includes('<script src="./archive-data.js"></script>'));
    }
  }
});

test('science-archive snapshots WAL DB, preserves user chats in Example project, exports clean tree, and serves safe read-only HTTP API', async () => {
  const { DatabaseSync } = require('node:sqlite');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cpp-sci-test-'));
  const scienceDir = path.join(tmpRoot, '.claude-science');
  const orgId = 'org-uuid-1';
  const orgDir = path.join(scienceDir, 'orgs', orgId);
  const artDir = path.join(orgDir, 'artifacts');
  const exportDir = path.join(tmpRoot, 'exported');

  try {
    fs.mkdirSync(artDir, { recursive: true });
    fs.writeFileSync(path.join(scienceDir, 'active-org.json'), JSON.stringify({
      org_uuid: orgId,
      org_name: 'Test Org'
    }), 'utf8');

    const dbPath = path.join(orgDir, 'operon-cli.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, description TEXT, created_at INTEGER, updated_at INTEGER, archived_at INTEGER);
      CREATE TABLE artifact_folders (id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, name TEXT, sort_order INTEGER, is_conversation_folder INTEGER, is_user_uploads_folder INTEGER);
      CREATE TABLE frames (id TEXT PRIMARY KEY, project_id TEXT, parent_frame_id TEXT, root_frame_id TEXT, name TEXT, agent_name TEXT, delegate_name TEXT, conversation_type TEXT, model TEXT, status TEXT, is_hidden INTEGER, created_at INTEGER, updated_at INTEGER);
      CREATE TABLE frame_messages (frame_id TEXT, idx INTEGER, msg_json TEXT, msg_uuid TEXT);
      CREATE TABLE artifacts (id TEXT PRIMARY KEY, project_id TEXT, root_frame_id TEXT, frame_id TEXT, folder_id TEXT, filename TEXT, created_at INTEGER, latest_version_id TEXT, is_user_upload INTEGER, is_ephemeral INTEGER);
      CREATE TABLE artifact_versions (id TEXT PRIMARY KEY, artifact_id TEXT, version_number INTEGER, content_type TEXT, size_bytes INTEGER, storage_path TEXT);
    `);

    db.prepare('INSERT INTO projects VALUES (?,?,?,?,?,?)').run('proj_example', 'Example project', 'Built-in examples', 1000, 1000, null);
    db.prepare('INSERT INTO projects VALUES (?,?,?,?,?,?)').run('proj_real', 'Real Research', null, 2000, 3000, null);

    db.prepare('INSERT INTO artifact_folders VALUES (?,?,?,?,?,?,?)').run('fld_root', 'proj_real', null, 'Reports', 0, 0, 0);
    db.prepare('INSERT INTO artifact_folders VALUES (?,?,?,?,?,?,?)').run('fld_sub', 'proj_real', 'fld_root', 'Final', 0, 0, 0);

    db.prepare('INSERT INTO frames VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run('fr_seed', 'proj_example', null, 'fr_seed', 'Demo Example', null, null, 'agent', null, 'completed', 0, 1001, 1001);
    db.prepare('INSERT INTO frames VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run('fr_ex_user', 'proj_example', null, 'fr_ex_user', 'User Chat in Example', null, null, 'agent', 'claude-sonnet-5-5', 'completed', 0, 1500, 1500);
    db.prepare('INSERT INTO frames VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run('fr_main', 'proj_real', null, 'fr_main', 'Main Analysis', null, null, 'agent', 'claude-sonnet-5-5', 'completed', 0, 2100, 2500);
    db.prepare('INSERT INTO frames VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run('fr_sub', 'proj_real', 'fr_main', 'fr_main', null, 'researcher', 'helper', 'agent', 'claude-sonnet-5-5', 'completed', 0, 2200, 2300);
    db.prepare('INSERT INTO frames VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run('fr_up', 'proj_real', null, 'fr_up', 'User Uploads', null, null, 'uploads', null, 'completed', 0, 2001, 2001);

    const insMsg = db.prepare('INSERT INTO frame_messages VALUES (?,?,?,?)');
    insMsg.run('fr_main', 0, JSON.stringify({ role: 'user', content: [{ type: 'text', text: '[System] <skill_discovery>hidden</skill_discovery>' }, { type: 'text', text: 'Analyze kinetics please' }] }), 'u0');
    insMsg.run('fr_main', 1, JSON.stringify({ role: 'user', content: [{ type: 'image', source: { type: '_disk_ref', path: 'x.png', media_type: 'image/png' }, _saved_artifact: { filename: 'plot.png', vid: 'ver_img' } }] }), 'u1');
    insMsg.run('fr_main', 2, JSON.stringify({ role: 'assistant', content: [{ type: 'thinking', thinking: 'internal thought' }, { type: 'tool_use', id: 't1', name: 'python', input: { code: 'print(42)' } }, { type: 'text', text: 'Done! <script>alert(1)</script>' }] }), 'a1');
    insMsg.run('fr_sub', 0, JSON.stringify({ role: 'assistant', content: [{ type: 'text', text: 'Subagent done' }] }), 's1');

    // Create physical files in artifacts dir + DB rows (keep WAL open to test snapshot isolation)
    fs.mkdirSync(path.join(artDir, 'proj_example'), { recursive: true });
    fs.mkdirSync(path.join(artDir, 'proj_real'), { recursive: true });
    fs.writeFileSync(path.join(artDir, 'proj_example', 'seed.txt'), 'seed', 'utf8');
    fs.writeFileSync(path.join(artDir, 'proj_example', 'user_ex.txt'), 'user in example', 'utf8');
    fs.writeFileSync(path.join(artDir, 'proj_real', 'v1_test.txt'), 'Привет мир', 'utf8');
    fs.writeFileSync(path.join(artDir, 'proj_real', 'v1_plot.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    fs.writeFileSync(path.join(artDir, 'proj_real', 'v1_diag.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8');

    const insArt = db.prepare('INSERT INTO artifacts VALUES (?,?,?,?,?,?,?,?,?,?)');
    const insVer = db.prepare('INSERT INTO artifact_versions VALUES (?,?,?,?,?,?)');
    insArt.run('art_seed', 'proj_example', 'fr_seed', 'fr_seed', null, 'seed.txt', 1001, 'ver_seed', 0, 0);
    insVer.run('ver_seed', 'art_seed', 1, 'text/plain', 4, 'proj_example/seed.txt');

    insArt.run('art_ex_user', 'proj_example', 'fr_ex_user', 'fr_ex_user', null, 'user_ex.txt', 1500, 'ver_ex_user', 0, 0);
    insVer.run('ver_ex_user', 'art_ex_user', 1, 'text/plain', 15, 'proj_example/user_ex.txt');

    insArt.run('art_ru', 'proj_real', 'fr_main', 'fr_main', 'fld_sub', '%D0%A2%D0%B5%D1%81%D1%82.txt', 2400, 'ver_ru', 0, 0);
    insVer.run('ver_ru', 'art_ru', 1, 'text/plain', 19, 'proj_real/v1_test.txt');

    insArt.run('art_img', 'proj_real', 'fr_main', 'fr_main', null, 'plot.png', 2410, 'ver_img', 0, 0);
    insVer.run('ver_img', 'art_img', 1, 'image/png', 8, 'proj_real/v1_plot.png');

    insArt.run('art_svg', 'proj_real', 'fr_main', 'fr_main', null, 'diag.svg', 2420, 'ver_svg', 0, 0);
    insVer.run('ver_svg', 'art_svg', 1, 'image/svg+xml', 44, 'proj_real/v1_diag.svg');

    // Keep db open during snapshot read & HTTP tests to verify concurrent WAL snapshot handling
    const idxNoExamples = scienceArchive.loadArchiveIndex({ scienceDir, includeExamples: false });
    assert.equal(idxNoExamples.chats.some(c => c.id === 'fr_seed'), false);
    assert.equal(idxNoExamples.chats.some(c => c.id === 'fr_ex_user'), true, 'user chat in Example project must stay visible');
    assert.equal(idxNoExamples.chats.some(c => c.id === 'fr_up'), false, 'uploads placeholder frame excluded from chat list');
    const ruArt = idxNoExamples.artifacts.find(a => a.id === 'art_ru');
    assert.equal(ruArt.displayName, 'Тест.txt');
    assert.equal(ruArt.relFolderPath, 'Reports/Final');

    const chatData = scienceArchive.loadChatTranscript('fr_main', { scienceDir });
    assert.equal(chatData.subframes.length, 1);
    assert.equal(chatData.messages[0].systemBlocks.length, 1);
    assert.equal(chatData.messages[0].blocks[0].text, 'Analyze kinetics please');
    assert.equal(chatData.messages[1].blocks[0].artifactId, 'art_img');

    const expRes = scienceArchive.exportScienceArchive({ scienceDir, outDir: exportDir });
    assert.equal(expRes.filesCount, 4);
    assert.equal(expRes.chatsCount, 2);
    assert.ok(fs.existsSync(path.join(exportDir, 'Real Research', 'Reports', 'Final', 'Тест.txt')));
    assert.ok(fs.existsSync(path.join(exportDir, 'Real Research', '_chats', 'Main Analysis.md')));
    assert.ok(fs.existsSync(path.join(exportDir, 'archive-data.js')));
    assert.ok(fs.existsSync(path.join(exportDir, 'archive-previews.js')));
    assert.ok(fs.existsSync(path.join(exportDir, 'index.html')));
    const previewJs = fs.readFileSync(path.join(exportDir, 'archive-previews.js'), 'utf8');
    assert.ok(previewJs.includes('window.__SCIENCE_PREVIEWS__'));
    assert.ok(previewJs.includes('Привет мир'));

    let launched = 0;
    const srv = createReaderServer({ scienceDir, launchScience: () => { launched += 1; } });
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    try {
      const archRes = await fetch(`http://127.0.0.1:${port}/api/archive`);
      assert.equal(archRes.status, 200);
      const archJson = await archRes.json();
      assert.equal(archJson.org.name, 'Test Org');

      const svgRes = await fetch(`http://127.0.0.1:${port}/api/file/art_svg`);
      assert.equal(svgRes.status, 200);
      assert.equal(svgRes.headers.get('content-security-policy'), 'sandbox');

      const evilPost = await fetch(`http://127.0.0.1:${port}/api/launch-science`, {
        method: 'POST',
        headers: { Origin: 'https://evil.example' }
      });
      assert.equal(evilPost.status, 403);

      const goodPost = await fetch(`http://127.0.0.1:${port}/api/launch-science`, {
        method: 'POST',
        headers: { Origin: `http://127.0.0.1:${port}` }
      });
      assert.equal(goodPost.status, 200);
      assert.equal(launched, 1);
    } finally {
      await new Promise(r => srv.close(r));
      try { db.close(); } catch {}
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

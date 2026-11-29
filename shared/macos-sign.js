/**
 * macOS Bundle Integrity & Inside-Out Ad-Hoc Code Signing Helpers
 * Fixes Apple Silicon / macOS AMFI crashes when patching Claude Desktop:
 *  - Computes live SHA-256 of app.asar header for Info.plist ElectronAsarIntegrity
 *  - Clears com.apple.quarantine & Finder/resource-fork detritus before signing
 *  - Preserves public entitlements (JIT, virtualization, media, network),
 *    adds com.apple.security.cs.disable-library-validation, and strips
 *    provisioning-profile-only keys that trigger AMFI SIGKILL on ad-hoc builds
 *  - Signs strictly inside-out (dylib/node -> nested Mach-O -> frameworks ->
 *    helper .app/.xpc/.appex bundles -> outer .app) instead of brittle --deep
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const DEFAULT_ELECTRON_ENTITLEMENTS = [
  'com.apple.security.cs.allow-jit',
  'com.apple.security.cs.allow-unsigned-executable-memory',
  'com.apple.security.cs.disable-library-validation'
];

const RESTRICTED_ENTITLEMENT_EXACT = new Set([
  'com.apple.application-identifier',
  'keychain-access-groups',
  'com.apple.security.application-groups'
]);

const RESTRICTED_ENTITLEMENT_PREFIXES = [
  'com.apple.developer.',
  'com.apple.private.'
];

const MACHO_MAGICS = new Set([
  0xfeedface, // MH_MAGIC
  0xcefaedfe, // MH_CIGAM
  0xfeedfacf, // MH_MAGIC_64
  0xcffaedfe  // MH_CIGAM_64
]);

const FAT_MAGICS = new Set([
  0xcafebabe, // FAT_MAGIC (big-endian; share check with nfat_arch <= 16)
  0xbebafeca, // FAT_CIGAM
  0xcafebabf, // FAT_MAGIC_64
  0xbfbafeca  // FAT_CIGAM_64
]);

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function defaultRunCmd(bin, args) {
  return execFileSync(bin, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

function stripBlobPrefix(out) {
  if (!out || typeof out !== 'string') return '';
  const xmlIdx = out.indexOf('<?xml');
  const plistIdx = out.indexOf('<plist');
  if (xmlIdx !== -1) return out.slice(xmlIdx);
  if (plistIdx !== -1) return out.slice(plistIdx);
  return out;
}

function isMachOBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) return false;
  const magic = buf.readUInt32BE(0);
  if (MACHO_MAGICS.has(magic)) return true;
  if (!FAT_MAGICS.has(magic)) return false;
  // Distinguish universal Mach-O FAT headers (small architecture count) from Java .class files
  const nfatArch = magic === 0xcafebabe || magic === 0xcafebabf
    ? buf.readUInt32BE(4)
    : buf.readUInt32LE(4);
  return nfatArch >= 1 && nfatArch <= 16;
}

function isMachOFile(filePath) {
  let fd;
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.size < 8) return false;
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(8);
    const bytesRead = fs.readSync(fd, buf, 0, 8, 0);
    return bytesRead === 8 && isMachOBuffer(buf);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function computeAsarHeaderSha256(asarPath) {
  const { getRawHeader } = require('@electron/asar');
  const { headerString } = getRawHeader(asarPath);
  return crypto.createHash('sha256').update(headerString, 'utf8').digest('hex');
}

function isRestrictedEntitlementKey(key) {
  if (RESTRICTED_ENTITLEMENT_EXACT.has(key)) return true;
  return RESTRICTED_ENTITLEMENT_PREFIXES.some(prefix => key.startsWith(prefix));
}

/**
 * Parses top-level <key>value</key> pairs out of an XML plist <dict>...</dict>
 * while keeping nested <dict>/<array> XML subtrees intact.
 */
function parseTopLevelPlistDict(xmlText) {
  const entries = new Map();
  if (!xmlText || typeof xmlText !== 'string') return entries;

  const rootOpen = /<dict(?:\s[^>]*)?>/i.exec(xmlText);
  if (!rootOpen) return entries;

  const startPos = rootOpen.index + rootOpen[0].length;
  const tagRe = /<(\/?)(dict|array|key|true|false|string|integer|real|data|date)(\s[^>]*)?(\/?)>/gi;
  tagRe.lastIndex = startPos;

  let depth = 0;
  let currentKey = null;
  let valueStart = -1;
  let rootEnd = -1;

  let match;
  while ((match = tagRe.exec(xmlText)) !== null) {
    const isClosing = match[1] === '/';
    const tag = match[2].toLowerCase();
    const isSelfClosing = match[4] === '/';

    if (currentKey === null && depth === 0 && tag === 'dict' && isSelfClosing) return entries;

    if (depth === 0 && isClosing && tag === 'dict') {
      rootEnd = match.index;
      break;
    }

    if (depth === 0 && !isClosing && tag === 'key' && !isSelfClosing) {
      const closeIdx = xmlText.indexOf('</key>', tagRe.lastIndex);
      if (closeIdx === -1) break;
      currentKey = xmlText.slice(tagRe.lastIndex, closeIdx).trim();
      tagRe.lastIndex = closeIdx + '</key>'.length;
      valueStart = tagRe.lastIndex;
      continue;
    }

    if (currentKey !== null) {
      if (isSelfClosing) {
        if (depth === 0) {
          entries.set(currentKey, xmlText.slice(valueStart, tagRe.lastIndex).trim());
          currentKey = null;
        }
        continue;
      }

      if (!isClosing) {
        depth += 1;
      } else {
        depth -= 1;
        if (depth === 0) {
          entries.set(currentKey, xmlText.slice(valueStart, match.index + match[0].length).trim());
          currentKey = null;
        }
      }
    }
  }

  return rootEnd === -1 && entries.size === 0 ? new Map() : entries;
}

function patchEntitlementsXml(xmlText, opts = {}) {
  const ensureKeys = opts.ensureKeys || DEFAULT_ELECTRON_ENTITLEMENTS;
  const entries = parseTopLevelPlistDict(xmlText);

  for (const key of Array.from(entries.keys())) {
    if (isRestrictedEntitlementKey(key)) {
      entries.delete(key);
    }
  }

  for (const key of ensureKeys) {
    entries.set(key, '<true/>');
  }

  const body = Array.from(entries.entries())
    .map(([k, valXml]) => `  <key>${escapeXml(k)}</key>\n  ${valXml}`)
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    body,
    '</dict>',
    '</plist>',
    ''
  ].join('\n');
}

function readBundleExecutableName(bundleDir) {
  const plistPath = path.join(bundleDir, 'Contents', 'Info.plist');
  try {
    if (fs.existsSync(plistPath)) {
      const txt = fs.readFileSync(plistPath, 'utf8');
      const m = /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(txt);
      if (m) return m[1].trim();
    }
  } catch {}
  return null;
}

function pathDepth(p) {
  return path.resolve(p).split(/[\\/]+/).filter(Boolean).length;
}

/**
 * Walks <appDir>/Contents without following symlinks and returns signing targets
 * ordered bottom-up (libraries -> inner Mach-Os -> nested bundles -> outer .app).
 */
function collectSignableTargets(appDir) {
  const contentsDir = path.join(appDir, 'Contents');
  if (!fs.existsSync(contentsDir)) {
    throw new Error(`Invalid macOS app bundle (missing Contents): ${appDir}`);
  }

  const libraries = [];
  const rawFiles = [];
  const subBundles = [];
  const bundleMainExes = new Set();

  const registerBundleMainExe = (bundlePath) => {
    const exeName = readBundleExecutableName(bundlePath);
    if (exeName) {
      bundleMainExes.add(path.resolve(bundlePath, 'Contents', 'MacOS', exeName));
    } else {
      const macosDir = path.join(bundlePath, 'Contents', 'MacOS');
      if (fs.existsSync(macosDir)) {
        try {
          for (const entry of fs.readdirSync(macosDir)) {
            if (entry === path.basename(bundlePath, path.extname(bundlePath))) {
              bundleMainExes.add(path.resolve(macosDir, entry));
            }
          }
        } catch {}
      }
    }
  };

  registerBundleMainExe(appDir);

  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (name === '_CodeSignature') continue;
      const fullPath = path.join(dir, name);
      let stat;
      try {
        stat = fs.lstatSync(fullPath);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;

      if (stat.isDirectory()) {
        const ext = path.extname(name).toLowerCase();
        if (ext === '.framework' || ext === '.app' || ext === '.xpc' || ext === '.appex') {
          if (ext !== '.framework') registerBundleMainExe(fullPath);
          subBundles.push({
            path: fullPath,
            ext,
            depth: pathDepth(fullPath),
            rank: ext === '.framework' ? 0 : 1
          });
        }
        walk(fullPath);
        continue;
      }

      if (!stat.isFile()) continue;
      const ext = path.extname(name).toLowerCase();
      if (ext === '.dylib' || ext === '.so' || ext === '.node') {
        libraries.push(fullPath);
      } else if (ext !== '.class' && ext !== '.jar' && ext !== '.js' && ext !== '.json' && ext !== '.asar') {
        rawFiles.push(fullPath);
      }
    }
  };

  walk(contentsDir);

  const machos = rawFiles.filter(f => !bundleMainExes.has(path.resolve(f)) && isMachOFile(f));

  libraries.sort((a, b) => pathDepth(b) - pathDepth(a) || a.localeCompare(b));
  machos.sort((a, b) => pathDepth(b) - pathDepth(a) || a.localeCompare(b));
  subBundles.sort((a, b) => b.depth - a.depth || a.rank - b.rank || a.path.localeCompare(b.path));

  return {
    libraries,
    machos,
    subBundles,
    rootBundle: appDir
  };
}

function resolveAsarIntegrityUpdates(plistObj, contentsDir, hashFn = computeAsarHeaderSha256) {
  const integrity = plistObj && plistObj.ElectronAsarIntegrity;
  if (!integrity || typeof integrity !== 'object') return [];

  const updates = [];
  for (const [relKey, entry] of Object.entries(integrity)) {
    const asarFile = path.resolve(contentsDir, ...relKey.split('/'));
    if (!fs.existsSync(asarFile)) continue;
    const expectedHash = entry && typeof entry.hash === 'string' ? entry.hash : null;
    const actualHash = hashFn(asarFile);
    updates.push({ relKey, asarFile, expectedHash, actualHash, matches: expectedHash === actualHash });
  }
  return updates;
}

function readInfoPlistAsJson(plistPath, runCmd = defaultRunCmd) {
  const rawJson = runCmd('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plistPath]);
  return JSON.parse(rawJson);
}

function escapePlistBuddyKey(keyPathSegment) {
  return String(keyPathSegment).replace(/:/g, '\\:');
}

function updateDarwinAsarIntegrity(appDir, deps = {}) {
  const runCmd = deps.runCmd || defaultRunCmd;
  const hashFn = deps.hashFn || computeAsarHeaderSha256;
  const plistPath = path.join(appDir, 'Contents', 'Info.plist');
  if (!fs.existsSync(plistPath)) return { updated: 0, cleared: false };

  let plistObj = null;
  try {
    plistObj = readInfoPlistAsJson(plistPath, runCmd);
  } catch {
    return { updated: 0, cleared: false };
  }

  const updates = resolveAsarIntegrityUpdates(plistObj, path.join(appDir, 'Contents'), hashFn);
  if (updates.length === 0) return { updated: 0, cleared: false };

  let updated = 0;
  try {
    for (const u of updates) {
      if (u.matches) continue;
      const keyExpr = `Set :ElectronAsarIntegrity:${escapePlistBuddyKey(u.relKey)}:hash ${u.actualHash}`;
      runCmd('/usr/libexec/PlistBuddy', ['-c', keyExpr, plistPath]);
      updated += 1;
    }
    return { updated, cleared: false };
  } catch {
    try {
      runCmd('/usr/libexec/PlistBuddy', ['-c', 'Delete :ElectronAsarIntegrity', plistPath]);
      return { updated, cleared: true };
    } catch {
      return { updated, cleared: false };
    }
  }
}

function verifyDarwinAsarIntegrity(appDir, deps = {}) {
  const runCmd = deps.runCmd || defaultRunCmd;
  const hashFn = deps.hashFn || computeAsarHeaderSha256;
  const plistPath = path.join(appDir, 'Contents', 'Info.plist');
  if (!fs.existsSync(plistPath)) return { present: false, ok: true, items: [] };

  const plistObj = readInfoPlistAsJson(plistPath, runCmd);
  const items = resolveAsarIntegrityUpdates(plistObj, path.join(appDir, 'Contents'), hashFn);
  if (items.length === 0) return { present: false, ok: true, items: [] };

  return {
    present: true,
    ok: items.every(i => i.matches),
    items
  };
}

function extractEntitlements(targetPath, runCmd) {
  const candidates = [
    ['-d', '--entitlements', '-', '--xml', targetPath],
    ['-d', '--entitlements', ':-', targetPath]
  ];
  for (const args of candidates) {
    try {
      const out = runCmd('codesign', args);
      const xml = stripBlobPrefix(out);
      if (xml && xml.includes('<plist')) return xml;
    } catch {}
  }
  return '';
}

function hasHardenedRuntime(targetPath) {
  try {
    const { spawnSync } = require('child_process');
    const res = spawnSync('codesign', ['-dv', targetPath], { encoding: 'utf8' });
    const combined = `${res.stderr || ''}\n${res.stdout || ''}`;
    return /\bflags=0x[0-9a-f]*\([^)]*\bruntime\b/i.test(combined);
  } catch {
    return false;
  }
}

function clearDarwinQuarantine(appDir, runCmd = defaultRunCmd) {
  try {
    runCmd('xattr', ['-cr', appDir]);
    return;
  } catch {}
  try {
    runCmd('xattr', ['-d', '-r', 'com.apple.quarantine', appDir]);
  } catch {}
}

function signTargetWithEntitlements(targetPath, { runtime, entitlementsXml, tmpFiles, runCmd }) {
  const args = ['--force', '--sign', '-'];
  if (entitlementsXml) {
    const tmpPlist = path.join(os.tmpdir(), `claude_ent_${process.pid}_${tmpFiles.length}.plist`);
    fs.writeFileSync(tmpPlist, entitlementsXml, 'utf8');
    tmpFiles.push(tmpPlist);
    args.push('--entitlements', tmpPlist);
  }

  if (runtime) {
    try {
      runCmd('codesign', [...args, '--options', 'runtime', targetPath]);
      return;
    } catch (err) {
      // Fallback without --options runtime if a specific sub-binary rejects runtime flag
      runCmd('codesign', [...args, targetPath]);
      return;
    }
  }
  runCmd('codesign', [...args, targetPath]);
}

function resignMacAppBundle(appDir, deps = {}) {
  const runCmd = deps.runCmd || defaultRunCmd;
  const targets = collectSignableTargets(appDir);
  const tmpFiles = [];
  let signedCount = 0;

  try {
    clearDarwinQuarantine(appDir, runCmd);

    for (const lib of targets.libraries) {
      runCmd('codesign', ['--force', '--sign', '-', lib]);
      signedCount += 1;
    }

    for (const bin of targets.machos) {
      const origEnt = extractEntitlements(bin, runCmd);
      const useRuntime = deps.checkRuntime ? deps.checkRuntime(bin) : hasHardenedRuntime(bin, runCmd);
      const patchedEnt = origEnt
        ? patchEntitlementsXml(origEnt, { ensureKeys: useRuntime ? ['com.apple.security.cs.disable-library-validation'] : [] })
        : '';
      signTargetWithEntitlements(bin, { runtime: useRuntime, entitlementsXml: patchedEnt, tmpFiles, runCmd });
      signedCount += 1;
    }

    for (const sub of targets.subBundles) {
      if (sub.ext === '.framework') {
        runCmd('codesign', ['--force', '--sign', '-', sub.path]);
      } else {
        const origEnt = extractEntitlements(sub.path, runCmd);
        const patchedEnt = patchEntitlementsXml(origEnt, { ensureKeys: DEFAULT_ELECTRON_ENTITLEMENTS });
        signTargetWithEntitlements(sub.path, { runtime: true, entitlementsXml: patchedEnt, tmpFiles, runCmd });
      }
      signedCount += 1;
    }

    const rootOrigEnt = extractEntitlements(targets.rootBundle, runCmd);
    const rootPatchedEnt = patchEntitlementsXml(rootOrigEnt, { ensureKeys: DEFAULT_ELECTRON_ENTITLEMENTS });
    signTargetWithEntitlements(targets.rootBundle, {
      runtime: true,
      entitlementsXml: rootPatchedEnt,
      tmpFiles,
      runCmd
    });
    signedCount += 1;

    runCmd('codesign', ['--verify', '--deep', '--strict', targets.rootBundle]);
    return { signedCount, verified: true };
  } finally {
    for (const f of tmpFiles) {
      try { fs.unlinkSync(f); } catch {}
    }
  }
}

function verifyMacAppSignature(appDir, deps = {}) {
  const runCmd = deps.runCmd || defaultRunCmd;
  try {
    runCmd('codesign', ['--verify', '--deep', '--strict', appDir]);
    let quarantined = false;
    try {
      const q = runCmd('xattr', ['-p', 'com.apple.quarantine', appDir]);
      quarantined = Boolean(q && q.trim());
    } catch {}
    return { valid: true, quarantined, error: '' };
  } catch (err) {
    const msg = (err && (err.stderr || err.message) || 'verification failed').toString().trim();
    return { valid: false, quarantined: false, error: msg };
  }
}

module.exports = {
  DEFAULT_ELECTRON_ENTITLEMENTS,
  computeAsarHeaderSha256,
  isMachOBuffer,
  isMachOFile,
  isRestrictedEntitlementKey,
  parseTopLevelPlistDict,
  patchEntitlementsXml,
  collectSignableTargets,
  resolveAsarIntegrityUpdates,
  updateDarwinAsarIntegrity,
  verifyDarwinAsarIntegrity,
  clearDarwinQuarantine,
  resignMacAppBundle,
  verifyMacAppSignature
};

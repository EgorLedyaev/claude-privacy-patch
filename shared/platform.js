/**
 * Cross-platform path discovery, version comparison, process control,
 * shim/PATH management, and native policy helpers for Windows, macOS, and Linux.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync, execFileSync } = require('child_process');

const PLATFORM = process.platform; // 'win32' | 'darwin' | 'linux'
const HOME = os.homedir();

function getShimDir() {
  return path.join(HOME, '.claude-privacy', 'bin');
}

function compareVersions(a, b) {
  const pa = String(a || '0').replace(/^v/i, '').split(/[^0-9]+/).map(Number);
  const pb = String(b || '0').replace(/^v/i, '').split(/[^0-9]+/).map(Number);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const na = pa[i] || 0;
    const nb = pb[i] || 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

function runPowerShell(script) {
  const b64 = Buffer.from(script, 'utf16le').toString('base64');
  return execFileSync('powershell.exe', ['-NoProfile', '-EncodedCommand', b64], {
    stdio: ['ignore', 'pipe', 'ignore']
  }).toString('utf8').trim();
}

function canWriteDir(dir) {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

async function terminateProcess(names) {
  let killed = false;
  for (const name of names) {
    try {
      if (PLATFORM === 'win32') {
        execSync(`taskkill /f /im "${name}"`, { stdio: 'ignore' });
      } else {
        execSync(`pkill -f "${name}"`, { stdio: 'ignore' });
      }
      killed = true;
    } catch {}
  }
  if (killed) {
    await new Promise(r => setTimeout(r, 1200));
  }
  return killed;
}

function readAsarAppVersion(asarPath) {
  if (!fs.existsSync(asarPath)) return null;
  let fd;
  try {
    fd = fs.openSync(asarPath, 'r');
    const hdrBuf = Buffer.alloc(16);
    if (fs.readSync(fd, hdrBuf, 0, 16, 0) < 16) return null;
    const pickleSize = hdrBuf.readUInt32LE(4);
    const jsonSize = hdrBuf.readUInt32LE(12);
    if (jsonSize <= 0 || jsonSize > 32 * 1024 * 1024) return null;
    const jsonBuf = Buffer.alloc(jsonSize);
    fs.readSync(fd, jsonBuf, 0, jsonSize, 16);
    const hdr = JSON.parse(jsonBuf.toString('utf8'));
    const pkgEntry = hdr.files && hdr.files['package.json'];
    if (!pkgEntry) return null;
    const dataOffset = 8 + pickleSize + parseInt(pkgEntry.offset, 10);
    const pkgBuf = Buffer.alloc(pkgEntry.size);
    fs.readSync(fd, pkgBuf, 0, pkgEntry.size, dataOffset);
    return JSON.parse(pkgBuf.toString('utf8')).version || null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function readVersionInDir(appDir) {
  for (const rel of [path.join('resources', 'app.asar'), path.join('Contents', 'Resources', 'app.asar')]) {
    const ver = readAsarAppVersion(path.join(appDir, rel));
    if (ver) return ver;
  }
  const plist = path.join(appDir, 'Contents', 'Info.plist');
  if (fs.existsSync(plist)) {
    const txt = fs.readFileSync(plist, 'utf8');
    const m = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(txt);
    if (m) return m[1].trim();
  }
  return null;
}

/**
 * Discovers installed Claude Desktop installations across Windows (Squirrel + MSIX),
 * macOS, and Linux. Prefers writable in-place builds (Squirrel) over read-only Store MSIX.
 */
function findDesktopSources() {
  const candidates = [];

  if (PLATFORM === 'win32') {
    const squirrelRoot = path.join(process.env.LOCALAPPDATA || '', 'AnthropicClaude');
    if (fs.existsSync(squirrelRoot)) {
      for (const d of fs.readdirSync(squirrelRoot)) {
        if (!d.startsWith('app-')) continue;
        const appDir = path.join(squirrelRoot, d);
        const exe = path.join(appDir, 'claude.exe');
        if (fs.existsSync(exe) && fs.existsSync(path.join(appDir, 'resources', 'app.asar'))) {
          candidates.push({
            kind: 'squirrel',
            inPlace: true,
            rootDir: squirrelRoot,
            stubExe: path.join(squirrelRoot, 'claude.exe'),
            version: readVersionInDir(appDir) || d.slice(4),
            appDir,
            exeName: 'claude.exe'
          });
        }
      }
    }

    try {
      const psOut = runPowerShell(
        "$p = Get-AppxPackage -Name '*claude*' | Sort-Object Version -Descending | Select-Object -First 1; if ($p) { Write-Output ($p.Version + '|' + $p.InstallLocation) }"
      );
      if (psOut && psOut.includes('|')) {
        const [ver, loc] = psOut.split('|').map(s => s.trim());
        const appDir = path.join(loc, 'app');
        if (fs.existsSync(path.join(appDir, 'claude.exe'))) {
          candidates.push({
            kind: 'msix',
            inPlace: false,
            version: readVersionInDir(appDir) || ver,
            appDir,
            exeName: 'claude.exe'
          });
        }
      }
    } catch {}
  } else if (PLATFORM === 'darwin') {
    for (const base of ['/Applications/Claude.app', path.join(HOME, 'Applications', 'Claude.app')]) {
      if (fs.existsSync(path.join(base, 'Contents', 'Resources', 'app.asar'))) {
        candidates.push({
          kind: 'macos-app',
          inPlace: canWriteDir(path.join(base, 'Contents', 'Resources')),
          version: readVersionInDir(base) || '0.0.0',
          appDir: base,
          exeName: 'Claude'
        });
      }
    }
  } else {
    for (const base of ['/opt/Claude', '/usr/lib/claude-desktop', '/usr/share/claude-desktop', path.join(HOME, '.local', 'share', 'claude-desktop')]) {
      if (fs.existsSync(path.join(base, 'resources', 'app.asar'))) {
        candidates.push({
          kind: 'linux-dir',
          inPlace: canWriteDir(path.join(base, 'resources')),
          version: readVersionInDir(base) || '0.0.0',
          appDir: base,
          exeName: fs.existsSync(path.join(base, 'claude-desktop')) ? 'claude-desktop' : 'claude'
        });
      }
    }
  }

  candidates.sort((a, b) => compareVersions(b.version, a.version));
  return candidates;
}

function findDesktopSource() {
  const all = findDesktopSources();
  return all.length > 0 ? all[0] : null;
}

/**
 * Resolves the primary target directory for Claude Desktop patching.
 */
function getDesktopTarget() {
  const sources = findDesktopSources();
  const inPlaceSrc = sources.find(s => s.inPlace);

  if (PLATFORM === 'win32') {
    if (inPlaceSrc) {
      return {
        kind: 'squirrel',
        inPlace: true,
        dir: inPlaceSrc.appDir,
        rootDir: inPlaceSrc.rootDir,
        stubExe: inPlaceSrc.stubExe,
        exePath: path.join(inPlaceSrc.appDir, 'claude.exe'),
        asarPath: path.join(inPlaceSrc.appDir, 'resources', 'app.asar'),
        enhancementsDir: path.join(inPlaceSrc.appDir, 'enhancements')
      };
    }
    const dir = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Claude-Patched');
    return {
      kind: 'copied',
      inPlace: false,
      dir,
      rootDir: dir,
      stubExe: path.join(dir, 'claude.exe'),
      exePath: path.join(dir, 'claude.exe'),
      asarPath: path.join(dir, 'resources', 'app.asar'),
      enhancementsDir: path.join(dir, 'enhancements')
    };
  }

  if (PLATFORM === 'darwin') {
    const appDir = inPlaceSrc ? inPlaceSrc.appDir : path.join(HOME, 'Applications', 'Claude-Patched.app');
    const contents = path.join(appDir, 'Contents');
    return {
      kind: 'macos-app',
      inPlace: Boolean(inPlaceSrc),
      dir: appDir,
      contentsDir: contents,
      exePath: path.join(contents, 'MacOS', 'Claude'),
      asarPath: path.join(contents, 'Resources', 'app.asar'),
      enhancementsDir: path.join(contents, 'enhancements')
    };
  }

  const dir = inPlaceSrc ? inPlaceSrc.appDir : path.join(HOME, '.local', 'share', 'claude-patched');
  const exeCandidate = fs.existsSync(path.join(dir, 'claude-desktop'))
    ? path.join(dir, 'claude-desktop')
    : path.join(dir, 'claude');
  return {
    kind: 'linux-dir',
    inPlace: Boolean(inPlaceSrc),
    dir,
    exePath: exeCandidate,
    asarPath: path.join(dir, 'resources', 'app.asar'),
    enhancementsDir: path.join(dir, 'enhancements')
  };
}

function getSciencePaths() {
  const scienceDir = path.join(HOME, '.claude-science');
  const configFile = path.join(scienceDir, 'config.toml');

  if (PLATFORM === 'win32') {
    const progDir = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'ClaudeScience');
    return {
      scienceDir,
      configFile,
      progDir,
      exePath: path.join(progDir, 'claude-science.exe'),
      cliPath: path.join(progDir, 'claude-science.com')
    };
  }
  if (PLATFORM === 'darwin') {
    let exePath = path.join(HOME, '.local', 'bin', 'claude-science');
    for (const c of [
      '/Applications/Claude Science.app/Contents/MacOS/claude-science',
      path.join(HOME, 'Applications', 'Claude Science.app', 'Contents', 'MacOS', 'claude-science'),
      '/usr/local/bin/claude-science',
      '/opt/homebrew/bin/claude-science'
    ]) {
      if (fs.existsSync(c)) { exePath = c; break; }
    }
    return { scienceDir, configFile, progDir: path.dirname(exePath), exePath, cliPath: exePath };
  }
  let exePath = path.join(HOME, '.local', 'bin', 'claude-science');
  for (const c of [exePath, '/usr/local/bin/claude-science', '/usr/bin/claude-science', '/opt/claude-science/claude-science']) {
    if (fs.existsSync(c)) { exePath = c; break; }
  }
  return { scienceDir, configFile, progDir: path.dirname(exePath), exePath, cliPath: exePath };
}

/**
 * Resolves all real Claude Code CLI binaries without matching our own shims.
 */
function findAllClaudeCodeExes() {
  const binName = PLATFORM === 'win32' ? 'claude.exe' : 'claude';
  const shimDir = path.resolve(getShimDir());
  const legacyLocalBin = path.resolve(path.join(HOME, '.local', 'bin'));
  const found = [];
  const seen = new Set();

  const pushUnique = (version, p) => {
    const resolved = path.resolve(p);
    if (seen.has(resolved.toLowerCase())) return;
    seen.add(resolved.toLowerCase());
    found.push({ version, path: resolved });
  };

  // Native Windows/Unix standalone binary (~/.local/bin/claude.exe or claude)
  const nativeLocal = path.join(legacyLocalBin, binName);
  if (fs.existsSync(nativeLocal)) {
    // Only add if it isn't our own bash wrapper script on Unix
    let isOurWrapper = false;
    try {
      const head = fs.readFileSync(nativeLocal, { encoding: 'utf8', flag: 'r' }).slice(0, 128);
      if (head.includes('claude-safe.js')) isOurWrapper = true;
    } catch {}
    if (!isOurWrapper) pushUnique('9999.0.0', nativeLocal);
  }

  // Claude Desktop embedded Claude Code binaries (%APPDATA%\Claude\claude-code\<ver>\...)
  const desktopDataRoots = PLATFORM === 'win32'
    ? [path.join(process.env.APPDATA || '', 'Claude', 'claude-code')]
    : PLATFORM === 'darwin'
      ? [path.join(HOME, 'Library', 'Application Support', 'Claude', 'claude-code')]
      : [path.join(HOME, '.config', 'Claude', 'claude-code')];

  for (const base of desktopDataRoots) {
    if (!base || !fs.existsSync(base)) continue;
    for (const ver of fs.readdirSync(base)) {
      const vDir = path.join(base, ver);
      try { if (!fs.statSync(vDir).isDirectory()) continue; } catch { continue; }
      for (const sub of fs.readdirSync(vDir)) {
        const candidate = path.join(vDir, sub, binName);
        if (fs.existsSync(candidate)) pushUnique(ver, candidate);
      }
    }
  }

  try {
    const cmd = PLATFORM === 'win32' ? 'where.exe claude' : 'which -a claude';
    const out = execSync(cmd, { stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8').trim();
    if (out) {
      for (const line of out.split(/\r?\n/)) {
        const p = line.trim();
        if (!p) continue;
        const dir = path.resolve(path.dirname(p));
        if (dir === shimDir) continue;
        if (dir === legacyLocalBin && /\.(cmd|bat)$/i.test(p)) continue;
        pushUnique('0.0.1', p);
      }
    }
  } catch {}

  found.sort((a, b) => compareVersions(b.version, a.version));
  return found;
}

function findClaudeCodeExe() {
  const all = findAllClaudeCodeExes();
  return all.length > 0 ? all[0].path : null;
}

/**
 * Applies native Enterprise Policies where genuinely supported.
 * Note: Claude Desktop reads HKCU\SOFTWARE\Policies\Claude DWORD values.
 * Claude Code CLI v2.1.308 only reads a JSON string under HKCU\...\ClaudeCode\Settings
 * and prompts interactive consent on arbitrary env overrides, so Code relies on ~/.claude/settings.json
 * and we clean up obsolete ClaudeCode DWORD values rather than leaving dead keys.
 */
function applyEnterprisePolicies(product, opts = {}) {
  if (product === 'code') {
    if (PLATFORM === 'win32') {
      const regKey = 'HKCU\\SOFTWARE\\Policies\\ClaudeCode';
      for (const valName of ['disableEssentialTelemetry', 'disableNonessentialTelemetry', 'disableNonessentialServices', 'disableAutoUpdates']) {
        try { execSync(`reg delete "${regKey}" /v ${valName} /f`, { stdio: 'ignore' }); } catch {}
      }
      return true;
    }
    return false;
  }

  if (PLATFORM === 'win32') {
    const regKey = 'HKCU\\SOFTWARE\\Policies\\Claude';
    for (const valName of ['disableEssentialTelemetry', 'disableNonessentialTelemetry', 'disableNonessentialServices']) {
      execSync(`reg add "${regKey}" /v ${valName} /t REG_DWORD /d 1 /f`, { stdio: 'ignore' });
    }
    if (opts.lockUpdates === true) {
      execSync(`reg add "${regKey}" /v disableAutoUpdates /t REG_DWORD /d 1 /f`, { stdio: 'ignore' });
    } else if (opts.lockUpdates === false) {
      try { execSync(`reg delete "${regKey}" /v disableAutoUpdates /f`, { stdio: 'ignore' }); } catch {}
    }
    return true;
  }

  if (PLATFORM === 'darwin') {
    const domain = 'com.anthropic.claudefordesktop';
    try {
      for (const valName of ['disableEssentialTelemetry', 'disableNonessentialTelemetry', 'disableNonessentialServices']) {
        execSync(`defaults write ${domain} ${valName} -bool true`, { stdio: 'ignore' });
      }
      if (opts.lockUpdates === true) {
        execSync(`defaults write ${domain} disableAutoUpdates -bool true`, { stdio: 'ignore' });
      } else if (opts.lockUpdates === false) {
        try { execSync(`defaults delete ${domain} disableAutoUpdates`, { stdio: 'ignore' }); } catch {}
      }
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

function getWindowsSystemProxyStatus() {
  if (PLATFORM !== 'win32') return null;
  try {
    const out = execSync('reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"', {
      stdio: ['ignore', 'pipe', 'ignore']
    }).toString('utf8');
    const enMatch = /ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(out);
    const srvMatch = /ProxyServer\s+REG_SZ\s+(.+)/i.exec(out);
    return {
      enabled: Boolean(enMatch && parseInt(enMatch[1], 16) === 1),
      server: srvMatch ? srvMatch[1].trim() : ''
    };
  } catch {
    return { enabled: false, server: '' };
  }
}

function createWindowsShortcut(lnkPath, { targetPath, args = '', workDir = '', iconLocation = '', description = '' }) {
  if (PLATFORM !== 'win32') return;
  fs.mkdirSync(path.dirname(lnkPath), { recursive: true });
  const esc = s => String(s).replace(/\\/g, '\\\\').replace(/"/g, '""');
  const lines = [
    'Set sh = CreateObject("WScript.Shell")',
    `Set lnk = sh.CreateShortcut("${esc(lnkPath)}")`,
    `lnk.TargetPath = "${esc(targetPath)}"`,
    `lnk.Arguments = "${esc(args)}"`,
    `lnk.WorkingDirectory = "${esc(workDir)}"`,
    iconLocation ? `lnk.IconLocation = "${esc(iconLocation)}"` : '',
    description ? `lnk.Description = "${esc(description)}"` : '',
    'lnk.Save'
  ].filter(Boolean);

  const vbsPath = path.join(os.tmpdir(), `lnk_${Date.now()}_${Math.random().toString(16).slice(2)}.vbs`);
  fs.writeFileSync(vbsPath, lines.join('\r\n'), 'utf8');
  try {
    execFileSync('cscript.exe', ['//nologo', vbsPath], { stdio: 'ignore' });
  } finally {
    try { fs.unlinkSync(vbsPath); } catch {}
  }
}

/**
 * Places dir first in User PATH and broadcasts WM_SETTINGCHANGE on Windows,
 * or manages an idempotent shell profile block on macOS/Linux.
 */
function ensureDirInFrontOfPath(dir = getShimDir()) {
  if (PLATFORM === 'win32') {
    const ps = `
$bin = '${dir.replace(/'/g, "''")}';
$cur = [Environment]::GetEnvironmentVariable('Path', 'User');
$parts = @();
if ($cur) { $parts = $cur -split ';' | Where-Object { $_ -and ($_.TrimEnd('\\') -ine $bin) } }
$next = (@($bin) + $parts) -join ';';
$changed = ($cur -ne $next);
if ($changed) {
  [Environment]::SetEnvironmentVariable('Path', $next, 'User');
}
Add-Type -Namespace Win32 -Name NativeMethods -MemberDefinition '[DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);';
$res = [UIntPtr]::Zero;
[Win32.NativeMethods]::SendMessageTimeout([IntPtr]0xffff, 0x001A, [UIntPtr]::Zero, 'Environment', 2, 3000, [ref]$res) | Out-Null;
if ($changed) { Write-Output 'UPDATED' } else { Write-Output 'OK' }
`;
    return runPowerShell(ps);
  }

  const startMarker = '# >>> claude-privacy-patch PATH >>>';
  const endMarker = '# <<< claude-privacy-patch PATH <<<';
  const block = `${startMarker}\nexport PATH="${dir}:$PATH"\n${endMarker}\n`;
  const rcCandidates = PLATFORM === 'darwin'
    ? [path.join(HOME, '.zshrc'), path.join(HOME, '.bash_profile')]
    : [path.join(HOME, '.bashrc'), path.join(HOME, '.zshrc'), path.join(HOME, '.profile')];

  let updated = false;
  for (const rc of rcCandidates) {
    if (!fs.existsSync(rc) && rc !== rcCandidates[0]) continue;
    let txt = fs.existsSync(rc) ? fs.readFileSync(rc, 'utf8') : '';
    const blockRe = new RegExp(`${startMarker}[\\s\\S]*?${endMarker}\\n?`, 'g');
    txt = txt.replace(blockRe, '');
    txt = `${txt.trimEnd()}\n\n${block}`;
    fs.writeFileSync(rc, txt.replace(/^\n+/, ''), 'utf8');
    updated = true;
  }
  return updated ? 'UPDATED' : 'OK';
}

function getFirstUserPathEntry() {
  if (PLATFORM !== 'win32') {
    const p = (process.env.PATH || '').split(':')[0] || '';
    return p;
  }
  try {
    const out = runPowerShell("[Environment]::GetEnvironmentVariable('Path', 'User')");
    return (out.split(';')[0] || '').trim();
  } catch {
    return '';
  }
}

module.exports = {
  PLATFORM,
  HOME,
  getShimDir,
  compareVersions,
  canWriteDir,
  terminateProcess,
  readAsarAppVersion,
  readVersionInDir,
  findDesktopSources,
  findDesktopSource,
  getDesktopTarget,
  getSciencePaths,
  findAllClaudeCodeExes,
  findClaudeCodeExe,
  applyEnterprisePolicies,
  getWindowsSystemProxyStatus,
  createWindowsShortcut,
  ensureDirInFrontOfPath,
  ensureLocalBinInFrontOfPath: ensureDirInFrontOfPath,
  getFirstUserPathEntry
};

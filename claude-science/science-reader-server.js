#!/usr/bin/env node
/**
 * Local Read-Only Web Viewer Server for Claude Science (~/.claude-science)
 * Serves chats, artifacts, and previews on 127.0.0.1 only, with optional export
 * and a button in Settings to launch full Claude Science when subscription is active.
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const loadShared = (name) => fs.existsSync(path.join(__dirname, `${name}.js`))
  ? require(`./${name}`)
  : require(`../shared/${name}`);

const { PLATFORM, HOME, getSciencePaths, getShimDir } = loadShared('platform');
const { DEFAULT_PROXY, DEFAULT_TIMEZONE, getSciencePrivacyEnv } = loadShared('env-presets');
const {
  getScienceDataRoot,
  loadArchiveIndex,
  loadChatTranscript,
  resolveArtifactFile,
  chatToMarkdown,
  exportScienceArchive
} = require('./science-archive');
const { renderReaderHtml } = require('./science-reader-ui');

const MIME_MAP = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jsonl': 'application/x-ndjson; charset=utf-8',
  '.py': 'text/plain; charset=utf-8',
  '.js': 'text/plain; charset=utf-8',
  '.ts': 'text/plain; charset=utf-8',
  '.yml': 'text/plain; charset=utf-8',
  '.yaml': 'text/plain; charset=utf-8',
  '.toml': 'text/plain; charset=utf-8',
  '.r': 'text/plain; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};

function getMimeType(filename, fallbackType) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  return MIME_MAP[ext] || fallbackType || 'application/octet-stream';
}

function isAllowedLocalOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  return /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin);
}

function readJsonBody(req, maxBytes = 65536) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readConfiguredProxy(configFile) {
  try {
    if (fs.existsSync(configFile)) {
      const m = /^proxy\s*=\s*"([^"]+)"/m.exec(fs.readFileSync(configFile, 'utf8'));
      if (m) return m[1];
    }
  } catch {}
  return DEFAULT_PROXY;
}

function launchFullClaudeScience() {
  const sp = getSciencePaths();
  const shimDir = getShimDir();
  const safeWrapper = fs.existsSync(path.join(shimDir, 'claude-science-safe.js'))
    ? path.join(shimDir, 'claude-science-safe.js')
    : path.join(__dirname, 'claude-science-safe.js');

  const proxy = readConfiguredProxy(sp.configFile);
  if (fs.existsSync(safeWrapper)) {
    const child = spawn(process.execPath, [safeWrapper], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false
    });
    child.unref();
    return;
  }

  if (!fs.existsSync(sp.exePath)) {
    throw new Error(`Claude Science binary not found at ${sp.exePath}`);
  }
  const child = spawn(sp.exePath, [], {
    cwd: path.dirname(sp.exePath),
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
    env: {
      ...process.env,
      ...getSciencePrivacyEnv({ proxy, tz: DEFAULT_TIMEZONE })
    }
  });
  child.unref();
}

function openBrowserUrl(url) {
  try {
    if (PLATFORM === 'win32') {
      spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else if (PLATFORM === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {}
}

function buildContentDisposition(filename, forceDownload) {
  const safeAscii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename);
  const mode = forceDownload ? 'attachment' : 'inline';
  return `${mode}; filename="${safeAscii}"; filename*=UTF-8''${encoded}`;
}

function createReaderServer(opts = {}) {
  const scienceDir = getScienceDataRoot(opts);
  const launcher = opts.launchScience || launchFullClaudeScience;
  const cachedHtml = renderReaderHtml({ mode: 'live' });

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = url.pathname;
      const orgId = url.searchParams.get('orgId') || opts.orgId || '';

      if (req.method === 'GET' && pathname === '/') {
        const buf = Buffer.from(cachedHtml, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': buf.length,
          'Cache-Control': 'no-store'
        });
        res.end(buf);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/status') {
        const sp = getSciencePaths();
        return sendJson(res, 200, {
          scienceDir,
          proxy: readConfiguredProxy(sp.configFile),
          exeInstalled: fs.existsSync(sp.exePath)
        });
      }

      if (req.method === 'GET' && pathname === '/api/archive') {
        const idx = loadArchiveIndex({
          scienceDir,
          orgId,
          includeExamples: url.searchParams.get('includeExamples') !== '0',
          includeEphemeral: url.searchParams.get('includeEphemeral') !== '0'
        });
        return sendJson(res, 200, {
          org: idx.org,
          orgs: idx.orgs,
          projects: idx.projects,
          chats: idx.chats,
          artifacts: idx.artifacts.map(({ sourcePath: _sp, ...rest }) => rest)
        });
      }

      if (req.method === 'GET' && pathname.startsWith('/api/chat/')) {
        const parts = pathname.slice('/api/chat/'.length).split('/').filter(Boolean);
        const frameId = decodeURIComponent(parts[0] || '');
        const sub = parts[1] || '';
        const chatData = loadChatTranscript(frameId, { scienceDir, orgId });

        if (sub === 'markdown') {
          const md = chatToMarkdown(chatData, {
            includeTools: url.searchParams.get('includeTools') === '1',
            includeThinking: url.searchParams.get('includeThinking') === '1',
            includeSystem: url.searchParams.get('includeSystem') === '1'
          });
          const buf = Buffer.from(md, 'utf8');
          const fname = `${chatData.frame.name || 'chat'}.md`;
          res.writeHead(200, {
            'Content-Type': 'text/markdown; charset=utf-8',
            'Content-Length': buf.length,
            'Content-Disposition': buildContentDisposition(fname, true)
          });
          res.end(buf);
          return;
        }
        return sendJson(res, 200, chatData);
      }

      if (req.method === 'GET' && pathname.startsWith('/api/file/')) {
        const artifactId = decodeURIComponent(pathname.slice('/api/file/'.length));
        const fileInfo = resolveArtifactFile(artifactId, { scienceDir, orgId });
        if (!fileInfo) {
          return sendJson(res, 404, { error: 'File not found' });
        }

        const forceDownload = url.searchParams.get('download') === '1';
        const mime = getMimeType(fileInfo.displayName, fileInfo.contentType);
        const headers = {
          'Content-Type': mime,
          'Content-Length': fileInfo.sizeBytes,
          'Content-Disposition': buildContentDisposition(fileInfo.displayName, forceDownload),
          'X-Content-Type-Options': 'nosniff'
        };
        if (mime.startsWith('text/html') || mime.startsWith('image/svg+xml')) {
          headers['Content-Security-Policy'] = 'sandbox';
        }
        res.writeHead(200, headers);
        fs.createReadStream(fileInfo.fullPath).pipe(res);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/export') {
        if (!isAllowedLocalOrigin(req)) return sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
        const body = await readJsonBody(req);
        const result = exportScienceArchive({
          scienceDir,
          orgId: body.orgId || orgId,
          outDir: body.outDir || path.join(HOME, 'Documents', 'ClaudeScience-Export'),
          includeExamples: Boolean(body.includeExamples),
          includeEphemeral: Boolean(body.includeEphemeral)
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (req.method === 'POST' && pathname === '/api/launch-science') {
        if (!isAllowedLocalOrigin(req)) return sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
        launcher();
        return sendJson(res, 200, { ok: true });
      }

      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  });
}

async function startScienceReader(opts = {}) {
  const port = Number(opts.port || 0);
  const server = createReaderServer(opts);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const addr = server.address();
  const url = `http://127.0.0.1:${addr.port}/`;
  console.log('=== CLAUDE SCIENCE READ-ONLY ARCHIVE VIEWER ===');
  console.log(`URL: ${url}`);
  console.log('Mode: Local Read-Only snapshot (no subscription required). Press Ctrl+C to stop.');
  if (opts.open !== false) {
    openBrowserUrl(url);
  }
  return { server, url, port: addr.port };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const getArg = (name, fb) => {
    const i = args.indexOf(name);
    return i !== -1 && args[i + 1] ? args[i + 1] : fb;
  };
  startScienceReader({
    port: parseInt(getArg('--port', '0'), 10) || 0,
    orgId: getArg('--org-id', ''),
    open: !args.includes('--no-open')
  }).catch(err => {
    console.error('ERROR:', err.message);
    process.exit(1);
  });
}

module.exports = { createReaderServer, startScienceReader };

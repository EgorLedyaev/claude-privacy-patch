/**
 * Cross-Platform Read-Only Reader & Exporter for Claude Science (~/.claude-science)
 * Safely snapshots operon-cli.db (+ WAL/SHM) via Node.js built-in node:sqlite
 * without touching the original DB or bypassing any subscription/auth checks.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { HOME } = fs.existsSync(path.join(__dirname, 'platform.js'))
  ? require('./platform')
  : require('../shared/platform');

const RESERVED_WINDOWS_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9'
]);

const SYSTEM_TEXT_PREFIXES = [
  '[System] ',
  '[System]\n',
  "## Target's compacted history",
  '<system',
  '<skill_discovery'
];

function getScienceDataRoot(opts = {}) {
  return path.resolve(
    opts.scienceDir || process.env.CLAUDE_SCIENCE_HOME || path.join(HOME, '.claude-science')
  );
}

function loadSqliteDatabaseSync() {
  try {
    return require('node:sqlite').DatabaseSync;
  } catch (err) {
    throw new Error(
      `Claude Science Reader requires Node.js >= 22.5 with built-in node:sqlite (${err.message})`
    );
  }
}

function readActiveOrgInfo(scienceDir) {
  const file = path.join(scienceDir, 'active-org.json');
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function discoverScienceOrgs(scienceDir = getScienceDataRoot()) {
  const orgsRoot = path.join(scienceDir, 'orgs');
  if (!fs.existsSync(orgsRoot)) return [];

  const active = readActiveOrgInfo(scienceDir);
  const activeId = active && (active.org_uuid || active.orgId || active.id) || '';
  const activeName = active && (active.org_name || active.name) || '';

  const found = [];
  for (const entry of fs.readdirSync(orgsRoot)) {
    const orgDir = path.join(orgsRoot, entry);
    let stat;
    try {
      stat = fs.statSync(orgDir);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;
    const dbPath = path.join(orgDir, 'operon-cli.db');
    if (!fs.existsSync(dbPath)) continue;
    const dbStat = fs.statSync(dbPath);
    found.push({
      orgId: entry,
      name: entry === activeId && activeName ? activeName : entry,
      orgDir,
      dbPath,
      artifactsDir: path.join(orgDir, 'artifacts'),
      isActive: entry === activeId,
      lastModified: dbStat.mtimeMs
    });
  }

  found.sort((a, b) => (Number(b.isActive) - Number(a.isActive)) || (b.lastModified - a.lastModified));
  return found;
}

function resolveOrg(opts = {}) {
  const scienceDir = getScienceDataRoot(opts);
  const orgs = discoverScienceOrgs(scienceDir);
  if (orgs.length === 0) {
    throw new Error(`No Claude Science database found in ${path.join(scienceDir, 'orgs')}`);
  }
  const chosen = opts.orgId ? orgs.find(o => o.orgId === opts.orgId) : orgs[0];
  if (!chosen) {
    throw new Error(`Organization "${opts.orgId}" not found in ${path.join(scienceDir, 'orgs')}`);
  }
  return { scienceDir, org: chosen, orgs };
}

function withSnapshotDb(dbPath, fn) {
  if (!fs.existsSync(dbPath)) {
    throw new Error(`Database not found: ${dbPath}`);
  }
  const DatabaseSync = loadSqliteDatabaseSync();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sci-snap-'));
  try {
    const snapDb = path.join(tmpDir, 'operon-cli.db');
    fs.copyFileSync(dbPath, snapDb);
    for (const suffix of ['-wal', '-shm']) {
      const side = dbPath + suffix;
      if (fs.existsSync(side)) {
        fs.copyFileSync(side, snapDb + suffix);
      }
    }
    const db = new DatabaseSync(snapDb, { readOnly: true });
    try {
      return fn(db);
    } finally {
      try { db.close(); } catch {}
    }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

function decodeArtifactFilename(rawName) {
  const s = String(rawName || '').trim();
  if (!s) return 'untitled';
  if (!s.includes('%')) return s;
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function sanitizePathSegment(name, fallback = 'untitled') {
  let clean = decodeArtifactFilename(name)
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');

  if (!clean || clean === '.' || clean === '..') clean = fallback;

  const ext = path.extname(clean);
  const stem = clean.slice(0, clean.length - ext.length);
  if (RESERVED_WINDOWS_NAMES.has(stem.toUpperCase())) {
    clean = `_${clean}`;
  }
  if (clean.length > 150) {
    const keepExt = ext.slice(0, 24);
    clean = clean.slice(0, 150 - keepExt.length).trim() + keepExt;
  }
  return clean;
}

function ensureUniqueDestPath(dirPath, desiredFilename, usedSet) {
  const clean = sanitizePathSegment(desiredFilename);
  const ext = path.extname(clean);
  const stem = clean.slice(0, clean.length - ext.length);

  let candidate = clean;
  let n = 2;
  while (
    usedSet
      ? usedSet.has(path.join(dirPath, candidate).toLowerCase())
      : fs.existsSync(path.join(dirPath, candidate))
  ) {
    candidate = `${stem} (${n})${ext}`;
    n += 1;
  }
  const fullPath = path.join(dirPath, candidate);
  if (usedSet) usedSet.add(fullPath.toLowerCase());
  return { filename: candidate, fullPath };
}

function resolveSafePathInside(rootDir, relPath) {
  if (!relPath) return null;
  const resolvedRoot = path.resolve(rootDir);
  const cleaned = String(relPath).replace(/^[/\\]+/, '');
  const full = path.resolve(resolvedRoot, cleaned);
  const rel = path.relative(resolvedRoot, full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return full;
}

function buildFolderPathMap(folderRows) {
  const byId = new Map();
  for (const r of folderRows) byId.set(r.id, r);

  const cache = new Map();
  const buildParts = (folderId, stack = new Set()) => {
    if (!folderId || !byId.has(folderId)) return [];
    if (cache.has(folderId)) return cache.get(folderId);
    if (stack.has(folderId)) return [];
    stack.add(folderId);
    const row = byId.get(folderId);
    const parentParts = row.parent_id ? buildParts(row.parent_id, stack) : [];
    const parts = [...parentParts, sanitizePathSegment(row.name, 'folder')];
    cache.set(folderId, parts);
    return parts;
  };

  for (const r of folderRows) buildParts(r.id);
  return cache;
}

function isSeedChatRow(frameRow) {
  return frameRow.project_id === 'proj_example'
    && frameRow.conversation_type === 'agent'
    && !frameRow.model;
}

function isSystemPromptText(text) {
  const s = String(text || '').trimStart();
  if (!s) return false;
  return SYSTEM_TEXT_PREFIXES.some(p => s.startsWith(p));
}

function summarizeToolInput(name, input) {
  if (!input || typeof input !== 'object') return '';
  if (name === 'web_search' && input.query) return `query: "${input.query}"`;
  if (input.file_path) return `file: ${input.file_path}`;
  if (input.path) return `path: ${input.path}`;
  if (input.command) return String(input.command).slice(0, 140);
  if (input.code) return String(input.code).split('\n').slice(0, 2).join(' ').slice(0, 140);
  if (input.title) return String(input.title).slice(0, 120);
  if (input.filename) return String(input.filename).slice(0, 120);
  try {
    const raw = JSON.stringify(input);
    return raw.length > 160 ? `${raw.slice(0, 160)}...` : raw;
  } catch {
    return '';
  }
}

function extractToolResultText(block) {
  if (!block) return '';
  if (typeof block.content === 'string') return block.content;
  if (Array.isArray(block.content)) {
    const parts = [];
    for (const item of block.content) {
      if (item && item.type === 'text' && item.text) parts.push(item.text);
      else if (item && item.type === 'web_search_result' && item.title) {
        parts.push(`- ${item.title}${item.url ? ` (${item.url})` : ''}`);
      }
    }
    return parts.join('\n');
  }
  return '';
}

function parseMessageBlocks(msgJsonStr, versionToArtifact = new Map(), opts = {}) {
  let msg;
  try {
    msg = JSON.parse(msgJsonStr);
  } catch {
    return null;
  }

  const role = msg.role || 'assistant';
  const blocks = [];
  const systemBlocks = [];
  const rawContent = msg.content;

  const pushText = (txt) => {
    if (!txt || !String(txt).trim()) return;
    if (role === 'user' && isSystemPromptText(txt)) {
      systemBlocks.push({ type: 'system', text: String(txt) });
    } else {
      blocks.push({ type: 'text', text: String(txt) });
    }
  };

  if (typeof rawContent === 'string') {
    pushText(rawContent);
  } else if (Array.isArray(rawContent)) {
    for (const b of rawContent) {
      if (!b || typeof b !== 'object') continue;
      if (b.type === 'text') {
        pushText(b.text);
      } else if (b.type === 'thinking') {
        const t = b.thinking || b.text || '';
        if (t && String(t).trim()) {
          blocks.push({ type: 'thinking', text: String(t) });
        }
      } else if (b.type === 'tool_use' || b.type === 'server_tool_use') {
        blocks.push({
          type: 'tool_use',
          id: b.id || '',
          name: b.name || 'tool',
          summary: summarizeToolInput(b.name, b.input),
          inputText: b.input && typeof b.input.code === 'string' ? b.input.code : ''
        });
      } else if (b.type === 'web_search_tool_result') {
        const items = Array.isArray(b.content)
          ? b.content
            .filter(x => x && (x.title || x.url))
            .slice(0, 8)
            .map(x => `${x.title || x.url}${x.url ? ` — ${x.url}` : ''}`)
          : [];
        blocks.push({
          type: 'tool_result',
          name: 'web_search',
          summary: items.length > 0 ? items.join('\n') : 'No search items',
          isError: false
        });
      } else if (b.type === 'tool_result') {
        const rawRes = extractToolResultText(b);
        const clipped = rawRes.length > 800 ? `${rawRes.slice(0, 800)}\n... [truncated ${rawRes.length} chars]` : rawRes;
        blocks.push({
          type: 'tool_result',
          name: 'tool_result',
          summary: clipped,
          isError: Boolean(b.is_error)
        });
      } else if (b.type === 'image') {
        const vid = b._saved_artifact && b._saved_artifact.vid;
        const mappedArtifactId = vid && versionToArtifact.has(vid) ? versionToArtifact.get(vid) : null;
        const filename = (b._saved_artifact && b._saved_artifact.filename)
          || (b.source && b.source.path && path.basename(b.source.path))
          || 'image.png';
        const mediaType = (b.source && b.source.media_type) || 'image/png';
        let inlineDataUrl = '';
        if (opts.includeInlineBase64 && b.source && b.source.type === 'base64' && b.source.data && b.source.data.length <= 524288) {
          inlineDataUrl = `data:${mediaType};base64,${b.source.data}`;
        }
        blocks.push({
          type: 'image',
          filename: decodeArtifactFilename(filename),
          mediaType,
          artifactId: mappedArtifactId,
          versionId: vid || null,
          diskPath: b.source && b.source.path ? b.source.path : '',
          dataUrl: inlineDataUrl
        });
      }
    }
  }

  const hasHumanText = blocks.some(b => b.type === 'text' || b.type === 'image');
  const hasToolOrThinking = blocks.some(b => b.type === 'tool_use' || b.type === 'tool_result' || b.type === 'thinking');

  let displayKind = role;
  if (role === 'user' && !hasHumanText) {
    if (systemBlocks.length > 0 && !hasToolOrThinking) displayKind = 'system';
    else if (hasToolOrThinking) displayKind = 'tool';
    else displayKind = 'system';
  }

  return {
    role,
    displayKind,
    blocks,
    systemBlocks
  };
}

function loadArchiveIndex(opts = {}) {
  const { scienceDir, org, orgs } = resolveOrg(opts);
  const includeExamples = Boolean(opts.includeExamples);
  const includeEphemeral = Boolean(opts.includeEphemeral);

  return withSnapshotDb(org.dbPath, (db) => {
    const projectRows = db.prepare(`
      SELECT id, name, description, created_at, updated_at, archived_at
      FROM projects
      ORDER BY updated_at DESC
    `).all();

    const folderRows = db.prepare(`
      SELECT id, project_id, parent_id, name, sort_order, is_conversation_folder, is_user_uploads_folder
      FROM artifact_folders
    `).all();
    const folderPaths = buildFolderPathMap(folderRows);

    const frameRows = db.prepare(`
      SELECT f.id, f.project_id, f.parent_frame_id, f.root_frame_id, f.name,
             f.conversation_type, f.model, f.status, f.is_hidden, f.created_at, f.updated_at,
             (SELECT COUNT(*) FROM frame_messages fm WHERE fm.frame_id = f.id) AS message_count,
             (SELECT COUNT(*) FROM frames sf WHERE sf.root_frame_id = f.id AND sf.id != f.id) AS subframes_count
      FROM frames f
      ORDER BY f.updated_at DESC, f.created_at DESC
    `).all();

    const seedFrameIds = new Set();
    const frameById = new Map();
    for (const f of frameRows) {
      frameById.set(f.id, f);
      if (isSeedChatRow(f)) seedFrameIds.add(f.id);
    }

    const chats = [];
    for (const f of frameRows) {
      if (f.parent_frame_id !== null) continue;
      if (f.conversation_type === 'uploads') continue;
      const isSeed = seedFrameIds.has(f.id);
      if (!includeExamples && isSeed) continue;
      chats.push({
        id: f.id,
        projectId: f.project_id || '_orphan',
        name: f.name || '(без названия)',
        conversationType: f.conversation_type || 'agent',
        model: f.model || null,
        status: f.status || 'completed',
        createdAt: f.created_at,
        updatedAt: f.updated_at,
        messageCount: f.message_count || 0,
        subframesCount: f.subframes_count || 0,
        isSeed
      });
    }

    const artifactRows = db.prepare(`
      SELECT a.id, a.project_id, a.root_frame_id, a.frame_id, a.folder_id, a.filename,
             a.created_at, a.latest_version_id, a.is_user_upload, a.is_ephemeral,
             av.version_number, av.content_type, av.size_bytes, av.storage_path
      FROM artifacts a
      LEFT JOIN artifact_versions av ON av.id = a.latest_version_id
      ORDER BY a.created_at DESC
    `).all();

    const artifacts = [];
    for (const a of artifactRows) {
      if (!includeEphemeral && a.is_ephemeral) continue;
      const linkedFrameId = a.root_frame_id || a.frame_id || '';
      const isSeed = a.project_id === 'proj_example' && (!linkedFrameId || seedFrameIds.has(linkedFrameId) || (() => {
        const lf = frameById.get(linkedFrameId);
        return !lf || (!lf.model && lf.conversation_type === 'agent');
      })());
      if (!includeExamples && isSeed) continue;

      const folderParts = a.folder_id && folderPaths.has(a.folder_id)
        ? folderPaths.get(a.folder_id)
        : (a.is_user_upload ? ['User Uploads'] : []);
      const relFolderPath = folderParts.join('/');
      const displayName = decodeArtifactFilename(a.filename);
      const sourcePath = resolveSafePathInside(org.artifactsDir, a.storage_path);
      const exists = Boolean(sourcePath && fs.existsSync(sourcePath));

      artifacts.push({
        id: a.id,
        versionId: a.latest_version_id,
        projectId: a.project_id || '_orphan',
        rootFrameId: a.root_frame_id || null,
        frameId: a.frame_id || null,
        folderId: a.folder_id || null,
        relFolderPath,
        rawFilename: a.filename,
        displayName,
        versionNumber: a.version_number || 1,
        contentType: a.content_type || 'application/octet-stream',
        sizeBytes: a.size_bytes || (exists ? fs.statSync(sourcePath).size : 0),
        storagePath: a.storage_path || '',
        sourcePath,
        exists,
        isEphemeral: Boolean(a.is_ephemeral),
        isUserUpload: Boolean(a.is_user_upload),
        isSeed,
        createdAt: a.created_at
      });
    }

    const projects = [];
    for (const p of projectRows) {
      const pChats = chats.filter(c => c.projectId === p.id);
      const pArts = artifacts.filter(a => a.projectId === p.id);
      if (!includeExamples && p.id === 'proj_example' && pChats.length === 0 && pArts.length === 0) {
        continue;
      }
      projects.push({
        id: p.id,
        name: p.name || p.id,
        description: p.description || '',
        isExampleProject: p.id === 'proj_example',
        createdAt: p.created_at,
        updatedAt: p.updated_at,
        chatsCount: pChats.length,
        artifactsCount: pArts.length
      });
    }

    // Include any orphan items if present
    const knownProjIds = new Set(projects.map(p => p.id));
    const orphanChats = chats.filter(c => !knownProjIds.has(c.projectId));
    const orphanArts = artifacts.filter(a => !knownProjIds.has(a.projectId));
    if (orphanChats.length > 0 || orphanArts.length > 0) {
      projects.push({
        id: '_orphan',
        name: 'Без проекта',
        description: 'Чаты и файлы вне проектов',
        isExampleProject: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        chatsCount: orphanChats.length,
        artifactsCount: orphanArts.length
      });
    }

    return {
      scienceDir,
      org,
      orgs,
      projects,
      chats,
      artifacts
    };
  });
}

function loadChatTranscript(frameId, opts = {}) {
  const { org } = resolveOrg(opts);
  return withSnapshotDb(org.dbPath, (db) => {
    const frame = db.prepare(`
      SELECT f.id, f.project_id, f.parent_frame_id, f.root_frame_id, f.name,
             f.agent_name, f.delegate_name, f.conversation_type, f.model, f.status,
             f.created_at, f.updated_at, p.name AS project_name
      FROM frames f
      LEFT JOIN projects p ON p.id = f.project_id
      WHERE f.id = ?
    `).get(frameId);

    if (!frame) {
      throw new Error(`Chat/frame "${frameId}" not found`);
    }

    const versionRows = db.prepare(`SELECT id, artifact_id FROM artifact_versions`).all();
    const versionToArtifact = new Map();
    for (const vr of versionRows) {
      if (vr.id && vr.artifact_id) versionToArtifact.set(vr.id, vr.artifact_id);
    }

    const msgRows = db.prepare(`
      SELECT idx, msg_json, msg_uuid
      FROM frame_messages
      WHERE frame_id = ?
      ORDER BY idx ASC
    `).all(frameId);

    const messages = [];
    for (const r of msgRows) {
      const parsed = parseMessageBlocks(r.msg_json, versionToArtifact, {
        includeInlineBase64: opts.includeInlineBase64 !== false
      });
      if (!parsed) continue;
      messages.push({
        idx: r.idx,
        uuid: r.msg_uuid || String(r.idx),
        ...parsed
      });
    }

    const rootId = frame.root_frame_id || frame.id;
    const subframes = db.prepare(`
      SELECT id, parent_frame_id, name, agent_name, delegate_name, model, status, created_at,
             (SELECT COUNT(*) FROM frame_messages fm WHERE fm.frame_id = frames.id) AS message_count
      FROM frames
      WHERE root_frame_id = ? AND id != ?
      ORDER BY created_at ASC
    `).all(rootId, frame.id);

    const linkedArtifacts = db.prepare(`
      SELECT a.id, a.filename, av.content_type, av.size_bytes, a.is_ephemeral
      FROM artifacts a
      LEFT JOIN artifact_versions av ON av.id = a.latest_version_id
      WHERE a.root_frame_id = ? OR a.frame_id = ?
      ORDER BY a.created_at ASC
    `).all(frame.id, frame.id).map(a => ({
      id: a.id,
      displayName: decodeArtifactFilename(a.filename),
      contentType: a.content_type || 'application/octet-stream',
      sizeBytes: a.size_bytes || 0,
      isEphemeral: Boolean(a.is_ephemeral)
    }));

    return {
      frame: {
        id: frame.id,
        projectId: frame.project_id,
        projectName: frame.project_name || frame.project_id,
        parentFrameId: frame.parent_frame_id,
        rootFrameId: frame.root_frame_id,
        name: frame.name || frame.delegate_name || frame.agent_name || frame.id,
        model: frame.model,
        status: frame.status,
        createdAt: frame.created_at,
        updatedAt: frame.updated_at
      },
      messages,
      subframes,
      linkedArtifacts
    };
  });
}

function resolveArtifactFile(artifactId, opts = {}) {
  const { org } = resolveOrg(opts);
  return withSnapshotDb(org.dbPath, (db) => {
    const row = db.prepare(`
      SELECT a.id, a.filename, av.content_type, av.size_bytes, av.storage_path
      FROM artifacts a
      LEFT JOIN artifact_versions av ON av.id = a.latest_version_id
      WHERE a.id = ?
    `).get(artifactId);

    if (!row || !row.storage_path) return null;
    const fullPath = resolveSafePathInside(org.artifactsDir, row.storage_path);
    if (!fullPath || !fs.existsSync(fullPath)) return null;

    return {
      id: row.id,
      displayName: decodeArtifactFilename(row.filename),
      contentType: row.content_type || 'application/octet-stream',
      sizeBytes: row.size_bytes || fs.statSync(fullPath).size,
      fullPath
    };
  });
}

function chatToMarkdown(chatData, opts = {}) {
  const includeThinking = Boolean(opts.includeThinking);
  const includeTools = Boolean(opts.includeTools);
  const includeSystem = Boolean(opts.includeSystem);

  const lines = [
    `# ${chatData.frame.name}`,
    '',
    `- **Project:** ${chatData.frame.projectName || ''}`,
    `- **Model:** ${chatData.frame.model || 'n/a'}`,
    `- **Date:** ${chatData.frame.createdAt ? new Date(chatData.frame.createdAt).toISOString() : ''}`,
    ''
  ];

  for (const m of chatData.messages) {
    if (m.displayKind === 'system' && !includeSystem) continue;
    if (m.displayKind === 'tool' && !includeTools) continue;

    const parts = [];
    for (const b of m.blocks) {
      if (b.type === 'text' && b.text) {
        parts.push(b.text.trim());
      } else if (b.type === 'image') {
        parts.push(`[Image: ${b.filename}]`);
      } else if (b.type === 'thinking' && includeThinking && b.text) {
        parts.push(`<details><summary>Thinking</summary>\n\n${b.text.trim()}\n\n</details>`);
      } else if (b.type === 'tool_use' && includeTools) {
        parts.push(`> **Tool \`${b.name}\`:** ${b.summary}`);
      } else if (b.type === 'tool_result' && includeTools && b.summary) {
        parts.push(`> **Result:** ${b.summary.slice(0, 300)}`);
      }
    }
    if (includeSystem && m.systemBlocks && m.systemBlocks.length > 0) {
      for (const sb of m.systemBlocks) {
        parts.push(`<details><summary>System context</summary>\n\n\`\`\`\n${sb.text.slice(0, 1200)}\n\`\`\`\n</details>`);
      }
    }

    if (parts.length === 0) continue;
    const roleLabel = m.role === 'user' ? 'User' : 'Claude';
    lines.push(`## ${roleLabel}`, '', parts.join('\n\n'), '');
  }

  return lines.join('\n');
}

const PREVIEW_TEXT_EXTS = new Set([
  '.md', '.txt', '.csv', '.tsv', '.json', '.jsonl',
  '.py', '.js', '.ts', '.yml', '.yaml', '.toml', '.log', '.r', '.xml', '.html'
]);
const MAX_INLINE_MD_BYTES = 2 * 1024 * 1024;
const MAX_INLINE_TEXT_BYTES = 307200;

function exportScienceArchive(opts = {}) {
  const outDir = path.resolve(opts.outDir || path.join(HOME, 'Documents', 'ClaudeScience-Export'));
  const index = loadArchiveIndex(opts);
  const { renderReaderHtml } = require('./science-reader-ui');

  fs.mkdirSync(outDir, { recursive: true });
  const usedPaths = new Set();
  const projectDirs = new Map();

  for (const p of index.projects) {
    const dirName = sanitizePathSegment(p.name, p.id);
    const { fullPath } = ensureUniqueDestPath(outDir, dirName, usedPaths);
    fs.mkdirSync(fullPath, { recursive: true });
    projectDirs.set(p.id, { dir: fullPath, folderName: path.basename(fullPath) });
  }

  let exportedFiles = 0;
  let missingFiles = 0;
  const exportedArtifacts = [];
  const previewTexts = {};

  for (const art of index.artifacts) {
    const projInfo = projectDirs.get(art.projectId);
    if (!projInfo) continue;

    if (!art.exists || !art.sourcePath) {
      missingFiles += 1;
      continue;
    }

    const subParts = art.relFolderPath ? art.relFolderPath.split('/').filter(Boolean) : [];
    if (art.isEphemeral) subParts.push('_ephemeral');
    const targetDir = subParts.length > 0 ? path.join(projInfo.dir, ...subParts) : projInfo.dir;
    fs.mkdirSync(targetDir, { recursive: true });

    const { filename: uniqueName, fullPath: dstFile } = ensureUniqueDestPath(targetDir, art.displayName, usedPaths);
    fs.copyFileSync(art.sourcePath, dstFile);
    exportedFiles += 1;

    const ext = path.extname(art.displayName).toLowerCase();
    const maxBytes = ext === '.md' ? MAX_INLINE_MD_BYTES : MAX_INLINE_TEXT_BYTES;
    if (PREVIEW_TEXT_EXTS.has(ext) && art.sizeBytes <= maxBytes) {
      try {
        previewTexts[art.id] = fs.readFileSync(art.sourcePath, 'utf8');
      } catch {}
    }

    const relFromOut = path.relative(outDir, dstFile).replace(/\\/g, '/');
    exportedArtifacts.push({
      ...art,
      exportedFilename: uniqueName,
      relPath: `./${relFromOut}`
    });
  }

  const staticTranscripts = {};
  let exportedChats = 0;

  for (const chat of index.chats) {
    const projInfo = projectDirs.get(chat.projectId);
    if (!projInfo) continue;
    const chatData = loadChatTranscript(chat.id, {
      orgId: index.org.orgId,
      scienceDir: index.scienceDir,
      includeInlineBase64: false
    });

    const chatsDir = path.join(projInfo.dir, '_chats');
    fs.mkdirSync(chatsDir, { recursive: true });
    const mdName = `${sanitizePathSegment(chat.name, chat.id)}.md`;
    const { fullPath: mdPath } = ensureUniqueDestPath(chatsDir, mdName, usedPaths);
    fs.writeFileSync(mdPath, chatToMarkdown(chatData, {
      includeThinking: opts.includeThinking,
      includeTools: opts.includeTools
    }), 'utf8');
    exportedChats += 1;

    // Compact transcript for offline index.html viewer
    staticTranscripts[chat.id] = {
      frame: chatData.frame,
      subframes: chatData.subframes,
      linkedArtifacts: chatData.linkedArtifacts,
      messages: chatData.messages.map(m => ({
        idx: m.idx,
        role: m.role,
        displayKind: m.displayKind,
        blocks: m.blocks.map(b => {
          if (b.type === 'tool_result' && b.summary && b.summary.length > 500) {
            return { ...b, summary: `${b.summary.slice(0, 500)}...` };
          }
          return b;
        }),
        systemBlocks: m.systemBlocks.map(sb => ({
          type: 'system',
          text: sb.text.length > 400 ? `${sb.text.slice(0, 400)}...` : sb.text
        }))
      }))
    };
  }

  const archivePayload = {
    exportedAt: new Date().toISOString(),
    org: { orgId: index.org.orgId, name: index.org.name },
    projects: index.projects,
    chats: index.chats,
    artifacts: exportedArtifacts.map(({ sourcePath: _sp, ...rest }) => rest),
    transcripts: staticTranscripts
  };

  // Escape '</script' sequences safely when embedding JSON into HTML script files
  const safeJson = JSON.stringify(archivePayload).replace(/<\//g, '<\\/');
  const safePreviews = JSON.stringify(previewTexts).replace(/<\//g, '<\\/');
  fs.writeFileSync(path.join(outDir, 'archive-data.js'), `window.__SCIENCE_ARCHIVE__ = ${safeJson};\n`, 'utf8');
  fs.writeFileSync(path.join(outDir, 'archive-previews.js'), `window.__SCIENCE_PREVIEWS__ = ${safePreviews};\n`, 'utf8');
  fs.writeFileSync(path.join(outDir, 'index.html'), renderReaderHtml({ mode: 'static' }), 'utf8');

  return {
    outDir,
    indexHtml: path.join(outDir, 'index.html'),
    orgName: index.org.name,
    projectsCount: index.projects.length,
    chatsCount: exportedChats,
    filesCount: exportedFiles,
    missingFiles
  };
}

module.exports = {
  getScienceDataRoot,
  discoverScienceOrgs,
  withSnapshotDb,
  decodeArtifactFilename,
  sanitizePathSegment,
  parseMessageBlocks,
  loadArchiveIndex,
  loadChatTranscript,
  resolveArtifactFile,
  chatToMarkdown,
  exportScienceArchive
};

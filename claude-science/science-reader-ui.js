/**
 * Shared HTML/CSS/JS UI renderer for Claude Science Read-Only Archive
 * Supports both live local HTTP mode ('live') and standalone file:// offline export ('static').
 */
function renderReaderHtml({ mode = 'live' } = {}) {
  const isStatic = mode === 'static';
  const staticScriptTag = isStatic
    ? '<script src="./archive-data.js"></script>\n<script src="./archive-previews.js"></script>'
    : '';

  return `<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Claude Science — Read-Only Archive</title>
  <style>
    :root {
      --bg: #f6f4ef;
      --surface: #ffffff;
      --surface-2: #efece4;
      --border: #ddd8cc;
      --text: #1f1e1b;
      --muted: #6c675e;
      --accent: #b85635;
      --accent-soft: #f5e6df;
      --user-bg: #eef2f6;
      --code-bg: #f3f1eb;
      --shadow: 0 2px 10px rgba(0, 0, 0, 0.06);
    }
    [data-theme="dark"] {
      --bg: #171715;
      --surface: #20201d;
      --surface-2: #2a2925;
      --border: #36342e;
      --text: #eae6dd;
      --muted: #9e988c;
      --accent: #d97757;
      --accent-soft: rgba(217, 119, 87, 0.16);
      --user-bg: #242a32;
      --code-bg: #141412;
      --shadow: 0 2px 12px rgba(0, 0, 0, 0.35);
    }
    * { box-sizing: border-box; }
    html, body { height: 100%; margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif; background: var(--bg); color: var(--text); font-size: 14px; line-height: 1.5; }
    button, input, select { font: inherit; color: inherit; }
    a { color: var(--accent); text-decoration: none; }
    a:hover { text-decoration: underline; }
    .app { display: flex; flex-direction: column; height: 100vh; }
    .topbar {
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      padding: 10px 16px; background: var(--surface); border-bottom: 1px solid var(--border);
      flex-shrink: 0;
    }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 600; font-size: 15px; }
    .badge {
      font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px;
      background: var(--accent-soft); color: var(--accent); letter-spacing: 0.02em;
    }
    .top-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .btn {
      background: var(--surface-2); border: 1px solid var(--border); border-radius: 7px;
      padding: 6px 11px; cursor: pointer; font-size: 13px; display: inline-flex; align-items: center; gap: 6px;
    }
    .btn:hover { border-color: var(--accent); }
    .btn-primary { background: var(--accent); color: #fff; border-color: var(--accent); }
    .btn-primary:hover { opacity: 0.92; }
    .workspace { display: grid; grid-template-columns: 290px minmax(0, 1fr) 330px; flex: 1; min-height: 0; }
    .pane { min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
    .sidebar { background: var(--surface); border-right: 1px solid var(--border); }
    .files-pane { background: var(--surface); border-left: 1px solid var(--border); }
    .pane-head { padding: 10px 12px; border-bottom: 1px solid var(--border); display: flex; flex-direction: column; gap: 8px; }
    .pane-scroll { flex: 1; overflow-y: auto; padding: 10px; }
    .search-input {
      width: 100%; padding: 7px 10px; border-radius: 7px; border: 1px solid var(--border);
      background: var(--bg); outline: none;
    }
    .search-input:focus { border-color: var(--accent); }
    .check-row { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted); cursor: pointer; user-select: none; }
    .project-group { margin-bottom: 12px; }
    .project-btn {
      width: 100%; text-align: left; background: none; border: none; padding: 6px 8px; border-radius: 6px;
      font-weight: 600; display: flex; justify-content: space-between; align-items: center; cursor: pointer;
    }
    .project-btn:hover, .project-btn.active { background: var(--surface-2); }
    .count-pill { font-size: 11px; color: var(--muted); font-weight: 500; }
    .chat-list { display: flex; flex-direction: column; gap: 2px; padding-left: 8px; margin-top: 3px; }
    .chat-item {
      width: 100%; text-align: left; background: none; border: none; border-radius: 6px;
      padding: 6px 8px; cursor: pointer; font-size: 13px; color: var(--text);
      display: flex; flex-direction: column; gap: 2px;
    }
    .chat-item:hover { background: var(--surface-2); }
    .chat-item.active { background: var(--accent-soft); color: var(--accent); font-weight: 500; }
    .chat-sub { font-size: 11px; color: var(--muted); }
    .main-pane { background: var(--bg); }
    .chat-header {
      padding: 12px 18px; background: var(--surface); border-bottom: 1px solid var(--border);
      display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap;
    }
    .chat-title { font-size: 16px; font-weight: 600; margin: 0; }
    .chat-meta { font-size: 12px; color: var(--muted); margin-top: 2px; display: flex; gap: 10px; flex-wrap: wrap; }
    .chat-controls { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .messages { max-width: 900px; width: 100%; margin: 0 auto; padding: 18px; display: flex; flex-direction: column; gap: 14px; }
    .msg {
      background: var(--surface); border: 1px solid var(--border); border-radius: 10px;
      padding: 12px 16px; box-shadow: var(--shadow);
    }
    .msg.user { background: var(--user-bg); }
    .msg.tool, .msg.system { background: var(--surface-2); padding: 8px 12px; font-size: 12.5px; }
    .msg-role { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); margin-bottom: 6px; }
    .msg-body p { margin: 0 0 8px 0; }
    .msg-body p:last-child { margin-bottom: 0; }
    .msg-body h1, .msg-body h2, .msg-body h3, .msg-body h4 { margin: 12px 0 6px 0; line-height: 1.3; }
    .msg-body ul, .msg-body ol { margin: 4px 0 8px 20px; padding: 0; }
    .msg-body blockquote { margin: 6px 0; padding: 4px 10px; border-left: 3px solid var(--accent); color: var(--muted); background: var(--surface-2); }
    .msg-body pre {
      position: relative; background: var(--code-bg); border: 1px solid var(--border); border-radius: 7px;
      padding: 10px 12px; overflow-x: auto; font-family: ui-monospace, Consolas, monospace; font-size: 12.5px; margin: 8px 0;
    }
    .msg-body code { background: var(--code-bg); padding: 1px 5px; border-radius: 4px; font-family: ui-monospace, Consolas, monospace; font-size: 12.5px; }
    .msg-body pre code { background: none; padding: 0; }
    .copy-code {
      position: absolute; top: 6px; right: 6px; font-size: 11px; padding: 2px 7px;
      border-radius: 5px; border: 1px solid var(--border); background: var(--surface); cursor: pointer;
    }
    .md-table { width: 100%; border-collapse: collapse; margin: 8px 0; font-size: 12.5px; display: block; overflow-x: auto; }
    .md-table th, .md-table td { border: 1px solid var(--border); padding: 5px 8px; text-align: left; }
    .md-table th { background: var(--surface-2); font-weight: 600; }
    details.trace { margin: 6px 0; border: 1px solid var(--border); border-radius: 7px; padding: 6px 10px; background: var(--surface-2); }
    details.trace summary { cursor: pointer; font-size: 12px; font-weight: 600; color: var(--muted); }
    details.trace pre { margin: 6px 0 0 0; white-space: pre-wrap; word-break: break-word; font-size: 12px; }
    .inline-img-card { margin: 8px 0; display: inline-flex; flex-direction: column; gap: 4px; border: 1px solid var(--border); padding: 6px; border-radius: 8px; background: var(--bg); max-width: 100%; }
    .inline-img-card img { max-width: 100%; max-height: 280px; border-radius: 4px; object-fit: contain; cursor: pointer; }
    .file-card {
      padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; margin-bottom: 6px;
      display: flex; justify-content: space-between; align-items: center; gap: 8px; background: var(--bg);
      cursor: pointer;
    }
    .file-card:hover { border-color: var(--accent); }
    .file-name { font-size: 13px; font-weight: 500; word-break: break-word; }
    .file-meta { font-size: 11px; color: var(--muted); }
    .tabs { display: flex; gap: 4px; }
    .tab { flex: 1; padding: 5px 8px; font-size: 12px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); cursor: pointer; text-align: center; }
    .tab.active { background: var(--accent-soft); border-color: var(--accent); color: var(--accent); font-weight: 600; }
    .subframe-bar { display: flex; gap: 6px; flex-wrap: wrap; padding: 8px 18px; background: var(--surface-2); border-bottom: 1px solid var(--border); font-size: 12px; align-items: center; }
    .chip { padding: 3px 9px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface); cursor: pointer; font-size: 12px; }
    .chip:hover { border-color: var(--accent); }
    .empty-state { padding: 36px 20px; text-align: center; color: var(--muted); }
    .modal-backdrop {
      position: fixed; inset: 0; background: rgba(0, 0, 0, 0.55); display: none;
      align-items: center; justify-content: center; padding: 20px; z-index: 1000;
    }
    .modal-backdrop.open { display: flex; }
    .modal {
      background: var(--surface); border: 1px solid var(--border); border-radius: 12px;
      max-width: min(1160px, 95vw); width: 100%; max-height: 92vh; display: flex; flex-direction: column; overflow: hidden; box-shadow: var(--shadow);
    }
    .modal-head { padding: 12px 16px; border-bottom: 1px solid var(--border); display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
    .modal-body { padding: 18px 22px; overflow: auto; flex: 1; }
    .preview-frame { width: 100%; height: 74vh; border: 1px solid var(--border); border-radius: 8px; background: #fff; }
    .preview-img { max-width: 100%; max-height: 74vh; display: block; margin: 0 auto; border-radius: 6px; }
    .kv-grid { display: grid; grid-template-columns: 150px 1fr; gap: 8px 12px; font-size: 13px; margin: 12px 0; }
    .kv-k { color: var(--muted); font-weight: 600; }
    .mobile-nav { display: none; gap: 6px; padding: 8px 12px; border-bottom: 1px solid var(--border); background: var(--surface); }
    @media (max-width: 1080px) {
      .workspace { grid-template-columns: 260px minmax(0, 1fr); }
      .files-pane { display: none; }
      .files-pane.mobile-open { display: flex; position: fixed; inset: 52px 0 0 0; z-index: 50; }
      .mobile-nav { display: flex; }
    }
    @media (max-width: 720px) {
      .workspace { grid-template-columns: 1fr; }
      .sidebar { display: none; }
      .sidebar.mobile-open { display: flex; position: fixed; inset: 52px 0 0 0; z-index: 50; }
    }
  </style>
</head>
<body>
<div class="app">
  <header class="topbar">
    <div class="brand">
      <span>Claude Science</span>
      <span class="badge">Read-Only Archive</span>
    </div>
    <div class="top-actions">
      <select id="orgSelect" class="btn" style="display:none;"></select>
      <button id="themeBtn" class="btn" title="Переключить тему">Тема</button>
      <button id="settingsBtn" class="btn">Настройки и Вход</button>
    </div>
  </header>

  <div class="mobile-nav">
    <button id="mobChatsBtn" class="btn">Проекты и чаты</button>
    <button id="mobFilesBtn" class="btn">Файлы</button>
  </div>

  <div class="workspace">
    <aside class="pane sidebar" id="sidebarPane">
      <div class="pane-head">
        <input id="searchInput" class="search-input" type="search" placeholder="Поиск чатов и файлов..." />
        <label class="check-row"><input id="chkExamples" type="checkbox" /> Показать демо-примеры (Example)</label>
      </div>
      <div class="pane-scroll" id="sidebarList">Загрузка...</div>
    </aside>

    <main class="pane main-pane">
      <div class="chat-header" id="chatHeader" style="display:none;">
        <div>
          <h1 class="chat-title" id="chatTitle"></h1>
          <div class="chat-meta" id="chatMeta"></div>
        </div>
        <div class="chat-controls">
          <label class="check-row"><input id="chkTools" type="checkbox" /> Шаги tool</label>
          <label class="check-row"><input id="chkThinking" type="checkbox" /> Thinking</label>
          <label class="check-row"><input id="chkSystem" type="checkbox" /> [System]</label>
          <button id="downloadMdBtn" class="btn">Скачать .md</button>
        </div>
      </div>
      <div class="subframe-bar" id="subframeBar" style="display:none;"></div>
      <div class="pane-scroll" id="messagesContainer">
        <div class="empty-state">Выберите проект или чат слева, чтобы прочитать историю и открыть файлы.</div>
      </div>
    </main>

    <aside class="pane files-pane" id="filesPane">
      <div class="pane-head">
        <div class="tabs">
          <button class="tab active" id="tabProjFiles">Файлы проекта</button>
          <button class="tab" id="tabChatFiles">Файлы чата</button>
        </div>
        <input id="fileFilterInput" class="search-input" type="search" placeholder="Фильтр по имени или расширению..." />
        <label class="check-row"><input id="chkEphemeral" type="checkbox" /> Показывать временные превью</label>
        <div class="chat-sub">Клик по файлу открывает встроенный рендер / превью</div>
      </div>
      <div class="pane-scroll" id="filesList"></div>
    </aside>
  </div>
</div>

<!-- Preview Modal -->
<div class="modal-backdrop" id="previewModal">
  <div class="modal">
    <div class="modal-head">
      <strong id="previewTitle">Файл</strong>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <button class="btn" id="previewToggleRawBtn" style="display:none;">Исходник</button>
        <button class="btn" id="previewCopyBtn" style="display:none;">Копировать текст</button>
        <a id="previewOpenTabLink" class="btn" target="_blank" rel="noopener noreferrer">В новой вкладке</a>
        <a id="previewDownloadLink" class="btn" download>Скачать</a>
        <button class="btn" id="closePreviewBtn">Закрыть</button>
      </div>
    </div>
    <div class="modal-body" id="previewBody"></div>
  </div>
</div>

<!-- Settings & Sign-In Modal -->
<div class="modal-backdrop" id="settingsModal">
  <div class="modal" style="max-width: 600px;">
    <div class="modal-head">
      <strong>Настройки, экспорт и вход в аккаунт</strong>
      <button class="btn" id="closeSettingsBtn">Закрыть</button>
    </div>
    <div class="modal-body">
      <p style="margin-top:0;">
        Вы находитесь в локальном <strong>Read-Only режиме</strong>: чаты и файлы читаются напрямую из локальной базы
        на вашем диске без активной подписки и без обхода защиты приложения.
      </p>
      <div class="kv-grid" id="settingsInfo"></div>
      <hr style="border:none;border-top:1px solid var(--border);margin:14px 0;" />
      <div style="display:flex;flex-direction:column;gap:10px;">
        ${isStatic ? `
          <div style="padding:10px;border-radius:8px;background:var(--surface-2);font-size:13px;">
            Это автономный оффлайн-архив (открыт локально). Чтобы открыть полный Claude Science для входа в аккаунт и работы с ИИ при наличии подписки, запустите <code>claude-science-safe</code> или ярлык Claude Science.
          </div>
        ` : `
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button id="exportArchiveBtn" class="btn">Экспортировать архив в ~/Documents/ClaudeScience-Export</button>
            <button id="launchScienceBtn" class="btn btn-primary">Войти в Claude Science (полный режим)</button>
          </div>
          <div id="settingsActionStatus" style="font-size:12.5px;color:var(--muted);"></div>
        `}
      </div>
    </div>
  </div>
</div>

${staticScriptTag}
<script>
(function () {
  const MODE = ${JSON.stringify(mode)};
  const state = {
    archive: null,
    status: null,
    selectedOrgId: '',
    selectedProjectId: null,
    selectedChatId: null,
    viewingFrameId: null,
    rootChatId: null,
    currentChatData: null,
    previewText: '',
    previewExt: '',
    previewRaw: false,
    fileTab: 'project',
    includeExamples: false,
    includeEphemeral: false,
    includeTools: false,
    includeThinking: false,
    includeSystem: false,
    searchQuery: '',
    fileQuery: ''
  };

  const savedTheme = localStorage.getItem('cpp-sci-theme') || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  document.documentElement.dataset.theme = savedTheme;

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeHref(url) {
    const u = String(url || '').trim();
    if (/^(https?:|\\.\\/|\\/api\\/)/i.test(u)) return u;
    return '#';
  }

  function formatBytes(bytes) {
    if (!bytes) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let v = bytes, i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return (i === 0 ? v : v.toFixed(1)) + ' ' + units[i];
  }

  function formatDate(ms) {
    if (!ms) return '';
    try { return new Date(ms).toLocaleString(); } catch { return ''; }
  }

  function renderInlineMd(escapedLine) {
    const codeTokens = [];
    let s = escapedLine.replace(/\`([^\`]+)\`/g, (_, code) => {
      const idx = codeTokens.length;
      codeTokens.push('<code>' + code + '</code>');
      return '\\u0000CODE' + idx + '\\u0000';
    });
    s = s.replace(/\\[([^\\]]+)\\]\\(([^)]+)\\)/g, (_, label, url) => {
      return '<a href="' + esc(safeHref(url)) + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
    });
    s = s.replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>');
    s = s.replace(/\\*([^*]+)\\*/g, '<em>$1</em>');
    return s.replace(/\\u0000CODE(\\d+)\\u0000/g, (_, idx) => codeTokens[Number(idx)] || '');
  }

  function renderMarkdown(raw) {
    const lines = String(raw || '').replace(/\\r\\n/g, '\\n').split('\\n');
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      if (line.trimStart().startsWith('\`\`\`')) {
        const lang = line.trim().slice(3).trim();
        const codeLines = [];
        i++;
        while (i < lines.length && !lines[i].trimStart().startsWith('\`\`\`')) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        out.push('<pre><button class="copy-code" type="button">Копировать</button><code data-lang="' + esc(lang) + '">' + esc(codeLines.join('\\n')) + '</code></pre>');
        continue;
      }

      if (line.trim().startsWith('|') && i + 1 < lines.length && /^\\s*\\|?[\\s:-]+\\|[\\s|:-]*$/.test(lines[i + 1])) {
        const parseRow = (r) => r.trim().replace(/^\\|/, '').replace(/\\|$/, '').split('|').map(c => renderInlineMd(esc(c.trim())));
        const headers = parseRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim().startsWith('|')) {
          rows.push(parseRow(lines[i]));
          i++;
        }
        out.push('<table class="md-table"><thead><tr>' + headers.map(h => '<th>' + h + '</th>').join('') + '</tr></thead><tbody>'
          + rows.map(r => '<tr>' + r.map(c => '<td>' + c + '</td>').join('') + '</tr>').join('') + '</tbody></table>');
        continue;
      }

      const hMatch = /^(#{1,4})\\s+(.+)$/.exec(line);
      if (hMatch) {
        const lvl = hMatch[1].length;
        out.push('<h' + lvl + '>' + renderInlineMd(esc(hMatch[2])) + '</h' + lvl + '>');
        i++;
        continue;
      }

      if (/^\\s*([-*_]){3,}\\s*$/.test(line)) {
        out.push('<hr style="border:none;border-top:1px solid var(--border);margin:8px 0;" />');
        i++;
        continue;
      }

      if (/^\\s*>/.test(line)) {
        const qLines = [];
        while (i < lines.length && /^\\s*>/.test(lines[i])) {
          qLines.push(renderInlineMd(esc(lines[i].replace(/^\\s*>\\s?/, ''))));
          i++;
        }
        out.push('<blockquote>' + qLines.join('<br/>') + '</blockquote>');
        continue;
      }

      if (/^\\s*[-*]\\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\\s*[-*]\\s+/.test(lines[i])) {
          items.push('<li>' + renderInlineMd(esc(lines[i].replace(/^\\s*[-*]\\s+/, ''))) + '</li>');
          i++;
        }
        out.push('<ul>' + items.join('') + '</ul>');
        continue;
      }

      if (/^\\s*\\d+\\.\\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\\s*\\d+\\.\\s+/.test(lines[i])) {
          items.push('<li>' + renderInlineMd(esc(lines[i].replace(/^\\s*\\d+\\.\\s+/, ''))) + '</li>');
          i++;
        }
        out.push('<ol>' + items.join('') + '</ol>');
        continue;
      }

      if (!line.trim()) { i++; continue; }

      const pLines = [];
      while (
        i < lines.length
        && lines[i].trim()
        && !lines[i].trimStart().startsWith('\`\`\`')
        && !/^(#{1,4})\\s+/.test(lines[i])
        && !/^\\s*[-*]\\s+/.test(lines[i])
        && !/^\\s*\\d+\\.\\s+/.test(lines[i])
        && !/^\\s*>/.test(lines[i])
        && !/^\\s*([-*_]){3,}\\s*$/.test(lines[i])
        && !(lines[i].trim().startsWith('|') && i + 1 < lines.length && /^\\s*\\|?[\\s:-]+\\|[\\s|:-]*$/.test(lines[i + 1]))
      ) {
        pLines.push(renderInlineMd(esc(lines[i])));
        i++;
      }
      out.push('<p>' + pLines.join('<br/>') + '</p>');
    }

    return out.join('');
  }

  function parseCsvRows(raw, delimiter = ',') {
    const rows = [];
    let row = [];
    let cell = '';
    let inQuotes = false;
    const s = String(raw || '').replace(/\\r\\n/g, '\\n');

    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (inQuotes) {
        if (ch === '"' && s[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          cell += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(cell);
        cell = '';
      } else if (ch === '\\n') {
        row.push(cell);
        if (row.some(c => c !== '')) rows.push(row);
        row = [];
        cell = '';
        if (rows.length >= 200) break;
      } else {
        cell += ch;
      }
    }
    if (cell !== '' || row.length > 0) {
      row.push(cell);
      rows.push(row);
    }
    return rows;
  }

  function getFileUrl(art, download = false) {
    if (MODE === 'static') return art.relPath || '#';
    const q = new URLSearchParams({ orgId: state.selectedOrgId || '' });
    if (download) q.set('download', '1');
    return '/api/file/' + encodeURIComponent(art.id) + '?' + q.toString();
  }

  function renderSidebar() {
    const box = document.getElementById('sidebarList');
    if (!state.archive) { box.textContent = 'Нет данных'; return; }

    const q = state.searchQuery.trim().toLowerCase();
    const { projects, chats, artifacts } = state.archive;

    const visibleChats = chats.filter(c => state.includeExamples || !c.isSeed);
    const html = [];

    for (const p of projects) {
      const pChats = visibleChats.filter(c => c.projectId === p.id && (!q || c.name.toLowerCase().includes(q) || p.name.toLowerCase().includes(q)));
      const pArts = artifacts.filter(a => a.projectId === p.id && (state.includeExamples || !a.isSeed) && (state.includeEphemeral || !a.isEphemeral));
      if (!state.includeExamples && p.isExampleProject && pChats.length === 0 && pArts.length === 0) continue;
      if (q && pChats.length === 0 && !p.name.toLowerCase().includes(q) && !pArts.some(a => a.displayName.toLowerCase().includes(q))) continue;

      const isProjActive = state.selectedProjectId === p.id;
      html.push('<div class="project-group">');
      html.push('<button class="project-btn ' + (isProjActive ? 'active' : '') + '" data-proj-id="' + esc(p.id) + '">'
        + '<span>' + esc(p.name) + '</span>'
        + '<span class="count-pill">' + pChats.length + ' / ' + pArts.length + '</span></button>');

      if (pChats.length > 0) {
        html.push('<div class="chat-list">');
        for (const c of pChats) {
          const active = state.rootChatId === c.id;
          html.push('<button class="chat-item ' + (active ? 'active' : '') + '" data-chat-id="' + esc(c.id) + '" data-proj-id="' + esc(p.id) + '">'
            + '<span>' + esc(c.name) + '</span>'
            + '<span class="chat-sub">' + esc(c.model || 'demo') + ' · ' + esc(formatDate(c.updatedAt || c.createdAt)) + '</span>'
            + '</button>');
        }
        html.push('</div>');
      }
      html.push('</div>');
    }

    box.innerHTML = html.length > 0 ? html.join('') : '<div class="empty-state">Ничего не найдено</div>';
  }

  function renderFilesPane() {
    const box = document.getElementById('filesList');
    if (!state.archive) return;

    const fq = state.fileQuery.trim().toLowerCase();
    const artList = state.archive.artifacts.filter(a => {
      if (!state.includeExamples && a.isSeed) return false;
      if (!state.includeEphemeral && a.isEphemeral) return false;
      if (state.fileTab === 'chat' && state.selectedChatId) {
        if (a.rootFrameId !== state.selectedChatId && a.frameId !== state.selectedChatId) return false;
      } else if (state.selectedProjectId) {
        if (a.projectId !== state.selectedProjectId) return false;
      }
      if (fq && !a.displayName.toLowerCase().includes(fq) && !(a.relFolderPath || '').toLowerCase().includes(fq)) return false;
      return true;
    });

    if (artList.length === 0) {
      box.innerHTML = '<div class="empty-state">Нет файлов по текущему фильтру</div>';
      return;
    }

    box.innerHTML = artList.map(a => {
      const folder = a.relFolderPath ? a.relFolderPath + '/' : '';
      return '<div class="file-card" data-art-id="' + esc(a.id) + '">'
        + '<div style="min-width:0;">'
        + '<div class="file-name">' + esc(a.displayName) + '</div>'
        + '<div class="file-meta">' + esc(folder) + formatBytes(a.sizeBytes) + (a.isEphemeral ? ' · preview' : '') + '</div>'
        + '</div>'
        + '<a class="btn" href="' + esc(getFileUrl(a, true)) + '" download="' + esc(a.displayName) + '" onclick="event.stopPropagation()">↓</a>'
        + '</div>';
    }).join('');
  }

  function renderMessages() {
    const box = document.getElementById('messagesContainer');
    const header = document.getElementById('chatHeader');
    const subBar = document.getElementById('subframeBar');

    if (!state.currentChatData) {
      header.style.display = 'none';
      subBar.style.display = 'none';
      box.innerHTML = '<div class="empty-state">Выберите чат слева или кликните по любому файлу справа для предпросмотра.</div>';
      return;
    }

    const { frame, messages, subframes } = state.currentChatData;
    header.style.display = 'flex';
    document.getElementById('chatTitle').textContent = frame.name;
    document.getElementById('chatMeta').textContent = [
      frame.projectName,
      frame.model || 'n/a',
      formatDate(frame.createdAt),
      messages.length + ' сообщений'
    ].filter(Boolean).join(' · ');

    const barHtml = [];
    if (state.viewingFrameId && state.rootChatId && state.viewingFrameId !== state.rootChatId) {
      barHtml.push('<button class="chip" data-open-frame="' + esc(state.rootChatId) + '">← К основному чату</button>');
    }
    if (subframes && subframes.length > 0) {
      const clickableSubframes = MODE === 'live'
        ? subframes
        : subframes.filter(sf => state.archive && state.archive.transcripts && state.archive.transcripts[sf.id]);
      if (clickableSubframes.length > 0) {
        barHtml.push('<span style="color:var(--muted);">Сабагенты (' + clickableSubframes.length + '):</span>');
        for (const sf of clickableSubframes.slice(0, 12)) {
          const label = sf.delegate_name || sf.agent_name || sf.name || sf.id.slice(0, 8);
          barHtml.push('<button class="chip" data-open-frame="' + esc(sf.id) + '">' + esc(label) + ' (' + sf.message_count + ')</button>');
        }
      }
    }
    if (barHtml.length > 0) {
      subBar.style.display = 'flex';
      subBar.innerHTML = barHtml.join('');
    } else {
      subBar.style.display = 'none';
    }

    const artById = new Map((state.archive ? state.archive.artifacts : []).map(a => [a.id, a]));
    const html = [];

    for (const m of messages) {
      if (m.displayKind === 'system' && !state.includeSystem) continue;
      if (m.displayKind === 'tool' && !state.includeTools) continue;

      const blockHtml = [];
      for (const b of m.blocks) {
        if (b.type === 'text' && b.text) {
          blockHtml.push('<div class="msg-body">' + renderMarkdown(b.text) + '</div>');
        } else if (b.type === 'image') {
          const linkedArt = b.artifactId ? artById.get(b.artifactId) : null;
          const imgSrc = b.dataUrl || (linkedArt ? getFileUrl(linkedArt, false) : '');
          if (imgSrc) {
            blockHtml.push('<div class="inline-img-card"><img src="' + esc(safeHref(imgSrc)) + '" alt="' + esc(b.filename) + '"'
              + (linkedArt ? ' data-art-id="' + esc(linkedArt.id) + '"' : '') + ' />'
              + '<span class="chat-sub">' + esc(b.filename) + '</span></div>');
          } else {
            blockHtml.push('<div class="chat-sub">[Изображение: ' + esc(b.filename) + ']</div>');
          }
        } else if (b.type === 'thinking' && state.includeThinking && b.text) {
          blockHtml.push('<details class="trace"><summary>Thinking</summary><pre>' + esc(b.text) + '</pre></details>');
        } else if (b.type === 'tool_use' && state.includeTools) {
          blockHtml.push('<details class="trace"><summary>Tool: ' + esc(b.name) + (b.summary ? ' — ' + esc(b.summary.slice(0, 80)) : '') + '</summary>'
            + '<pre>' + esc(b.inputText || b.summary || '') + '</pre></details>');
        } else if (b.type === 'tool_result' && state.includeTools && b.summary) {
          blockHtml.push('<details class="trace"><summary>Result (' + esc(b.name) + ')</summary><pre>' + esc(b.summary) + '</pre></details>');
        }
      }

      if (state.includeSystem && m.systemBlocks && m.systemBlocks.length > 0) {
        for (const sb of m.systemBlocks) {
          blockHtml.push('<details class="trace"><summary>System context</summary><pre>' + esc(sb.text) + '</pre></details>');
        }
      }

      if (blockHtml.length === 0) continue;
      const roleTitle = m.role === 'user' ? 'Вы' : 'Claude';
      html.push('<div class="msg ' + esc(m.displayKind) + '">'
        + '<div class="msg-role">' + esc(roleTitle) + '</div>'
        + blockHtml.join('')
        + '</div>');
    }

    box.innerHTML = html.length > 0
      ? '<div class="messages">' + html.join('') + '</div>'
      : '<div class="empty-state">В этом чате нет текстовых сообщений (включите тумблер «Шаги tool» для просмотра логов инструментов).</div>';
    box.scrollTop = 0;
  }

  async function loadArchive() {
    if (MODE === 'static') {
      state.archive = window.__SCIENCE_ARCHIVE__ || null;
      state.status = state.archive ? { orgs: [state.archive.org], configProxy: '' } : null;
    } else {
      const q = new URLSearchParams({
        orgId: state.selectedOrgId || '',
        includeExamples: '1',
        includeEphemeral: '1'
      });
      const [archRes, stRes] = await Promise.all([
        fetch('/api/archive?' + q.toString()),
        fetch('/api/status')
      ]);
      state.archive = await archRes.json();
      state.status = await stRes.json();
      if (!state.selectedOrgId && state.archive.org) state.selectedOrgId = state.archive.org.orgId;
    }

    if (state.archive && state.archive.orgs && state.archive.orgs.length > 1) {
      const sel = document.getElementById('orgSelect');
      sel.style.display = 'inline-block';
      sel.innerHTML = state.archive.orgs.map(o => '<option value="' + esc(o.orgId) + '">' + esc(o.name) + '</option>').join('');
      sel.value = state.selectedOrgId;
    }

    if (!state.selectedProjectId && state.archive && state.archive.projects.length > 0) {
      const preferred = state.archive.projects.find(p => !p.isExampleProject) || state.archive.projects[0];
      state.selectedProjectId = preferred.id;
    }
    renderSidebar();
    renderFilesPane();

    // Auto-open newest user chat on first load
    if (!state.selectedChatId && state.archive) {
      const firstChat = state.archive.chats.find(c => !c.isSeed && c.projectId === state.selectedProjectId)
        || state.archive.chats.find(c => !c.isSeed);
      if (firstChat) await openChat(firstChat.id, firstChat.projectId, true);
    }
  }

  async function openChat(frameId, projectId, isRoot = false) {
    if (projectId) state.selectedProjectId = projectId;
    if (isRoot) {
      state.rootChatId = frameId;
      state.selectedChatId = frameId;
    }
    state.viewingFrameId = frameId;

    if (MODE === 'static') {
      const t = state.archive && state.archive.transcripts ? state.archive.transcripts[frameId] : null;
      state.currentChatData = t || null;
    } else {
      const q = new URLSearchParams({ orgId: state.selectedOrgId || '' });
      const res = await fetch('/api/chat/' + encodeURIComponent(frameId) + '?' + q.toString());
      state.currentChatData = await res.json();
    }

    renderSidebar();
    renderMessages();
    renderFilesPane();
  }

  function renderTextPreviewBody() {
    const body = document.getElementById('previewBody');
    const toggleBtn = document.getElementById('previewToggleRawBtn');
    const ext = state.previewExt;
    const text = state.previewText || '';

    if (state.previewRaw) {
      toggleBtn.textContent = 'Рендер';
      body.innerHTML = '<pre style="white-space:pre-wrap;word-break:break-word;margin:0;font-family:ui-monospace,Consolas,monospace;font-size:12.5px;">'
        + esc(text.slice(0, 400000)) + '</pre>';
      return;
    }

    toggleBtn.textContent = 'Исходник';
    if (ext === 'md') {
      body.innerHTML = '<div class="msg-body">' + renderMarkdown(text) + '</div>';
    } else if (ext === 'csv' || ext === 'tsv') {
      const rows = parseCsvRows(text, ext === 'tsv' ? '\\t' : ',');
      body.innerHTML = '<table class="md-table">' + rows.map((r, ri) =>
        '<tr>' + r.map(c => (ri === 0 ? '<th>' : '<td>') + esc(c) + (ri === 0 ? '</th>' : '</td>')).join('') + '</tr>'
      ).join('') + '</table>';
    } else if (ext === 'json') {
      let pretty = text;
      try { pretty = JSON.stringify(JSON.parse(text), null, 2); } catch {}
      body.innerHTML = '<pre style="white-space:pre-wrap;word-break:break-word;margin:0;font-family:ui-monospace,Consolas,monospace;font-size:12.5px;">'
        + esc(pretty.slice(0, 400000)) + '</pre>';
    } else if (ext === 'html') {
      body.innerHTML = '<iframe class="preview-frame" sandbox srcdoc="' + esc(text) + '"></iframe>';
    } else {
      body.innerHTML = '<pre style="white-space:pre-wrap;word-break:break-word;margin:0;font-family:ui-monospace,Consolas,monospace;font-size:12.5px;">'
        + esc(text.slice(0, 400000)) + '</pre>';
    }
  }

  async function openArtifactPreview(artifactId) {
    const art = state.archive && state.archive.artifacts.find(a => a.id === artifactId);
    if (!art) return;

    const modal = document.getElementById('previewModal');
    const title = document.getElementById('previewTitle');
    const dl = document.getElementById('previewDownloadLink');
    const openTab = document.getElementById('previewOpenTabLink');
    const toggleBtn = document.getElementById('previewToggleRawBtn');
    const copyBtn = document.getElementById('previewCopyBtn');
    const body = document.getElementById('previewBody');

    title.textContent = art.displayName + ' (' + formatBytes(art.sizeBytes) + ')';
    const fileUrl = getFileUrl(art, false);
    dl.href = getFileUrl(art, true);
    dl.download = art.displayName;
    openTab.href = fileUrl;
    toggleBtn.style.display = 'none';
    copyBtn.style.display = 'none';
    state.previewText = '';
    state.previewExt = '';
    state.previewRaw = false;
    modal.classList.add('open');

    const ext = (art.displayName.split('.').pop() || '').toLowerCase();
    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext)) {
      body.innerHTML = '<img class="preview-img" src="' + esc(safeHref(fileUrl)) + '" alt="' + esc(art.displayName) + '" />';
      return;
    }

    if (ext === 'pdf') {
      body.innerHTML = '<iframe class="preview-frame" src="' + esc(safeHref(fileUrl)) + '"></iframe>';
      return;
    }

    const textExts = ['md', 'txt', 'csv', 'tsv', 'json', 'jsonl', 'py', 'js', 'ts', 'yml', 'yaml', 'toml', 'log', 'html', 'xml', 'r'];
    if (textExts.includes(ext)) {
      const staticPreviews = (typeof window !== 'undefined' && window.__SCIENCE_PREVIEWS__) || {};
      let text = MODE === 'static' ? staticPreviews[art.id] : null;

      if (text == null && MODE === 'live') {
        body.textContent = 'Загрузка файла...';
        try {
          const res = await fetch(fileUrl);
          text = await res.text();
        } catch (e) {
          body.textContent = 'Не удалось загрузить файл: ' + e.message;
          return;
        }
      }

      if (typeof text === 'string') {
        state.previewText = text;
        state.previewExt = ext;
        state.previewRaw = false;
        copyBtn.style.display = 'inline-flex';
        if (['md', 'csv', 'tsv', 'json', 'html'].includes(ext)) {
          toggleBtn.style.display = 'inline-flex';
        }
        renderTextPreviewBody();
        return;
      }
    }

    body.innerHTML = '<p>Предпросмотр для формата <code>.' + esc(ext) + '</code> недоступен (либо файл крупный в оффлайн-режиме). Откройте его в системе или через локальный <code>claude-science-reader</code>:</p>'
      + '<p><a class="btn btn-primary" href="' + esc(safeHref(getFileUrl(art, true))) + '" download="' + esc(art.displayName) + '">Открыть / Скачать файл</a></p>';
  }

  function renderSettingsInfo() {
    const grid = document.getElementById('settingsInfo');
    const s = state.status || {};
    const rows = [
      ['Организация', state.archive && state.archive.org ? state.archive.org.name : '-'],
      ['Папка данных', s.scienceDir || '~/.claude-science'],
      ['Прокси (config.toml)', s.proxy || 'не настроен'],
      ['Проекты / Файлы', state.archive ? state.archive.projects.filter(p => !p.isExampleProject).length + ' проектов / ' + state.archive.artifacts.filter(a => !a.isSeed).length + ' файлов' : '-']
    ];
    grid.innerHTML = rows.map(([k, v]) => '<div class="kv-k">' + esc(k) + '</div><div><code>' + esc(v) + '</code></div>').join('');
  }

  // Event listeners
  document.getElementById('themeBtn').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('cpp-sci-theme', next);
  });

  document.getElementById('searchInput').addEventListener('input', (e) => {
    state.searchQuery = e.target.value || '';
    renderSidebar();
  });

  document.getElementById('fileFilterInput').addEventListener('input', (e) => {
    state.fileQuery = e.target.value || '';
    renderFilesPane();
  });

  document.getElementById('chkExamples').addEventListener('change', (e) => {
    state.includeExamples = e.target.checked;
    renderSidebar();
    renderFilesPane();
  });

  document.getElementById('chkEphemeral').addEventListener('change', (e) => {
    state.includeEphemeral = e.target.checked;
    renderFilesPane();
  });

  document.getElementById('chkTools').addEventListener('change', (e) => { state.includeTools = e.target.checked; renderMessages(); });
  document.getElementById('chkThinking').addEventListener('change', (e) => { state.includeThinking = e.target.checked; renderMessages(); });
  document.getElementById('chkSystem').addEventListener('change', (e) => { state.includeSystem = e.target.checked; renderMessages(); });

  document.getElementById('tabProjFiles').addEventListener('click', () => {
    state.fileTab = 'project';
    document.getElementById('tabProjFiles').classList.add('active');
    document.getElementById('tabChatFiles').classList.remove('active');
    renderFilesPane();
  });

  document.getElementById('tabChatFiles').addEventListener('click', () => {
    state.fileTab = 'chat';
    document.getElementById('tabChatFiles').classList.add('active');
    document.getElementById('tabProjFiles').classList.remove('active');
    renderFilesPane();
  });

  document.getElementById('sidebarList').addEventListener('click', (e) => {
    const chatBtn = e.target.closest('[data-chat-id]');
    if (chatBtn) {
      document.getElementById('sidebarPane').classList.remove('mobile-open');
      openChat(chatBtn.dataset.chatId, chatBtn.dataset.projId, true);
      return;
    }
    const projBtn = e.target.closest('[data-proj-id]');
    if (projBtn) {
      state.selectedProjectId = projBtn.dataset.projId;
      state.fileTab = 'project';
      document.getElementById('tabProjFiles').classList.add('active');
      document.getElementById('tabChatFiles').classList.remove('active');
      renderSidebar();
      renderFilesPane();
    }
  });

  document.getElementById('filesList').addEventListener('click', (e) => {
    const card = e.target.closest('[data-art-id]');
    if (card) openArtifactPreview(card.dataset.artId);
  });

  function handleCopyCodeClick(e) {
    const copyBtn = e.target.closest('.copy-code');
    if (!copyBtn) return false;
    const codeEl = copyBtn.parentElement.querySelector('code');
    if (codeEl && navigator.clipboard) {
      navigator.clipboard.writeText(codeEl.textContent || '');
      copyBtn.textContent = 'Скопировано';
      setTimeout(() => { copyBtn.textContent = 'Копировать'; }, 1200);
    }
    return true;
  }

  document.getElementById('messagesContainer').addEventListener('click', (e) => {
    if (handleCopyCodeClick(e)) return;
    const imgEl = e.target.closest('img[data-art-id]');
    if (imgEl) openArtifactPreview(imgEl.dataset.artId);
  });

  document.getElementById('previewBody').addEventListener('click', (e) => {
    handleCopyCodeClick(e);
  });

  document.getElementById('previewToggleRawBtn').addEventListener('click', () => {
    state.previewRaw = !state.previewRaw;
    renderTextPreviewBody();
  });

  document.getElementById('previewCopyBtn').addEventListener('click', (e) => {
    if (state.previewText && navigator.clipboard) {
      navigator.clipboard.writeText(state.previewText);
      const btn = e.currentTarget;
      btn.textContent = 'Скопировано';
      setTimeout(() => { btn.textContent = 'Копировать текст'; }, 1200);
    }
  });

  document.getElementById('subframeBar').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-open-frame]');
    if (btn) openChat(btn.dataset.openFrame, state.selectedProjectId, false);
  });

  document.getElementById('downloadMdBtn').addEventListener('click', () => {
    if (!state.currentChatData) return;
    if (MODE === 'live') {
      const q = new URLSearchParams({
        orgId: state.selectedOrgId || '',
        includeTools: state.includeTools ? '1' : '0',
        includeThinking: state.includeThinking ? '1' : '0'
      });
      window.location.href = '/api/chat/' + encodeURIComponent(state.viewingFrameId) + '/markdown?' + q.toString();
      return;
    }
    const lines = ['# ' + state.currentChatData.frame.name, ''];
    for (const m of state.currentChatData.messages) {
      const txt = m.blocks.filter(b => b.type === 'text').map(b => b.text).join('\\n\\n');
      if (txt) lines.push('## ' + (m.role === 'user' ? 'User' : 'Claude'), '', txt, '');
    }
    const blob = new Blob([lines.join('\\n')], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (state.currentChatData.frame.name || 'chat') + '.md';
    a.click();
  });

  document.getElementById('closePreviewBtn').addEventListener('click', () => document.getElementById('previewModal').classList.remove('open'));
  document.getElementById('previewModal').addEventListener('click', (e) => {
    if (e.target.id === 'previewModal') e.currentTarget.classList.remove('open');
  });
  document.getElementById('settingsBtn').addEventListener('click', () => {
    renderSettingsInfo();
    document.getElementById('settingsModal').classList.add('open');
  });
  document.getElementById('closeSettingsBtn').addEventListener('click', () => document.getElementById('settingsModal').classList.remove('open'));
  document.getElementById('settingsModal').addEventListener('click', (e) => {
    if (e.target.id === 'settingsModal') e.currentTarget.classList.remove('open');
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      document.getElementById('previewModal').classList.remove('open');
      document.getElementById('settingsModal').classList.remove('open');
    }
  });

  document.getElementById('mobChatsBtn').addEventListener('click', () => {
    document.getElementById('filesPane').classList.remove('mobile-open');
    document.getElementById('sidebarPane').classList.toggle('mobile-open');
  });
  document.getElementById('mobFilesBtn').addEventListener('click', () => {
    document.getElementById('sidebarPane').classList.remove('mobile-open');
    document.getElementById('filesPane').classList.toggle('mobile-open');
  });

  document.getElementById('orgSelect').addEventListener('change', (e) => {
    state.selectedOrgId = e.target.value;
    state.selectedProjectId = null;
    state.selectedChatId = null;
    state.currentChatData = null;
    loadArchive();
  });

  const exportBtn = document.getElementById('exportArchiveBtn');
  if (exportBtn) {
    exportBtn.addEventListener('click', async () => {
      const st = document.getElementById('settingsActionStatus');
      st.textContent = 'Экспорт файлов и переписок...';
      try {
        const res = await fetch('/api/export', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ orgId: state.selectedOrgId, includeExamples: state.includeExamples })
        });
        const data = await res.json();
        st.textContent = data.ok
          ? 'Готово: ' + data.filesCount + ' файлов и ' + data.chatsCount + ' чатов сохранено в ' + data.outDir
          : 'Ошибка: ' + data.error;
      } catch (e) {
        st.textContent = 'Ошибка экспорта: ' + e.message;
      }
    });
  }

  const launchBtn = document.getElementById('launchScienceBtn');
  if (launchBtn) {
    launchBtn.addEventListener('click', async () => {
      const st = document.getElementById('settingsActionStatus');
      st.textContent = 'Запуск Claude Science...';
      try {
        const res = await fetch('/api/launch-science', { method: 'POST' });
        const data = await res.json();
        st.textContent = data.ok ? 'Claude Science запущен (с Geo-Guard и прокси).' : ('Ошибка: ' + data.error);
      } catch (e) {
        st.textContent = 'Ошибка запуска: ' + e.message;
      }
    });
  }

  loadArchive().catch(err => {
    document.getElementById('sidebarList').textContent = 'Ошибка загрузки: ' + err.message;
  });
})();
</script>
</body>
</html>
`;
}

module.exports = { renderReaderHtml };

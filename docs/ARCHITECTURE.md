# Техническая архитектура (v3.1 In-Place + Preload + Full Telemetry Suppression)

## 1. Общие модули (`shared/`)
- `env-presets.js` — единый источник правды для proxy (`HTTP_PROXY`/`HTTPS_PROXY`/`http_proxy`/`https_proxy`/`NO_PROXY`/`no_proxy`), анти-телеметрии Claude Code/Science (`DISABLE_GROWTHBOOK`, `DISABLE_UPDATES`, `DISABLE_UPGRADE_COMMAND`, `DO_NOT_TRACK`, `OPERON_DISABLE_*`) и списков блокировки (все 7 региональных хостов Datadog RUM, Sentry, Statsig, GrowthBook, Segment, `/api/v2/rum`, `/api/event_logging/*`, `/v1/rgstr`).
- `geo-guard.js` — HTTPS через HTTP `CONNECT` с нативным `https.request({ createConnection })`, корректно декодирующим `Transfer-Encoding: chunked` и проверяющим провайдеров `ipapi.co` / `ipinfo.io`.
- `platform.js` — поиск in-place установок, управление нативными политиками, размещение CLI-шимов в `~/.claude-privacy/bin` первым элементом `User PATH` (с рассылкой `WM_SETTINGCHANGE` на Windows и idempotent-блоком в `.zshrc`/`.bashrc`/`.profile` на Unix), чтобы нативный `~/.local/bin/claude.exe` не перехватывал запуск раньше обёртки.
- `firewall.js` — опциональные per-binary Windows Firewall правила (`netsh`) на исходящий UDP для `Claude Desktop` (включая `chrome-native-host.exe` и `claude-ssh-*.exe`), `Claude Science` (daemon + Electron 42) и всех найденных `claude.exe`.
- `macos-sign.js` — macOS-подсистема для `Claude.app`: пересчёт SHA-256 заголовка `app.asar` для `Info.plist` (`ElectronAsarIntegrity`), снятие `com.apple.quarantine`/detritus (`xattr -cr`), переподпись строго **изнутри наружу** (`.dylib`/`.so`/`.node` → вложенные Mach-O → `.framework` → хелперы `.app`/`.xpc`/`.appex` → внешний бандл) с сохранением публичных entitlements, удалением provisioning-only ключей (вызывающих AMFI `SIGKILL`) и добавлением `com.apple.security.cs.disable-library-validation`.

## 2. Claude Desktop (`claude-desktop/`)
- **In-Place Squirrel + ASAR**: чистится `compile-cache/`, ставится хук на динамический `pkg.main` (`launcher.js` / `index.pre.js`), глушатся вызовы `os.networkInterfaces()` и `device-id`, отключаются Fuses, маскируется `preferences.remoteToolsDeviceName` и сбрасывается `preferences.errorReportsToIntakeLatched` в `claude_desktop_config.json`.
- **Preload до DOM (`preload-spoof.js`)**: регистрируется через `sess.registerPreloadScript({ type: 'frame', id: 'claude-privacy-shield-spoof', filePath })` и через `contextBridge.executeInMainWorld` переопределяет `navigator.language(s)`, `Intl.DateTimeFormat`, `Date.prototype.getTimezoneOffset` и `toLocale*` ещё до выполнения скриптов страницы (`dom-ready` оставлен запасным фолбэком).
- **Proxy Guard**: обёртка над `sess.setProxy()` в `hardenSession()` не даёт партициям (включая `cowork-vm-pac-fetch`) откатить прокси в `direct`, но сохраняет намеренный blackhole `255.255.255.255:9` для изолированных офлайн-песочниц.
- **Self-Patch AutoUpdater**: `update-downloaded` запускает однократный фоновый перепатч соседней папки `app-*`, а `before-quit-for-update` держит синхронный барьер по `.patching`-локу до вызова `quitAndInstall()`.

## 3. Claude Science (`claude-science/`)
- В `~/.claude-science/config.toml` **верхним ключом до секций** ставится `disable_telemetry = true`, а в `[network]` задаются `proxy` и `no_proxy`.
- Лаунчеры GUI и CLI передают `DO_NOT_TRACK=1`, `OPERON_DISABLE_TELEMETRY=1`, `OPERON_DISABLE_NONESSENTIAL_TRAFFIC=1` и все флаги встроенного Claude Code; встроенное окно Electron `42.10.0` (где CLI `--proxy-server` и модификация `shell/*.js` запрещены политикой и SHA-256 манифестом) проверяется через WinINet-статус в `doctor`.
- `science-archive.js` + `science-reader-ui.js` + `science-reader-server.js` реализуют автономный Read-Only просмотрщик (`reader science` / `claude-science-reader`) и статический оффлайн-экспорт (`export science`) поверх snapshot-копии `operon-cli.db` (+ `-wal`/`-shm`) через встроенный `node:sqlite`, декодируя имена файлов, отделяя seed-примеры от пользовательских чатов и сохраняя вход в полный режим из модалки настроек.

## 4. Claude Code CLI (`claude-code/`)
- Настройки применяются нативно через `~/.claude/settings.json` (`env`) и `~/.claude.json` (`autoUpdates: false`); устаревшие DWORD-ключи из `HKCU\SOFTWARE\Policies\ClaudeCode` (не читаемые бинарником `2.1.308`) очищаются, чтобы не конфликтовать со схемой `Settings`.
- `claude-safe.js` не засоряет `stdout` баннерами и сохраняет чистоту JSON/CLI-вывода.

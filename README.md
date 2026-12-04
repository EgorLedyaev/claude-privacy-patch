# Claude Privacy & Anti-Detect Patch v3.1 (Windows / macOS / Linux)

Кроссплатформенная утилита для **in-place защиты** **Claude Desktop**, **Claude Science** и **Claude Code CLI** под сплит-роутинг (`v2raytun` / `sing-box` / `nekoray` без системного VPN): запуск из Поиска ОС, Пуска, терминала или по диплинку идёт через Geo-Guard и изолированный прокси:

- **In-Place патчинг Claude Desktop**:
  - Патчит непосредственно установленный Squirrel-каталог `%LOCALAPPDATA%\AnthropicClaude\app-*` (или `Claude.app` на macOS / директорию Linux), унифицирует **Пуск**, **Рабочий стол**, **App Paths**, **`claude://`** и **ChromeNativeHost**.
  - На macOS пересчитывает `ElectronAsarIntegrity` в `Info.plist`, снимает карантин (`xattr -cr`) и выполняет ad-hoc переподпись **изнутри наружу** с сохранением entitlements (`allow-jit`, `virtualization`, `disable-library-validation`) и удалением provisioning-only ключей. Из-за замены подписи Apple Developer ID на локальную macOS может однократно запросить доступ к Keychain (`Claude Safe Storage`) / повторный вход, а обновления лучше накатывать через `node cli.js update desktop` (или перепатчить после ручного обновления DMG).
  - **Синхронный Pre-Flight Geo-Guard (`loader.js` → `geo-check.js`)**: проверяет прокси (`127.0.0.1:10809`) и egress IP/страну (`RU`/`BY` блокируются) до открытия окна и первого сетевого пакета.
  - **Self-Patching AutoUpdater**: сохраняет работу кнопки Update для Squirrel и перехватывает `update-downloaded` + `before-quit-for-update` с lock-синхронизацией до перезапуска.
  - **Защита сессий и document-start спуфинг (`preload-spoof.js`)**: блокирует все 7 доменов Datadog RUM, Sentry, Statsig, GrowthBook, Segment и пути `/api/v2/rum`, `/api/event_logging/*`, `/v1/rgstr`; перехватывает `session.setProxy()` (чтобы внутренние партиции вроде `cowork-vm-pac-fetch` не откатывались в `direct`, сохраняя офлайн-blackhole `255.255.255.255:9`); нормализует `Accept-Language`; спуфит `Intl.DateTimeFormat`, `getTimezoneOffset`, `navigator.language(s)` до загрузки DOM; чистит `preferences.remoteToolsDeviceName` и `preferences.errorReportsToIntakeLatched` в `claude_desktop_config.json`.
- **Claude Science (`~/.claude-science/config.toml` + шимы + Read-Only Archive)**:
  - Записывает **top-level** `disable_telemetry = true` (до секций `[network]`/`[update]`/`[conda]`), отключает `operon.sentry.gate` через `DO_NOT_TRACK=1`, `OPERON_DISABLE_TELEMETRY=1`, `OPERON_DISABLE_NONESSENTIAL_TRAFFIC=1`, перехватывает ярлыки и команду `claude-science` из `~/.claude-privacy/bin/`.
  - Встроенный **Read-Only просмотрщик (`node cli.js reader science` / команда `claude-science-reader`) и оффлайн-экспорт (`node cli.js export science`)**: безопасно читает снимок локальной базы `operon-cli.db` + `artifacts` (без обхода подписки), открывает проекты, чаты (включая пользовательские чаты внутри `Example project`, с фильтрами `Thinking`/`Tool`/`[System]`), предпросмотр файлов (PNG/SVG/PDF/Markdown/CSV/JSON) и даёт кнопку входа в штатный `Claude Science` в настройках.
- **Claude Code CLI (`~/.claude/settings.json` + `~/.claude.json` + шимы)**:
  - Задаёт полный набор официальных флагов (`DISABLE_TELEMETRY`, `DISABLE_ERROR_REPORTING`, `DISABLE_GROWTHBOOK`, `DISABLE_AUTOUPDATER`, `DISABLE_UPDATES`, `DISABLE_UPGRADE_COMMAND`, `DISABLE_BUG_COMMAND`, `DISABLE_FEEDBACK_COMMAND`, `CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, `DO_NOT_TRACK`), прописывает прокси и `TZ`, ставит `autoUpdates: false`, выносит `claude` / `claude-safe` в `~/.claude-privacy/bin/` первым в `PATH` (не конфликтует с нативным `~/.local/bin/claude.exe` по `PATHEXT`) и сохраняет `stdout` чистым для JSON/CLI-пайплайнов.

---

## Быстрый старт

```cmd
npm install
node cli.js patch all
node cli.js doctor
```

---

## Команды CLI

```text
node cli.js patch  <desktop|science|code|all> [--sync] [--no-kill] [--lock-updates] [--reset-ids] [--proxy URL] [--tz TZ] [--lang LANG]
node cli.js update <desktop|science|code|all> [--proxy URL] [--tz TZ] [--lang LANG]
node cli.js reader science [--port PORT] [--org-id ID] [--no-open]
node cli.js export science [--out DIR] [--org-id ID] [--include-examples] [--include-ephemeral]
node cli.js doctor                             Полный аудит (Fuses, ASAR, Preloads, Policies, Shortcuts, PATH, Egress IP)
node cli.js firewall <enable|disable|status> [--elevate]
npm test                                       Запуск unit-тестов (geo-guard, env-presets, preload-spoof, macos-sign, science-reader, hooks)
```

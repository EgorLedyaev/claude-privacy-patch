# Техническая архитектура (v3.0 In-Place + Built-In Geo-Guard)

## 1. Почему в v3.0 защита работает даже без ярлыка
1. **Claude Desktop (`claude-desktop/`)**:
   - **In-Place Squirrel (`%LOCALAPPDATA%\AnthropicClaude\app-*`)**: модифицируется напрямую активная версия, на которую ведут заглушка `AnthropicClaude\claude.exe`, меню Пуск, `App Paths`, Chrome Native Host и `claude://`.
   - **Synchronous In-Process Geo-Guard (`loader.js` → `geo-check.js`)**: на первой строке `pkg.main` (`launcher.js` или `index.pre.js`) до `app.whenReady()` запускается синхронная проверка через `cfg.nodePath` (`node`, т.к. Electron fuse `RunAsNode` в `claude.exe` отключён). При недоступности прокси или egress-стране `RU`/`BY` процесс завершается с системным окном ошибки (код 2) до установления сетевых соединений (за исключением внутренних хуков `--squirrel-*`).
   - **Chromium DNS & WebRTC Hardening**: `app.configureHostResolver({ enableBuiltInResolver: false, secureDnsMode: 'off' })`, `--proxy-server`, `--force-webrtc-ip-handling-policy=disable_non_proxied_udp`, `--disable-webrtc-hw-decoding` (флаг `--host-resolver-rules` не используется, т.к. блокируется встроенным списком `M2` в Claude Desktop `6.x`).
   - **Telemetry Path Blocking**: помимо блокировки доменов `sentry.io`, `datadoghq.com`, `statsig.com`, `growthbook.io`, блокируются first-party пути `/api/v2/rum` и `/api/event_logging/*`.
   - **Clear V8 `compile-cache`**: новые релизы (например, `6.28899.6`) поставляются с `.jsc` байткодом внутри `app.asar`. Патчер удаляет `compile-cache/`, чтобы V8 гарантированно исполнял пропатченный JS.
   - **In-App AutoUpdater Hook**: `loader.js` подписывается на `autoUpdater.on('update-downloaded')` / `before-quit-for-update` и запускает `patchDesktop({ targetDir: newAppDir, noKill: true })` на свежераспакованную соседнюю папку `app-*` ещё до перезапуска.
2. **Claude Science (`claude-science/`)**:
   - Демон `claude-science.exe` контролирует целостность `runtime/<ver>/shell/` по встроенному SHA-256, поэтому обёртка сделана на уровне конфига (`~/.claude-science/config.toml`), политик, ярлыков (Рабочий стол + Пуск) и перехвата `claude-science` в `~/.local/bin/` (поставленном **впереди** папки установки в `PATH`).
3. **Claude Code CLI (`claude-code/`)**:
   - Обёртки `claude` / `claude.cmd` и `claude-safe` в `~/.local/bin/` (в начале пользовательского `PATH`) проверяют Geo-Guard при каждом запуске и передают управление самой новой найденной версии `claude` с прокси и флагами отключения телеметрии из `~/.claude/settings.json`.

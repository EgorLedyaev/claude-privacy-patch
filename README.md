# Claude Privacy & Anti-Detect Patch v3.0 (Windows / macOS / Linux)

Кроссплатформенная утилита для **in-place защиты** (не только через ярлыки, но и при запуске из Поиска, Пуска, терминала или по диплинку) **Claude Desktop**, **Claude Science** и **Claude Code CLI** под сплит-роутинг (`v2raytun` / `sing-box` / `nekoray` без системного VPN):

- **In-Place патчинг основного клиента (Claude Desktop)**:
  - Патчит непосредственно установленный Squirrel-каталог `%LOCALAPPDATA%\AnthropicClaude\app-*` (или `Claude.app` на macOS / директорию Linux), а также унифицирует **Пуск**, **Рабочий стол**, **App Paths**, **`claude://`** и **ChromeNativeHost** — никаких непатченных дублей в Поиске ОС.
  - **Встроенный Geo-Guard внутри `claude.exe` (`loader.js` + `geo-check.js`)**: синхронно проверяет прокси (`127.0.0.1:10809`) и реальный egress IP/страну **до** открытия окна и первого сетевого пакета, даже при прямом запуске бинарника.
  - **Работающая кнопка Update + автоперенакат патчей**: отключает блокировку `disableAutoUpdates` для Squirrel-установки и перехватывает `autoUpdater.on('update-downloaded')` — свежескачанная папка `app-*` патчится в фоне ещё **до** нажатия «Restart to Update».
  - **Очистка `compile-cache` (.jsc)** внутри `app.asar` и динамический хук точки входа (`launcher.js` / `index.pre.js`).
- **Перехват всех точек запуска Claude Science**:
  - Нативный `~/.claude-science/config.toml` + `auto_update = false` + Geo-Guarded ярлыки **Рабочего стола и меню Пуск** + обёртка `claude-science` в `~/.local/bin/` с приоритетом в `PATH`.
- **Перехват `claude` в терминале для Claude Code CLI**:
  - Устанавливает `claude` / `claude.cmd` и `claude-safe` в `~/.local/bin/` **в начало пользовательского `PATH`** — при вызове обычной команды `claude` запускается Geo-Guard, прокси, `TZ`, отключение телеметрии и самая свежая версия бинарника.
- **Полная сетевая изоляция**: `app.configureHostResolver({ enableBuiltInResolver: false, secureDnsMode: 'off' })` + `--proxy-server`, `disable_non_proxied_udp` (WebRTC), JS-спуфинг `Intl.DateTimeFormat` / `getTimezoneOffset` / `navigator.languages`, перехват всех Electron-сессий (`session-created` + `defaultSession`), блокировка Sentry/Datadog/Statsig/GrowthBook (`/api/v2/rum`, `/api/event_logging`) и вырезание `anthropic-device-id` / `ant-did`.

---

## Быстрый старт

```cmd
npm install
node cli.js patch all
node cli.js doctor
```
*(Для Windows перед этим рекомендуется установить стандартный `.exe`-инсталлятор `Anthropic.Claude` через `winget install Anthropic.Claude` и удалить Microsoft Store MSIX-пакет при наличии, чтобы в Поиске Windows не оставался заблокированный Store-дубликат.)*

---

## Команды CLI

```text
node cli.js patch  <desktop|science|code|all> [--sync] [--no-kill] [--lock-updates] [--proxy URL] [--tz TZ] [--lang LANG]
node cli.js update <desktop|science|code|all> [--proxy URL] [--tz TZ] [--lang LANG]
node cli.js doctor                             Полный аудит (Fuses, ASAR, compile-cache, PATH, ярлыки, Egress IP)
node cli.js firewall <enable|disable|status> [--elevate]
```

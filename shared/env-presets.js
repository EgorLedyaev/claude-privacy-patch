/**
 * Single source of truth for privacy, telemetry suppression, proxy, and locale defaults.
 * Copied beside deployed shims/loaders so runtime wrappers remain self-contained.
 */
const DEFAULT_PROXY = 'http://127.0.0.1:10809';
const DEFAULT_TIMEZONE = 'Europe/Berlin';
const DEFAULT_LANG = 'en-US';
const DEFAULT_NO_PROXY = 'localhost,127.0.0.1,::1';

const BLOCKED_TELEMETRY_HOSTS = [
  'sentry.io',
  'ingest.sentry.io',
  'ingest.us.sentry.io',
  'o1158394.ingest.us.sentry.io',
  'browser-intake-datadoghq.com',
  'browser-intake-us3-datadoghq.com',
  'browser-intake-us5-datadoghq.com',
  'browser-intake-ap1-datadoghq.com',
  'browser-intake-ap2-datadoghq.com',
  'browser-intake-datadoghq.eu',
  'browser-intake-ddog-gov.com',
  'datadoghq.com',
  'datadoghq.eu',
  'ddog-gov.com',
  'statsig.com',
  'statsigapi.net',
  'growthbook.io',
  'segment.io',
  'segment.com'
];

const BLOCKED_TELEMETRY_PATHS = [
  '/api/v2/rum',
  '/api/event_logging',
  '/api/landfill',
  '/v1/rgstr'
];

const STRIPPED_TRACKING_HEADERS = [
  'anthropic-device-id',
  'ant-did',
  'anthropic-anonymous-id',
  'x-datadog-trace-id',
  'x-datadog-parent-id',
  'x-datadog-origin',
  'x-datadog-sampling-priority',
  'sentry-trace',
  'baggage'
];

function buildProxyEnv(proxyUrl = DEFAULT_PROXY) {
  return {
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    http_proxy: proxyUrl,
    https_proxy: proxyUrl,
    NO_PROXY: DEFAULT_NO_PROXY,
    no_proxy: DEFAULT_NO_PROXY
  };
}

function getClaudeCodePrivacyEnv({ proxy = DEFAULT_PROXY, tz = DEFAULT_TIMEZONE } = {}) {
  return {
    ...buildProxyEnv(proxy),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
    DISABLE_GROWTHBOOK: '1',
    DISABLE_AUTOUPDATER: '1',
    DISABLE_UPDATES: '1',
    DISABLE_UPGRADE_COMMAND: '1',
    DISABLE_BUG_COMMAND: '1',
    DISABLE_FEEDBACK_COMMAND: '1',
    CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1',
    DO_NOT_TRACK: '1',
    TZ: tz
  };
}

function getSciencePrivacyEnv({ proxy = DEFAULT_PROXY, tz = DEFAULT_TIMEZONE } = {}) {
  return {
    ...getClaudeCodePrivacyEnv({ proxy, tz }),
    OPERON_DISABLE_TELEMETRY: '1',
    OPERON_DISABLE_NONESSENTIAL_TRAFFIC: '1'
  };
}

function isBlockedTelemetryUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    const host = url.hostname.toLowerCase();
    if (BLOCKED_TELEMETRY_HOSTS.some(h => host === h || host.endsWith('.' + h))) {
      return true;
    }
    return BLOCKED_TELEMETRY_PATHS.some(p => url.pathname === p || url.pathname.startsWith(p + '/'));
  } catch {
    return false;
  }
}

module.exports = {
  DEFAULT_PROXY,
  DEFAULT_TIMEZONE,
  DEFAULT_LANG,
  DEFAULT_NO_PROXY,
  BLOCKED_TELEMETRY_HOSTS,
  BLOCKED_TELEMETRY_PATHS,
  STRIPPED_TRACKING_HEADERS,
  buildProxyEnv,
  getClaudeCodePrivacyEnv,
  getSciencePrivacyEnv,
  isBlockedTelemetryUrl
};

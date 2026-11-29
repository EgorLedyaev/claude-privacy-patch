/**
 * Shared Proxy & Geo-Egress Guard
 * Verifies that the local HTTP proxy is reachable AND that external egress IP
 * resolves outside restricted regions (RU / BY) before allowing apps to start.
 */
const net = require('net');
const tls = require('tls');
const http = require('http');

const BLOCKED_COUNTRIES = new Set(['RU', 'BY']);

function checkPort(host, port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port, timeout: timeoutMs });
    sock.on('connect', () => { sock.destroy(); resolve(true); });
    sock.on('error', () => resolve(false));
    sock.on('timeout', () => { sock.destroy(); resolve(false); });
  });
}

/**
 * Performs an HTTPS GET strictly through an HTTP CONNECT proxy tunnel:
 * wraps the tunneled socket in tls.connect(), then runs node:http over that
 * already-encrypted TLSSocket so chunked responses are decoded natively with
 * zero risk of direct fallback sockets.
 */
function httpsGetViaProxy(proxyHost, proxyPort, targetHost, targetPath, timeoutMs = 4500, tlsOptions = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let tlsSock = null;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      try { if (tlsSock) tlsSock.destroy(); } catch {}
      reject(err);
    };

    const connectReq = http.request({
      host: proxyHost,
      port: proxyPort,
      method: 'CONNECT',
      path: `${targetHost}:443`,
      timeout: timeoutMs
    });

    connectReq.on('timeout', () => {
      connectReq.destroy(new Error('Proxy CONNECT timeout'));
    });
    connectReq.on('error', fail);

    connectReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        return fail(new Error(`Proxy CONNECT returned HTTP ${res.statusCode}`));
      }

      tlsSock = tls.connect({
        socket,
        servername: targetHost,
        timeout: timeoutMs,
        ...tlsOptions
      }, () => {
        const innerReq = http.request({
          hostname: targetHost,
          path: targetPath,
          method: 'GET',
          createConnection: () => tlsSock,
          headers: {
            Host: targetHost,
            'User-Agent': 'curl/8.0',
            Accept: 'application/json',
            Connection: 'close'
          },
          timeout: timeoutMs
        }, (resp) => {
          const chunks = [];
          resp.on('data', c => chunks.push(c));
          resp.on('error', fail);
          resp.on('end', () => {
            try { tlsSock.destroy(); } catch {}
            if (settled) return;
            if (resp.statusCode < 200 || resp.statusCode >= 300) {
              return fail(new Error(`Geo API HTTP ${resp.statusCode}`));
            }
            try {
              const body = Buffer.concat(chunks).toString('utf8').trim();
              const parsed = JSON.parse(body);
              settled = true;
              resolve(parsed);
            } catch (e) {
              fail(new Error(`Invalid JSON from geo API: ${e.message}`));
            }
          });
        });

        innerReq.on('timeout', () => innerReq.destroy(new Error('HTTPS request timeout')));
        innerReq.on('error', fail);
        innerReq.end();
      });

      tlsSock.on('timeout', () => {
        tlsSock.destroy(new Error('TLS timeout'));
      });
      tlsSock.on('error', fail);
    });

    connectReq.end();
  });
}

async function verifyEgress(proxyUrl = 'http://127.0.0.1:10809', options = {}) {
  let proxyHost = '127.0.0.1';
  let proxyPort = 10809;
  try {
    const u = new URL(proxyUrl);
    if (!u.hostname) throw new Error('Missing proxy hostname');
    proxyHost = u.hostname;
    proxyPort = Number(u.port) || 10809;
  } catch (e) {
    return {
      ok: false,
      reason: 'invalid_proxy_url',
      message: `Invalid proxy URL "${proxyUrl}": ${e.message}`
    };
  }

  const portOpen = await checkPort(proxyHost, proxyPort);
  if (!portOpen) {
    return {
      ok: false,
      reason: 'proxy_unreachable',
      message: `Local proxy ${proxyHost}:${proxyPort} is not listening. Start v2raytun first.`
    };
  }

  const providers = [
    { host: 'ipapi.co', path: '/json/', parse: d => ({ ip: d.ip, country: d.country_code, org: d.org }) },
    { host: 'ipinfo.io', path: '/json', parse: d => ({ ip: d.ip, country: d.country, org: d.org }) }
  ];

  let lastErr = null;
  for (const p of providers) {
    try {
      const data = await httpsGetViaProxy(proxyHost, proxyPort, p.host, p.path, options.timeoutMs || 4500, options.tlsOptions || {});
      const info = p.parse(data);
      if (info.ip && info.country) {
        const code = String(info.country).toUpperCase();
        if (BLOCKED_COUNTRIES.has(code)) {
          return {
            ok: false,
            reason: 'blocked_country',
            ip: info.ip,
            country: code,
            message: `Blocked egress country ${code} (${info.ip}). Switch VPN node before launching.`
          };
        }
        return {
          ok: true,
          ip: info.ip,
          country: code,
          org: info.org || ''
        };
      }
    } catch (e) {
      lastErr = e;
    }
  }

  return {
    ok: false,
    reason: 'geo_check_failed',
    message: `Proxy is open, but egress verification failed (${lastErr ? lastErr.message : 'unknown error'}). Refusing direct launch.`
  };
}

module.exports = { checkPort, httpsGetViaProxy, verifyEgress, BLOCKED_COUNTRIES };

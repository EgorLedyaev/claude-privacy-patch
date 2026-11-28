/**
 * Standalone synchronous-exit helper invoked by Electron loader.js via ELECTRON_RUN_AS_NODE=1
 * Usage: node geo-check.js [proxyUrl] [title]
 */
const { execFileSync } = require('child_process');
const { verifyEgress } = require('./geo-guard');

function showBlockingPopup(title, message) {
  try {
    if (process.platform === 'win32') {
      const safeTitle = String(title).replace(/'/g, "''");
      const safeMsg = String(message).replace(/'/g, "''");
      execFileSync('powershell.exe', [
        '-NoProfile',
        '-WindowStyle', 'Hidden',
        '-Command',
        `Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('${safeMsg}', '${safeTitle}', 'OK', 'Error') | Out-Null`
      ], { stdio: 'ignore' });
      return;
    }
    if (process.platform === 'darwin') {
      const safeTitle = String(title).replace(/"/g, '\\"');
      const safeMsg = String(message).replace(/"/g, '\\"');
      execFileSync('osascript', ['-e', `display alert "${safeTitle}" message "${safeMsg}" as critical`], { stdio: 'ignore' });
      return;
    }
    try { execFileSync('zenity', ['--error', '--title', title, '--text', message], { stdio: 'ignore' }); return; } catch {}
    try { execFileSync('notify-send', ['-u', 'critical', title, message], { stdio: 'ignore' }); } catch {}
  } catch {}
}

async function main() {
  const proxyUrl = process.argv[2] || 'http://127.0.0.1:10809';
  const title = process.argv[3] || 'Claude Privacy Guard';
  const check = await verifyEgress(proxyUrl);
  if (check.ok) {
    process.exit(0);
  }
  showBlockingPopup(title, `Launch blocked by Privacy Guard:\n\n${check.message}`);
  console.error(`[GeoGuard] BLOCKED: ${check.message}`);
  process.exit(2);
}

main();

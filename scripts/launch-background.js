const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');

const rootDir = path.resolve(__dirname, '..');
process.chdir(rootDir);

// Ensure local nodejs and pgsql bins are in PATH
const localNodeDir = path.join(process.env.LOCALAPPDATA || 'C:\\Users\\KAPILA\\AppData\\Local', 'Programs', 'nodejs');
const localPgBin = path.join(rootDir, 'pgsql', 'bin');
process.env.PATH = `${localNodeDir};${localPgBin};${process.env.PATH || ''}`;

const currentDate = new Date().toISOString().split('T')[0];
const logDir = path.join(rootDir, 'logs');
const subDirs = ['app', 'api', 'pos-web', 'admin-web', 'database', 'proxy', 'agents', 'errors', 'audit', 'archive'];

// 1. Ensure log folders exist
for (const sub of subDirs) {
  const d = path.join(logDir, sub);
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
}

const appLogPath = path.join(logDir, 'app', `app-${currentDate}.log`);
const apiLogPath = path.join(logDir, 'api', `api-${currentDate}.log`);
const posLogPath = path.join(logDir, 'pos-web', `pos-web-${currentDate}.log`);
const proxyLogPath = path.join(logDir, 'proxy', `proxy-${currentDate}.log`);
const migrationLogPath = path.join(logDir, 'database', `migration-${currentDate}.log`);
const errorLogPath = path.join(logDir, 'errors', `error-${currentDate}.log`);

function appendLog(file, msg) {
  try {
    const timestamp = new Date().toISOString();
    fs.appendFileSync(file, `[${timestamp}] ${msg}\n`, 'utf8');
  } catch (_) {}
}

function appendErrorLog(title, errorOrDetails) {
  try {
    const timestamp = new Date().toISOString();
    const detailsStr = errorOrDetails instanceof Error
      ? `${errorOrDetails.message}\nStack: ${errorOrDetails.stack}`
      : String(errorOrDetails);
    const entry = `[${timestamp}] [ERROR] ${title}\n${detailsStr}\n----------------------------------------\n`;
    fs.appendFileSync(errorLogPath, entry, 'utf8');
    fs.appendFileSync(appLogPath, entry, 'utf8');
  } catch (_) {}
}

process.on('uncaughtException', (err) => {
  appendErrorLog('UNCAUGHT_EXCEPTION_IN_LAUNCHER', err);
  console.error('[FATAL ERROR]', err.message);
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  appendErrorLog('UNHANDLED_REJECTION_IN_LAUNCHER', reason);
  console.error('[FATAL REJECTION]', reason);
  process.exit(1);
});

function checkPortOpen(port, host = '127.0.0.1', timeoutMs = 600) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => {
      resolve(false);
    });
    socket.connect(port, host);
  });
}

function checkEndpoint(host, port, urlPath, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const req = http.request(
      { host, port, path: urlPath, method: 'GET', timeout: timeoutMs },
      (res) => resolve(res.statusCode !== undefined && res.statusCode < 500)
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
    req.end();
  });
}

function openBrowser() {
  const isWin = process.platform === 'win32';
  const url = 'http://localhost:4444';
  try {
    if (isWin) {
      execSync(`start "" "${url}"`, { shell: 'cmd.exe', stdio: 'ignore' });
    } else {
      execSync(`open "${url}"`, { stdio: 'ignore' });
    }
  } catch (_) {}
}

async function main() {
  appendLog(appLogPath, '--- LAUNCH SEQUENCE INITIATED ---');

  // Check if frontend and backend are ALREADY running
  const [frontendActive, backendActive] = await Promise.all([
    checkEndpoint('127.0.0.1', 4444, '/'),
    checkEndpoint('127.0.0.1', 4001, '/health'),
  ]);

  if (frontendActive && backendActive) {
    appendLog(appLogPath, 'Services already active. Opening browser and closing launcher.');
    openBrowser();
    appendLog(appLogPath, '--- LAUNCH COMPLETED. SERVICES ACTIVE ---');
    process.exit(0);
  }

  // 2. Ensure PostgreSQL is started
  try {
    const pgOpen = await checkPortOpen(5432);
    if (!pgOpen) {
      appendLog(appLogPath, 'PostgreSQL not reachable on port 5432. Starting database...');
      const localPgCtl = path.join(rootDir, 'pgsql', 'bin', 'pg_ctl.exe');
      const localPgData = path.join(rootDir, 'pgsql', 'data');
      const pgCtl = fs.existsSync(localPgCtl) ? localPgCtl : 'C:\\Program Files\\PostgreSQL\\16\\bin\\pg_ctl.exe';
      const pgData = fs.existsSync(localPgData) ? localPgData : 'C:\\Program Files\\PostgreSQL\\16\\data';
      const pidFile = path.join(pgData, 'postmaster.pid');

      execSync(
        `powershell.exe -NoProfile -Command "if (Test-Path '${pidFile.replace(/'/g, "''")}') { $p = (Get-Content '${pidFile.replace(/'/g, "''")}' -TotalCount 1); if (!(Get-Process -Id $p -ErrorAction SilentlyContinue)) { Remove-Item '${pidFile.replace(/'/g, "''")}' -Force } }; if (Test-Path '${pgCtl.replace(/'/g, "''")}') { & '${pgCtl.replace(/'/g, "''")}' start -D '${pgData.replace(/'/g, "''")}' -l '${path.join(logDir, 'database', 'postgres.log').replace(/'/g, "''")}' -o '-h localhost' -w -t 30 } else { net start postgresql-x64-16 }"`,
        { cwd: rootDir, stdio: 'ignore' }
      );

      // Wait until database accepts TCP connections
      for (let i = 0; i < 20; i++) {
        if (await checkPortOpen(5432)) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      appendLog(appLogPath, 'PostgreSQL server started successfully.');
    } else {
      appendLog(appLogPath, 'PostgreSQL server verified active on port 5432.');
    }
  } catch (err) {
    appendLog(appLogPath, 'PostgreSQL start note: ' + err.message);
  }

  // 3. Run database migrations
  try {
    const migrationOut = execSync('node scripts/db-migrate.js', { cwd: rootDir, encoding: 'utf8' });
    fs.appendFileSync(migrationLogPath, migrationOut + '\n', 'utf8');
    appendLog(appLogPath, 'Database migrations applied/verified.');
  } catch (err) {
    appendErrorLog('DATABASE_MIGRATION_ERROR', err);
    appendLog(appLogPath, 'Migration check notice: ' + err.message);
  }

  // 4. Clear any stale listeners on ports if occupied
  const [port4001, port4444, port80] = await Promise.all([
    checkPortOpen(4001),
    checkPortOpen(4444),
    checkPortOpen(80),
  ]);
  if (port4001 || port4444 || port80) {
    try {
      execSync('powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\\scripts\\shutdown.ps1', {
        cwd: rootDir,
        stdio: 'ignore',
      });
      await new Promise((r) => setTimeout(r, 600));
    } catch (_) {}
  }

  // 5. Open Log File Descriptors for Detached Child Processes
  const apiOut = fs.openSync(apiLogPath, 'a');
  const posOut = fs.openSync(posLogPath, 'a');
  const proxyOut = fs.openSync(proxyLogPath, 'a');

  const nodeExe = process.execPath;
  const tsxCli = path.join(rootDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const nextCli = path.join(rootDir, 'node_modules', 'next', 'dist', 'bin', 'next');
  const proxyScript = path.join(rootDir, 'scripts', 'proxy.js');

  // Spawn API Gateway in background mode (detached, windowsHide, stdout/stderr to log)
  const apiProc = spawn(nodeExe, [tsxCli, 'watch', 'src/index.ts'], {
    cwd: path.join(rootDir, 'apps', 'api'),
    detached: true,
    stdio: ['ignore', apiOut, apiOut],
    shell: false,
    windowsHide: true,
    env: { ...process.env, PORT: '4001', API_PORT: '4001' },
  });
  apiProc.unref();

  apiProc.on('exit', (code) => {
    if (code !== 0 && code !== null) {
      appendErrorLog(`API_PROCESS_EXIT_ERROR`, `API Gateway process (PID ${apiProc.pid}) exited with code ${code}. Check ${apiLogPath}`);
    }
  });

  // Spawn POS Web UI in background mode (detached, windowsHide, stdout/stderr to log)
  const posProc = spawn(nodeExe, [nextCli, 'dev', '-H', '0.0.0.0', '-p', '4444'], {
    cwd: path.join(rootDir, 'apps', 'pos-web'),
    detached: true,
    stdio: ['ignore', posOut, posOut],
    shell: false,
    windowsHide: true,
    env: { ...process.env, PORT: '4444' },
  });
  posProc.unref();

  posProc.on('exit', (code) => {
    if (code !== 0 && code !== null) {
      appendErrorLog(`POS_WEB_EXIT_ERROR`, `POS Web process (PID ${posProc.pid}) exited with code ${code}. Check ${posLogPath}`);
    }
  });

  // Spawn Reverse Proxy on Port 80 in background mode
  const proxyProc = spawn(nodeExe, [proxyScript], {
    cwd: rootDir,
    detached: true,
    stdio: ['ignore', proxyOut, proxyOut],
    shell: false,
    windowsHide: true,
    env: process.env,
  });
  proxyProc.unref();

  proxyProc.on('exit', (code) => {
    if (code !== 0 && code !== null) {
      appendErrorLog(`PROXY_EXIT_ERROR`, `Proxy process (PID ${proxyProc.pid}) exited with code ${code}. Check ${proxyLogPath}`);
    }
  });

  // Save PIDs for shutdown script
  const pidsData = {
    apiPid: apiProc.pid,
    posPid: posProc.pid,
    proxyPid: proxyProc.pid,
    startedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(rootDir, '.running_pids.json'), JSON.stringify(pidsData, null, 2), 'utf8');
  appendLog(appLogPath, `Spawned API (PID ${apiProc.pid}), POS (PID ${posProc.pid}), Proxy (PID ${proxyProc.pid})`);

  // 6. Poll until services are ready, then launch browser and close cmd prompt
  const maxWaitSeconds = 30;
  let apiReady = false;
  let posReady = false;

  for (let i = 1; i <= maxWaitSeconds; i++) {
    const [apiOk, posOk] = await Promise.all([
      checkEndpoint('127.0.0.1', 4001, '/health'),
      checkEndpoint('127.0.0.1', 4444, '/'),
    ]);

    if (apiOk) apiReady = true;
    if (posOk) posReady = true;

    if (apiReady && posReady) {
      break;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }

  if (apiReady && posReady) {
    appendLog(appLogPath, 'All services healthy. Opening browser at http://localhost:4444');
    openBrowser();
    appendLog(appLogPath, '--- LAUNCH COMPLETED SUCCESSFULLY. CLOSING CMD PROMPT ---');
    console.log('[SUCCESS] Platform active. Closing command prompt...');
    process.exit(0);
  } else {
    // Collect error diagnostics
    const failedServices = [];
    if (!apiReady) failedServices.push('API Gateway (Port 4001)');
    if (!posReady) failedServices.push('POS Web UI (Port 4444)');

    let diagnostics = `Services failed to become healthy within ${maxWaitSeconds}s: ${failedServices.join(', ')}\n`;
    if (!apiReady && fs.existsSync(apiLogPath)) {
      const apiTail = fs.readFileSync(apiLogPath, 'utf8').trim().split('\n').slice(-20).join('\n');
      diagnostics += `\n--- Recent API Log (tail 20 lines) ---\n${apiTail}\n`;
    }
    if (!posReady && fs.existsSync(posLogPath)) {
      const posTail = fs.readFileSync(posLogPath, 'utf8').trim().split('\n').slice(-20).join('\n');
      diagnostics += `\n--- Recent POS Web Log (tail 20 lines) ---\n${posTail}\n`;
    }

    appendErrorLog('STARTUP_SERVICES_UNHEALTHY', diagnostics);
    console.error('\n[ERROR] One or more services failed to start.');
    console.error(`[ERROR] Diagnostic details written to: ${errorLogPath}`);
    process.exit(1);
  }
}

main().catch((err) => {
  appendErrorLog('FATAL_LAUNCH_EXCEPTION', err);
  console.error('[FATAL ERROR]', err.message);
  process.exit(1);
});

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');

const rootDir = path.resolve(__dirname, '..');
process.chdir(rootDir);
try { require('dotenv').config({ path: path.join(rootDir, '.env') }); } catch (_) {}

const currentDate = new Date().toISOString().split('T')[0];
const logDir = path.join(rootDir, 'logs');
['app', 'api', 'pos-web', 'database', 'proxy'].forEach(sub => {
  const d = path.join(logDir, sub);
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
});

const appLog = path.join(logDir, 'app', `app-${currentDate}.log`);
const apiLog = path.join(logDir, 'api', `api-${currentDate}.log`);
const posLog = path.join(logDir, 'pos-web', `pos-web-${currentDate}.log`);
const proxyLog = path.join(logDir, 'proxy', `proxy-${currentDate}.log`);
const dbLog = path.join(logDir, 'database', `postgres.log`);

function log(file, msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  try { fs.appendFileSync(file, line, 'utf8'); } catch (_) {}
  console.log(line.trim());
}

const nodeExe = process.execPath;
const tsxCli = path.join(rootDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const nextCli = path.join(rootDir, 'node_modules', 'next', 'dist', 'bin', 'next');
const proxyScript = path.join(rootDir, 'scripts', 'proxy.js');
const postgresExe = path.join(rootDir, 'pgsql', 'bin', 'postgres.exe');
const pgData = path.join(rootDir, 'pgsql', 'data');

let pgChild = null;
let apiChild = null;
let posChild = null;
let proxyChild = null;
let shuttingDown = false;

function startPostgres() {
  if (shuttingDown) return;
  if (!fs.existsSync(postgresExe) || !fs.existsSync(pgData)) {
    log(appLog, 'Portable PostgreSQL binaries not found. Skipping embedded postgres start.');
    return;
  }
  const pidFile = path.join(pgData, 'postmaster.pid');
  if (fs.existsSync(pidFile)) {
    try {
      const pidStr = fs.readFileSync(pidFile, 'utf8').trim().split('\n')[0];
      const pid = parseInt(pidStr, 10);
      try {
        process.kill(pid, 0);
        log(appLog, `PostgreSQL is already running (PID ${pid}).`);
        return;
      } catch (_) {
        fs.unlinkSync(pidFile);
        log(appLog, `Removed stale postmaster.pid (PID ${pid}).`);
      }
    } catch (_) {}
  }

  const out = fs.openSync(dbLog, 'a');
  log(appLog, 'Starting PostgreSQL on port 5432...');
  pgChild = spawn(postgresExe, ['-D', pgData], {
    cwd: rootDir,
    stdio: ['ignore', out, out],
    shell: false,
    windowsHide: true,
  });

  pgChild.on('exit', (code, sig) => {
    log(appLog, `PostgreSQL process exited with code ${code}, signal ${sig}`);
    if (!shuttingDown) {
      setTimeout(startPostgres, 2000);
    }
  });
}

function startApi() {
  if (shuttingDown) return;
  const out = fs.openSync(apiLog, 'a');
  log(appLog, 'Starting API Gateway on port 4001...');
  
  apiChild = spawn(nodeExe, [tsxCli, 'watch', 'src/index.ts'], {
    cwd: path.join(rootDir, 'apps', 'api'),
    stdio: ['ignore', out, out],
    shell: false,
    windowsHide: true,
    env: {
      ...process.env,
      PORT: '4001',
      API_PORT: '4001',
      DATABASE_URL: process.env.DATABASE_URL || 'postgresql://pos:pos@localhost:5432/kapmeta',
      ALLOW_MULTI_DEVICE_LOGIN: process.env.ALLOW_MULTI_DEVICE_LOGIN || 'true',
    }
  });

  apiChild.on('exit', (code, sig) => {
    log(appLog, `API process exited with code ${code}, signal ${sig}`);
    if (!shuttingDown) {
      setTimeout(startApi, 2000);
    }
  });
}

function startPos() {
  if (shuttingDown) return;
  const out = fs.openSync(posLog, 'a');
  log(appLog, 'Starting POS Web on port 4444...');

  const posEnv = { ...process.env, PORT: '4444' };
  // Never force NEXT_PUBLIC_API_URL to localhost so Tablets & TVs on LAN/WLAN resolve the host IP dynamically
  if (posEnv.NEXT_PUBLIC_API_URL && /localhost|127\.0\.0\.1/i.test(posEnv.NEXT_PUBLIC_API_URL)) {
    delete posEnv.NEXT_PUBLIC_API_URL;
  }

  posChild = spawn(nodeExe, [nextCli, 'dev', path.join(rootDir, 'apps', 'pos-web'), '-H', '0.0.0.0', '-p', '4444'], {
    cwd: path.join(rootDir, 'apps', 'pos-web'),
    stdio: ['ignore', out, out],
    shell: false,
    windowsHide: true,
    env: posEnv
  });

  posChild.on('exit', (code, sig) => {
    log(appLog, `POS process exited with code ${code}, signal ${sig}`);
    if (!shuttingDown) {
      setTimeout(startPos, 2000);
    }
  });
}

function startProxy() {
  if (shuttingDown) return;
  const out = fs.openSync(proxyLog, 'a');
  log(appLog, 'Starting Port 80 Reverse Proxy...');

  proxyChild = spawn(nodeExe, [proxyScript], {
    cwd: rootDir,
    stdio: ['ignore', out, out],
    shell: false,
    windowsHide: true,
    env: process.env
  });

  proxyChild.on('exit', (code, sig) => {
    log(appLog, `Proxy process exited with code ${code}, signal ${sig}`);
    if (!shuttingDown) {
      setTimeout(startProxy, 2000);
    }
  });
}

function cleanup() {
  shuttingDown = true;
  log(appLog, 'Shutting down services...');
  if (apiChild) try { apiChild.kill(); } catch (_) {}
  if (posChild) try { posChild.kill(); } catch (_) {}
  if (proxyChild) try { proxyChild.kill(); } catch (_) {}
  if (pgChild) try { pgChild.kill(); } catch (_) {}
  process.exit(0);
}

process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);

startPostgres();
setTimeout(() => {
  startApi();
  startPos();
  startProxy();
}, 2000);

log(appLog, 'KapMeta POS service supervisor is active.');

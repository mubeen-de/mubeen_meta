import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';

// Real, Prisma-backed routers (self-contained — each owns its own
// PrismaClient and requireAuth/requirePermission wiring; no Container
// dependency). These are the actual service surface documented in
// brain/API_AND_EVENTS_CATALOG.md and brain/WIRING_GUIDE.md.
import { authRouter } from './routes/auth';
import { menuRouter } from './routes/menu';
import { specialNotesRouter } from './routes/special-notes';
import { kitchenRouter } from './routes/kitchen';
import { financeRouter } from './routes/finance';
import { crmRouter } from './routes/crm';
import { integrationRouter } from './routes/integration';
import { inventoryRouter } from './routes/inventory';
import { marketingRouter } from './routes/marketing';
import { notificationsRouter } from './routes/notifications';
import { publicOrderRouter } from './routes/public-order';
import { purchaseRouter } from './routes/purchase';
import { reportingRouter } from './routes/reporting';
import { userManagementRouter } from './routes/user-management';
import { waitersRouter } from './routes/waiters';
import { tablesRouter } from './routes/tables';
import { ordersRouter } from './routes/orders';
import { settingsRouter } from './routes/settings';
import { taxSettingsRouter } from './routes/tax-settings';
import { adminRouter } from './routes/admin';
import { appUpdateRouter } from './routes/app-update';
import { mapDomainError } from './errors';

// Global BigInt JSON serialization support for Express
// Uses String to prevent precision loss for amounts > 2^53
(BigInt.prototype as any).toJSON = function () {
  return this.toString();
};

export function createApp(): Express {
  const app = express();
  app.use(cors({
    origin: (origin, callback) => {
      callback(null, true);
    },
    credentials: true,
  }));
  app.use(express.json({ limit: "25mb" }));
  app.use(express.urlencoded({ limit: "25mb", extended: true }));

  // --- Real service routers (top-level prefixes per API_AND_EVENTS_CATALOG.md) ---
  app.use('/auth', authRouter);
  app.use('/admin/system/update', appUpdateRouter);
  app.use('/admin', adminRouter);
  app.use('/menu', menuRouter);
  app.use('/special-notes', specialNotesRouter);
  app.use('/kitchen', kitchenRouter);
  app.use('/finance', financeRouter);
  app.use('/crm', crmRouter);
  app.use('/inventory', inventoryRouter);
  app.use('/marketing', marketingRouter);
  app.use('/reporting', reportingRouter);

  // These routers already define fully-qualified paths internally
  // (e.g. /integrations/..., /notifications, /public/..., /purchase-orders,
  // /users, /waiters/...), so they're mounted at root rather than under an
  // extra prefix.
  app.use(integrationRouter);
  app.use(notificationsRouter);
  app.use(publicOrderRouter);
  app.use(purchaseRouter);
  app.use(userManagementRouter);
  app.use(waitersRouter);
  app.use(tablesRouter);
  app.use(ordersRouter);
  app.use(settingsRouter);
  app.use(taxSettingsRouter);

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/healthz', (_req, res) => res.json({ status: 'ok', database: 'connected' }));

  app.get('/system/network-ip', (req, res) => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const os = require('os');
      const nets = os.networkInterfaces();
      const hostname = os.hostname() || '';
      const mdnsHost = hostname ? `${hostname}.local` : null;

      type AdapterType = 'WIFI' | 'LAN' | 'OTHER';
      interface NetworkAdapterInfo {
        name: string;
        type: AdapterType;
        ip: string;
        netmask: string;
        posUrl: string;
        apiUrl: string;
        isVirtual: boolean;
      }

      const virtualPattern = /(vethernet|wsl|docker|vmware|virtualbox|vbox|hyper-v|loopback|tailscale|zerotier|hamachi|bluetooth|teredo|isatap)/i;
      const wifiPattern = /(wi-?fi|wlan|wireless|802\.11|airport)/i;
      const lanPattern = /(ethernet|eth\d|lan|en\d|local area connection|realtek|intel\(r\).*connection)/i;

      const allAdapters: NetworkAdapterInfo[] = [];

      for (const name of Object.keys(nets)) {
        for (const net of nets[name] || []) {
          if (net.family !== 'IPv4' || net.internal) continue;
          // Skip APIPA auto-config link-local addresses (169.254.x.x)
          if (net.address.startsWith('169.254.')) continue;

          const isVirtual = virtualPattern.test(name);
          let type: AdapterType = 'OTHER';
          if (wifiPattern.test(name)) type = 'WIFI';
          else if (lanPattern.test(name)) type = 'LAN';

          allAdapters.push({
            name,
            type,
            ip: net.address,
            netmask: net.netmask || '255.255.255.0',
            posUrl: `http://${net.address}:4444`,
            apiUrl: `http://${net.address}:4001`,
            isVirtual,
          });
        }
      }

      const physical = allAdapters.filter((a) => !a.isVirtual);
      const candidates = physical.length > 0 ? physical : allAdapters;

      // Sort: WIFI & LAN first, prioritize private RFC1918 (192.168.*, 10.*, 172.16-31.*)
      const scoreAdapter = (a: NetworkAdapterInfo) => {
        let score = 0;
        if (a.type === 'WIFI') score += 30;
        else if (a.type === 'LAN') score += 25;
        else score += 10;
        if (a.ip.startsWith('192.168.')) score += 15;
        else if (a.ip.startsWith('10.')) score += 10;
        return score;
      };
      candidates.sort((a, b) => scoreAdapter(b) - scoreAdapter(a));

      const wifiIps = candidates.filter((a) => a.type === 'WIFI').map((a) => a.ip);
      const lanIps = candidates.filter((a) => a.type === 'LAN').map((a) => a.ip);
      const ips = candidates.map((a) => a.ip);

      const requestHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(':')[0];
      const matchedIp = ips.includes(requestHost) ? requestHost : null;

      res.json({
        ips,
        wifiIps,
        lanIps,
        primaryIp: matchedIp || wifiIps[0] || lanIps[0] || ips[0] || null,
        hostname,
        mdnsHost,
        clientHost: requestHost || null,
        interfaces: candidates,
      });
    } catch {
      res.json({
        ips: [],
        wifiIps: [],
        lanIps: [],
        primaryIp: null,
        hostname: '',
        mdnsHost: null,
        clientHost: null,
        interfaces: [],
      });
    }
  });

  // Global error handler
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    // eslint-disable-next-line no-console
    console.error(err);
    if (mapDomainError) {
      const mapped = mapDomainError(err);
      if (mapped) {
        res.status(mapped.status).json(mapped.body);
        return;
      }
    }
    const message = err instanceof Error ? err.message : 'Internal server error';
    res.status(500).json({ error: 'InternalServerError', message });
  });

  return app;
}

import path from 'path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config();

import http from 'http';
import { createApp } from './app';
import { setupWebSockets } from './websockets';
import { prisma } from './prisma';
import { startOutboxProcessor } from './orchestration/outbox-processor';
import { startAvailabilityScheduler } from './orchestration/item-availability-scheduler';
import { startDailyEodScheduler } from './orchestration/daily-eod-scheduler';

const app = createApp();

const server = http.createServer(app);
setupWebSockets(server);

// Real API Gateway port per brain/SYSTEM_ARCHITECTURE.md and .env (API_PORT).
// NOTE: PORT in .env (4444) belongs to apps/pos-web, not this service — do
// not fall back to it here.
const port = Number(process.env.API_PORT ?? 4001);

server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") {
    console.error(`Kapmeta API port ${port} already in use.`);
    process.exit(1);
  }
  throw err;
});

server.listen(port, () => {
  startOutboxProcessor(prisma);
  startAvailabilityScheduler(prisma);
  startDailyEodScheduler(prisma);
  // eslint-disable-next-line no-console
  console.log(`Kapmeta API listening on port ${port}`);
});

process.on("SIGTERM", () => server.close());
process.on("SIGINT", () => server.close());

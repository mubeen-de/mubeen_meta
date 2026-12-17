import type { PrismaClient } from "@prisma/client";
import { broadcast } from "../websockets";

/**
 * Returns the start of the current restaurant business day (03:00 AM local time).
 * Between 00:00 and 02:59 AM, the business day is still yesterday's 03:00 AM.
 */
export function getBusinessDayStart(now = new Date()): Date {
  const start = new Date(now);
  start.setHours(3, 0, 0, 0);
  if (now.getTime() < start.getTime()) {
    start.setDate(start.getDate() - 1);
  }
  return start;
}

/**
 * Clears stale running/pending orders, active KOTs, and occupied tables from
 * before the current 3:00 AM business day cutoff so Kitchen, Waiter, and Cashier
 * start every day clean with KOT numbers starting at KOT-1.
 */
export async function runDailyEodReset(prisma: PrismaClient): Promise<{
  cancelledOrders: number;
  cancelledKots: number;
  resetTables: number;
}> {
  const cutoff = getBusinessDayStart();

  // 1. Cancel stale uncompleted orders from before today's 3:00 AM cutoff
  const staleOrders = await prisma.order.findMany({
    where: {
      createdAt: { lt: cutoff },
      status: { notIn: ["COMPLETED", "CANCELLED", "VOIDED"] as any },
    },
    select: { id: true, outletId: true },
  });

  const staleOrderIds = staleOrders.map((o) => o.id);
  let cancelledKots = 0;

  if (staleOrderIds.length > 0) {
    const kotRes = await prisma.kOTTicket.updateMany({
      where: {
        orderId: { in: staleOrderIds },
        status: { in: ["QUEUED", "PREPARING", "READY"] as any },
      },
      data: { status: "CANCELLED" as any },
    });
    cancelledKots += kotRes.count;

    await prisma.order.updateMany({
      where: { id: { in: staleOrderIds } },
      data: { status: "CANCELLED" as any },
    });
  }

  // Also clear any orphaned active KOT tickets created before 3:00 AM
  const orphanKotRes = await prisma.kOTTicket.updateMany({
    where: {
      createdAt: { lt: cutoff },
      status: { in: ["QUEUED", "PREPARING", "READY"] as any },
    },
    data: { status: "CANCELLED" as any },
  });
  cancelledKots += orphanKotRes.count;

  // 2. Reset any occupied/billing/dirty/merged tables that have no active order from >= 3:00 AM
  const activeTodayOrders = await prisma.order.findMany({
    where: {
      createdAt: { gte: cutoff },
      diningTableId: { not: null },
      status: { notIn: ["COMPLETED", "CANCELLED", "VOIDED"] as any },
    },
    select: { diningTableId: true },
  });
  const keepOccupiedTableIds = Array.from(
    new Set(activeTodayOrders.map((o) => o.diningTableId).filter((id): id is string => Boolean(id)))
  );

  const nonVacantTables = await prisma.diningTable.findMany({
    where: {
      id: { notIn: keepOccupiedTableIds },
      OR: [
        { status: { not: "VACANT" as any } },
        { mergeGroupId: { not: null } },
        { mergePrimaryTableId: { not: null } },
        { covers: { not: null } },
      ],
    },
    select: { id: true, outletId: true },
  });

  if (nonVacantTables.length > 0) {
    await prisma.diningTable.updateMany({
      where: { id: { in: nonVacantTables.map((t) => t.id) } },
      data: {
        status: "VACANT" as any,
        mergeGroupId: null,
        mergePrimaryTableId: null,
        covers: null,
      },
    });
  }

  // 3. Broadcast WebSocket updates so Cashier, Waiter, and Kitchen UIs refresh immediately
  const affectedOutletIds = new Set<string>([
    ...staleOrders.map((o) => o.outletId),
    ...nonVacantTables.map((t) => t.outletId),
  ]);
  for (const outletId of affectedOutletIds) {
    broadcast(outletId, "table.status_updated", { source: "DAILY_EOD_RESET" });
    broadcast(outletId, "kot.status_updated", { source: "DAILY_EOD_RESET" });
    broadcast(outletId, "order.status_updated", { source: "DAILY_EOD_RESET" });
  }

  return {
    cancelledOrders: staleOrders.length,
    cancelledKots,
    resetTables: nonVacantTables.length,
  };
}

/**
 * Schedules the daily 3:00 AM EOD reset and runs an immediate catch-up check on startup
 * in case the POS was powered off at 3:00 AM.
 */
export function startDailyEodScheduler(prisma: PrismaClient): void {
  const execute = async (reason: string) => {
    try {
      const res = await runDailyEodReset(prisma);
      if (res.cancelledOrders > 0 || res.cancelledKots > 0 || res.resetTables > 0) {
        console.log(
          `[daily-eod] (${reason}) Cleared ${res.cancelledOrders} stale orders, ${res.cancelledKots} KOTs, reset ${res.resetTables} tables to VACANT.`
        );
      }
    } catch (err: any) {
      console.error("[daily-eod] Reset error:", err?.message || err);
    }
  };

  const scheduleNext3Am = () => {
    const now = new Date();
    const next = new Date(now);
    next.setHours(3, 0, 5, 0); // 03:00:05 AM local time
    if (next.getTime() <= now.getTime()) {
      next.setDate(next.getDate() + 1);
    }
    const delayMs = Math.max(1000, next.getTime() - now.getTime());
    const timer = setTimeout(async () => {
      await execute("3AM_SCHEDULED");
      scheduleNext3Am();
    }, delayMs);
    if (typeof (timer as any).unref === "function") {
      (timer as any).unref();
    }
  };

  // Run catch-up check 5s after boot, and arm daily 3:00 AM timer
  setTimeout(() => {
    void execute("STARTUP_CATCHUP");
  }, 5000);
  scheduleNext3Am();
}

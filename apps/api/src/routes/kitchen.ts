import { Router } from "express";
import { prisma } from "../prisma";
import { createKot, transitionKot, recallKot, PrismaKotRepository, RECALL_GRACE_WINDOW_MS } from "@kapmeta/kitchen";
import { transitionOrder, PrismaOrderRepository } from "@kapmeta/orders";
import { requireAuth, requirePermission, checkPermissionDirect, type AuthedRequest } from "../middleware/require-auth";
import { mergeGroupLabelMap } from "../orchestration/table-merge";

const orderRepo = new PrismaOrderRepository(prisma);

const router = Router();

// Stations for the KDS station-filter tabs — only ones with a live ticket
// count so the board doesn't show empty tabs for unused stations.
router.get("/stations", requireAuth, requirePermission("kot.read", "kitchen.kds.view"), async (req: AuthedRequest, res) => {
  try {
    const stations = await prisma.station.findMany({
      where: { outletId: req.auth!.outletId },
      orderBy: { name: "asc" },
    });
    res.status(200).json(
      stations.map((s) => ({
        id: s.id,
        name: s.name,
        slaWarningSeconds: s.slaWarningSeconds,
        slaBreachSeconds: s.slaBreachSeconds,
      }))
    );
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "internal error" });
  }
});

// Per-station SLA thresholds are business config (busy stations like BAR
// need shorter fuses than GRILL) — admin-editable, not hardcoded on the
// KDS board. Reuses the same permission as Table Management/User Management
// ("menu.category.manage") since there's no dedicated station-admin screen yet.
router.patch("/stations/:stationId", requireAuth, requirePermission("menu.category.manage"), async (req: AuthedRequest, res) => {
  try {
    const { stationId } = req.params;
    const { slaWarningSeconds, slaBreachSeconds } = req.body;
    const data: { slaWarningSeconds?: number; slaBreachSeconds?: number } = {};
    if (typeof slaWarningSeconds === "number" && slaWarningSeconds > 0) data.slaWarningSeconds = slaWarningSeconds;
    if (typeof slaBreachSeconds === "number" && slaBreachSeconds > 0) data.slaBreachSeconds = slaBreachSeconds;
    if (Object.keys(data).length === 0) {
      res.status(400).json({ error: "no valid fields to update" });
      return;
    }

    const station = await prisma.station.findFirst({ where: { id: stationId, outletId: req.auth!.outletId } });
    if (!station) {
      res.status(404).json({ error: "station not found" });
      return;
    }

    const updated = await prisma.station.update({ where: { id: stationId }, data });
    res.status(200).json({
      id: updated.id,
      name: updated.name,
      slaWarningSeconds: updated.slaWarningSeconds,
      slaBreachSeconds: updated.slaBreachSeconds,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "internal error" });
  }
});

async function resolveStationIdByToken(outletId: string, token: string): Promise<string | null> {
  const trimmed = String(token || "").trim();
  if (!trimmed || trimmed.toLowerCase() === "all") return null;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)) {
    return trimmed;
  }
  const lower = trimmed.toLowerCase();
  let found: any = null;
  if (lower === "indian" || lower.includes("dosa") || lower.includes("tandoor") || lower === "indian_main") {
    found = await prisma.station.findFirst({
      where: {
        outletId,
        name: { contains: "Dosa Dep", mode: "insensitive" },
      },
    });
    if (!found) {
      found = await prisma.station.findFirst({
        where: {
          outletId,
          name: { contains: "Indian", mode: "insensitive" },
          NOT: { name: { contains: "South", mode: "insensitive" } },
        },
      });
    }
  } else if (lower === "south" || lower.includes("pantry") || lower === "south_indian") {
    found = await prisma.station.findFirst({
      where: {
        outletId,
        name: { contains: "South", mode: "insensitive" },
      },
    });
  } else if (lower === "cafe" || lower.includes("contin") || lower === "continental_cafe") {
    found = await prisma.station.findFirst({
      where: {
        outletId,
        OR: [
          { name: { contains: "Cafe", mode: "insensitive" } },
          { name: { contains: "Continental", mode: "insensitive" } },
        ],
      },
    });
  } else if (lower === "chinese") {
    found = await prisma.station.findFirst({
      where: {
        outletId,
        name: { contains: "Chinese", mode: "insensitive" },
      },
    });
  } else {
    found = await prisma.station.findFirst({
      where: {
        outletId,
        name: { contains: trimmed, mode: "insensitive" },
      },
    });
  }
  if (found) return found.id;

  const shortKeyword = trimmed.slice(0, 4);
  const alt = shortKeyword
    ? await prisma.station.findFirst({
        where: {
          outletId,
          name: { contains: shortKeyword, mode: "insensitive" },
        },
      })
    : null;
  return alt?.id || null;
}

// POST /kitchen/stations/reroute - Move categories & open KOTs from a down/broken TV station to a working TV station
router.post("/stations/reroute", requireAuth, requirePermission("menu.category.manage", "kot.update", "kot.read"), async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const { fromStation, toStation, categoryId, moveActiveTickets = true } = req.body || {};
    const toStationId = await resolveStationIdByToken(outletId, String(toStation || ""));
    if (!toStationId) {
      return res.status(400).json({ error: "Target working TV / station is required" });
    }

    let movedCategories = 0;
    let movedItems = 0;
    let movedTickets = 0;

    if (categoryId) {
      const cat = await prisma.menuCategory.findFirst({
        where: { id: String(categoryId), outletId },
        select: { id: true },
      });
      if (!cat) {
        return res.status(404).json({ error: "Category not found" });
      }
      await prisma.$executeRaw`
        UPDATE menu_categories
        SET station_id = ${toStationId}::uuid, updated_at = NOW()
        WHERE id = ${cat.id}::uuid AND outlet_id = ${outletId}::uuid
      `;
      movedCategories = 1;
      const itemsUpdated = await prisma.$executeRaw`
        UPDATE menu_items
        SET station_id = ${toStationId}::uuid, updated_at = NOW()
        WHERE category_id = ${cat.id}::uuid AND outlet_id = ${outletId}::uuid
      `;
      movedItems = Number(itemsUpdated || 0);

      if (moveActiveTickets) {
        const activeTicketIds = await prisma.kOTTicket.findMany({
          where: {
            outletId,
            status: { in: ["QUEUED", "PREPARING", "READY"] },
            kotItems: { some: { menuItem: { categoryId: cat.id } } },
          },
          select: { id: true },
        });
        if (activeTicketIds.length > 0) {
          const tickRes = await prisma.kOTTicket.updateMany({
            where: { id: { in: activeTicketIds.map((t) => t.id) } },
            data: { stationId: toStationId },
          });
          movedTickets = tickRes.count;
        }
      }
    } else if (fromStation) {
      const fromStationId = await resolveStationIdByToken(outletId, String(fromStation));
      if (!fromStationId) {
        return res.status(404).json({ error: "Source TV / station not found" });
      }
      const catUpdated = await prisma.$executeRaw`
        UPDATE menu_categories
        SET station_id = ${toStationId}::uuid, updated_at = NOW()
        WHERE station_id = ${fromStationId}::uuid AND outlet_id = ${outletId}::uuid
      `;
      movedCategories = Number(catUpdated || 0);
      const itemsUpdated = await prisma.$executeRaw`
        UPDATE menu_items
        SET station_id = ${toStationId}::uuid, updated_at = NOW()
        WHERE station_id = ${fromStationId}::uuid AND outlet_id = ${outletId}::uuid
      `;
      movedItems = Number(itemsUpdated || 0);
      if (moveActiveTickets) {
        const tickRes = await prisma.kOTTicket.updateMany({
          where: {
            outletId,
            stationId: fromStationId,
            status: { in: ["QUEUED", "PREPARING", "READY"] },
          },
          data: { stationId: toStationId },
        });
        movedTickets = tickRes.count;
      }
    } else {
      return res.status(400).json({ error: "Provide categoryId or fromStation" });
    }

    import("../websockets").then(({ broadcast }) => {
      broadcast(outletId, "kot.updated", { outletId, toStationId, rerouted: true });
    }).catch(() => {});

    return res.status(200).json({
      ok: true,
      toStationId,
      movedCategories,
      movedItems,
      movedTickets,
    });
  } catch (err: any) {
    console.error("Failed to reroute kitchen TV/category:", err);
    return res.status(500).json({ error: err.message || "Failed to reroute station" });
  }
});

// Open tickets for the KDS board — QUEUED/PREPARING/READY, oldest first, or filtered by ticket search query.
router.get("/kot", requireAuth, requirePermission("kot.read", "kitchen.kds.view"), async (req: AuthedRequest, res) => {
  try {
    const { stationId, ticketNumber, search, kotId, kotNumber, orderNumber } = req.query;
    const queryStr = String(ticketNumber || search || kotId || kotNumber || orderNumber || "").trim();

    let whereClause: any;

    if (queryStr) {
      const rawQuery = queryStr;
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawQuery);

      // Extract variations of ticket numbers:
      // Strip any leading prefix like "KOT", "KOT-", "KOT #", "#", or leading hyphens
      const stripped = rawQuery.replace(/^(kot[\s\-#:]*|#\s*|-+)/i, "").trim();

      // If there are hyphen-separated parts (e.g. KOT-1788464996543-783), extract the suffix token (783)
      const parts = rawQuery.split(/[\s\-]+/);
      const lastPart = parts.length > 1 ? parts[parts.length - 1] : "";

      const terms = new Set<string>();
      if (rawQuery) terms.add(rawQuery);
      if (stripped) terms.add(stripped);
      if (lastPart && lastPart.length >= 2) terms.add(lastPart);

      const searchConditions: any[] = [];
      for (const term of terms) {
        searchConditions.push({ ticketNumber: { contains: term, mode: "insensitive" } });
      }

      // CRITICAL: id is a UUID column in Postgres, so Prisma throws PrismaClientValidationError
      // if { contains } is used on it. Only check id if the query is a valid UUID string.
      if (isUuid) {
        searchConditions.push({ id: rawQuery });
      }

      // Match by orderNumber
      searchConditions.push({ order: { orderNumber: { contains: rawQuery, mode: "insensitive" } } });
      if (stripped && stripped !== rawQuery) {
        searchConditions.push({ order: { orderNumber: { contains: stripped, mode: "insensitive" } } });
      }

      // Match by tableNumber (e.g. "ll" or "bll" if stripped of leading 'b')
      searchConditions.push({ order: { diningTable: { tableNumber: { contains: rawQuery, mode: "insensitive" } } } });
      const tableStripped = rawQuery.replace(/^[bB]/, "");
      if (tableStripped && tableStripped !== rawQuery) {
        searchConditions.push({ order: { diningTable: { tableNumber: { contains: tableStripped, mode: "insensitive" } } } });
      }

      whereClause = {
        outletId: req.auth!.outletId,
        OR: searchConditions,
      };
    } else {
      // Live tickets, plus anything SERVED or CANCELLED within the last 24 hours so recent tickets
      // remain visible on KDS even after being served or cancelled
      const recallCutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
      whereClause = {
        outletId: req.auth!.outletId,
        createdAt: { gte: recallCutoff },
        OR: [
          { status: { in: ["QUEUED", "PREPARING", "READY"] } },
          { status: "SERVED" },
          { status: "CANCELLED" },
          { order: { status: "CANCELLED" } },
        ],
      };
    }

    const rawStation = String(req.query.stationId || req.query.station || req.query.department || "").trim();
    if (rawStation && rawStation.toLowerCase() !== "all") {
      const tokens = rawStation
        .split(",")
        .map((t) => t.trim())
        .filter((t) => Boolean(t) && t.toLowerCase() !== "all");
      if (tokens.length > 0) {
        const resolvedIds = (
          await Promise.all(tokens.map((tok) => resolveStationIdByToken(req.auth!.outletId, tok)))
        ).filter((id): id is string => Boolean(id));
        const uniqueIds = Array.from(new Set(resolvedIds));
        if (uniqueIds.length === 1) {
          whereClause.stationId = uniqueIds[0];
        } else if (uniqueIds.length > 1) {
          whereClause.stationId = { in: uniqueIds };
        }
      }
    }

    const tickets = await prisma.kOTTicket.findMany({
      where: whereClause,
      include: {
        kotItems: { include: { menuItem: { select: { name: true } } } },
        station: { select: { name: true, slaWarningSeconds: true, slaBreachSeconds: true } },
        order: {
          select: {
            orderNumber: true,
            orderType: true,
            channel: true,
            externalOrderId: true,
            status: true,
            diningTableId: true,
            terminalNumber: true,
            waiterId: true,
            diningTable: { select: { id: true, tableNumber: true, status: true, isActive: true } },
          },
        },
      },
      orderBy: { createdAt: queryStr ? "desc" : "asc" },
    });

    // All active tickets in QUEUED, PREPARING, or READY status must be displayed
    const validTickets = tickets;

    const allOrderItemIds = Array.from(
      new Set(
        validTickets.flatMap((t) => t.kotItems.map((ki) => ki.orderItemId).filter(Boolean))
      )
    ) as string[];

    const orderItems = allOrderItemIds.length > 0
      ? await prisma.orderItem.findMany({
        where: { id: { in: allOrderItemIds } },
        select: { id: true, notes: true, seatNumber: true, isVoided: true, voidReason: true },
      }).catch(() => [])
      : [];
    const orderItemMap = new Map(orderItems.map((oi) => [oi.id, oi]));

    const waiterIds = Array.from(
      new Set(validTickets.map((t) => t.order?.waiterId).filter(Boolean))
    ) as string[];
    const waiterUsers = waiterIds.length > 0
      ? await prisma.user.findMany({
        where: { id: { in: waiterIds } },
        select: { id: true, firstName: true, lastName: true },
      }).catch(() => [])
      : [];
    const waiterMap = new Map(
      waiterUsers.map((u) => [u.id, `${u.firstName || ''} ${u.lastName || ''}`.trim()])
    );

    const labels = new Map<string, string>();

    res.status(200).json(
      validTickets.map((t) => {
        const rawTerminal = t.order?.terminalNumber;
        const waiter = t.order?.waiterId ? waiterMap.get(t.order.waiterId) : null;
        let tabletName = "Tablet 1";
        if (rawTerminal) {
          if (/^cp\d+$/i.test(rawTerminal)) {
            tabletName = `Tablet ${rawTerminal.toUpperCase().replace(/^CP/, "#")}`;
          } else if (/^pos/i.test(rawTerminal)) {
            tabletName = rawTerminal;
          } else {
            tabletName = `Tablet: ${rawTerminal}`;
          }
        } else if (waiter) {
          tabletName = `Captain: ${waiter}`;
        }

        return {
          id: t.id,
          orderId: t.orderId,
          ticketNumber: t.ticketNumber,
          stationId: t.stationId,
          stationName: t.station?.name ?? null,
          slaWarningSeconds: t.station?.slaWarningSeconds ?? 600,
          slaBreachSeconds: t.station?.slaBreachSeconds ?? 900,
          status: (t.order?.status === "CANCELLED" ? "CANCELLED" : t.status),
          createdAt: t.createdAt,
          servedAt: t.servedAt,
          updatedAt: t.updatedAt,
          orderType: t.order?.orderType ?? "DINE_IN",
          channel: t.order?.channel || null,
          externalOrderId: t.order?.externalOrderId || null,
          orderNumber: t.order?.orderNumber || null,
          tableNumber:
            (t.order as any)?.table_number ||
            (t.order?.diningTable ? labels.get((t.order.diningTable as any)?.mergeGroupId) : null) ||
            t.order?.diningTable?.tableNumber ||
            null,
          tabletName,
          terminalNumber: t.order?.terminalNumber || null,
          waiterName: waiter || null,
          kotItems: t.kotItems.map((ki) => {
            const linked = ki.orderItemId ? orderItemMap.get(ki.orderItemId) : null;
            const isItemVoided = linked?.isVoided === true;
            const voidNote = isItemVoided
              ? (linked?.voidReason ? `❌ CANCELLED: ${linked.voidReason}` : `❌ CANCELLED ITEM`)
              : null;
            const finalNotes = voidNote
              ? (ki.notes && !ki.notes.includes("CANCELLED") ? `${ki.notes} | ${voidNote}` : (ki.notes || voidNote))
              : (ki.notes || linked?.notes || null);
            return {
              id: ki.id,
              quantity: isItemVoided ? 0 : ki.quantity,
              notes: finalNotes,
              course: ki.course,
              seatNumber: (ki as any).seatNumber ?? (ki as any).seat_number ?? linked?.seatNumber ?? null,
              servedAt: ki.servedAt,
              menuItem: { name: ki.menuItem?.name ?? "Unknown Item" },
            };
          }),
        };
      })
    );
  } catch (err) {
  console.error(err);
  res.status(500).json({ error: "internal error" });
}
});

// Columns that landed after the checked-in Prisma client was generated
// (kot_tickets.bill_printed_at, and the denormalised customer fields on
// orders). Read in separate catch-guarded queries so a stale client degrades
// the field to null instead of failing the whole history page.
async function loadKotBillPrintedAt(kotIds: string[]): Promise<Map<string, Date | null>> {
  const map = new Map<string, Date | null>();
  if (kotIds.length === 0) return map;
  try {
    const rows: any[] = await (prisma.kOTTicket as any).findMany({
      where: { id: { in: kotIds } },
      select: { id: true, billPrintedAt: true },
    });
    for (const r of rows) map.set(r.id, r.billPrintedAt ?? null);
  } catch { }
  return map;
}

async function loadOrderCustomerFields(
  orderIds: string[]
): Promise<Map<string, { customerName: string | null; customerPhone: string | null; billPrintedAt: Date | null }>> {
  const map = new Map<string, any>();
  if (orderIds.length === 0) return map;
  try {
    const rows: any[] = await (prisma.order as any).findMany({
      where: { id: { in: orderIds } },
      select: { id: true, customerName: true, customerPhone: true, billPrintedAt: true },
    });
    for (const r of rows) {
      map.set(r.id, {
        customerName: r.customerName ?? null,
        customerPhone: r.customerPhone ?? null,
        billPrintedAt: r.billPrintedAt ?? null,
      });
    }
  } catch { }
  return map;
}

function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  return [h, m, sec].map((n) => String(n).padStart(2, "0")).join(":");
}

// GET /kitchen/kot/history - the KOT report screen.
// GET /kitchen/kot is deliberately live-only (open statuses plus a recall
// grace window) and unpaginated, so history gets its own endpoint with a date
// range and a total count instead of widening the KDS board query.
router.get("/kot/history", requireAuth, requirePermission("kot.read", "kitchen.kds.view"), async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const { fromDate, toDate, orderType, page, limit } = req.query;

    const pageNum = Math.max(1, Number(page) || 1);
    const limitNum = Math.min(200, Math.max(1, Number(limit) || 20));

    const where: any = { outletId };
    if (fromDate || toDate) {
      const createdAt: any = {};
      if (fromDate) createdAt.gte = new Date(String(fromDate));
      if (toDate) createdAt.lte = new Date(String(toDate));
      where.createdAt = createdAt;
    }
    if (orderType) {
      const types = String(orderType)
        .split(",")
        .map((t) => t.trim().toUpperCase())
        .filter(Boolean);
      if (types.length === 1) where.order = { orderType: types[0] };
      else if (types.length > 1) where.order = { orderType: { in: types } };
    }

    const [tickets, total] = await Promise.all([
      prisma.kOTTicket.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (pageNum - 1) * limitNum,
        take: limitNum,
        include: {
          kotItems: { include: { menuItem: { select: { name: true } } } },
          station: { select: { name: true } },
          order: {
            select: {
              id: true,
              orderNumber: true,
              orderType: true,
              customerId: true,
              diningTable: { select: { id: true, tableNumber: true } },
            },
          },
        },
      }),
      prisma.kOTTicket.count({ where }),
    ]);

    const orderIds = Array.from(new Set(tickets.map((t) => t.orderId).filter(Boolean)));
    const customerIds = Array.from(
      new Set(tickets.map((t) => (t.order as any)?.customerId).filter((id: any): id is string => Boolean(id)))
    );

    const [kotPrinted, orderFields, customers] = await Promise.all([
      loadKotBillPrintedAt(tickets.map((t) => t.id)),
      loadOrderCustomerFields(orderIds),
      customerIds.length
        ? (prisma.customer as any)
          .findMany({
            where: { id: { in: customerIds } },
            select: { id: true, name: true, firstName: true, lastName: true, phone: true },
          })
          .catch(() => [])
        : Promise.resolve([]),
    ]);

    const customerMap = new Map<string, { name: string | null; phone: string | null }>();
    for (const c of customers as any[]) {
      customerMap.set(c.id, {
        name: c.name || [c.firstName, c.lastName].filter(Boolean).join(" ").trim() || null,
        phone: c.phone ?? null,
      });
    }

    const items = tickets.map((t) => {
      const ord: any = t.order || {};
      const fields = orderFields.get(t.orderId) || {};
      const customer = ord.customerId ? customerMap.get(ord.customerId) : undefined;
      const createdAt = t.createdAt;
      const servedAt = t.servedAt ?? null;
      const durationMs = servedAt ? servedAt.getTime() - createdAt.getTime() : null;

      return {
        kotId: t.id,
        ticketNumber: t.ticketNumber,
        orderId: t.orderId,
        orderNumber: ord.orderNumber ?? null,
        orderType: ord.orderType ?? null,
        tableNumber: (ord as any).table_number || ord.diningTable?.tableNumber || null,
        stationName: t.station?.name ?? null,
        customerName: (fields as any).customerName ?? customer?.name ?? null,
        customerPhone: (fields as any).customerPhone ?? customer?.phone ?? null,
        itemCount: t.kotItems.reduce((sum, ki) => sum + Number(ki.quantity || 0), 0),
        itemNames: t.kotItems.map((ki) => ki.menuItem?.name).filter(Boolean),
        status: t.status,
        billPrintedAt: kotPrinted.get(t.id) ?? (fields as any).billPrintedAt ?? null,
        servedAt,
        completeDurationSeconds: durationMs === null ? null : Math.max(0, Math.floor(durationMs / 1000)),
        completeDuration: durationMs === null ? null : formatDuration(durationMs),
        createdAt,
      };
    });

    res.status(200).json({ items, total, page: pageNum, limit: limitNum });
  } catch (err) {
    console.error("Error listing KOT history:", err);
    res.status(500).json({ error: "internal error" });
  }
});

router.post("/kot", requireAuth, requirePermission("order.create"), async (req: AuthedRequest, res) => {
  try {
    const repository = new PrismaKotRepository(prisma);
    const results = await createKot(req.body, repository);

    import("../websockets").then(({ broadcast }) => {
      broadcast(req.auth!.outletId, "kot.created", { results });
    });

    res.status(201).json(results);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "internal error" });
  }
});

router.patch("/kot/:kotTicketId/status", requireAuth, async (req: AuthedRequest, res) => {
  try {
    const { kotTicketId } = req.params;
    const { toStatus, reasonCode } = req.body;

    // Transitioning KOT status:
    // - Chefs / Kitchen staff / Admins with "kot.status.update", "order.create", or "kot.read" can update KOT status
    let permissionResult = await checkPermissionDirect(req.auth!.userId, req.auth!.outletId, "kot.status.update");
    if (!permissionResult.allowed) {
      permissionResult = await checkPermissionDirect(req.auth!.userId, req.auth!.outletId, "kot.read");
    }
    if (!permissionResult.allowed && (toStatus === "SERVED" || toStatus === "PREPARING" || toStatus === "READY")) {
      permissionResult = await checkPermissionDirect(req.auth!.userId, req.auth!.outletId, "order.create");
    }

    if (!permissionResult.allowed) {
      res.status(403).json({ error: permissionResult.reason });
      return;
    }

    const repository = new PrismaKotRepository(prisma);
    const result = await transitionKot(kotTicketId, toStatus, repository, req.auth!.userId, reasonCode);

    if (result.ok === false) {
      if (result.reason === "NOT_FOUND") {
        res.status(404).json({ error: "kot ticket not found" });
        return;
      }

      res.status(409).json({ error: "illegal transition", from: result.from, to: result.to });
      return;
    }

    // Cascade KOT status transition to parent Order
    const ticket = await prisma.kOTTicket.findUnique({
      where: { id: kotTicketId },
      include: { order: true },
    });

    if (ticket && ticket.orderId) {
      let orderTargetStatus: any = null;
      let stage = "QUEUED";

      if (result.newStatus === "PREPARING") {
        orderTargetStatus = "IN_PREPARATION";
        stage = "COOKING";
      } else if (result.newStatus === "READY") {
        orderTargetStatus = "READY";
        stage = "READY";
      } else if (result.newStatus === "SERVED") {
        const siblings = await prisma.kOTTicket.findMany({
          where: { orderId: ticket.orderId },
        });
        const remaining = siblings.filter(
          (k) => k.id !== kotTicketId && k.status !== "CANCELLED" && k.status !== "SERVED"
        );
        if (remaining.length === 0) {
          orderTargetStatus = ticket.order?.orderType === "DINE_IN" ? "SERVED" : "HANDED_OVER";
          stage = "SERVED";
        } else {
          orderTargetStatus = null;
          if (remaining.some((k) => k.status === "READY")) stage = "FOOD_READY";
          else if (remaining.some((k) => k.status === "PREPARING" || k.status === "COOKING" || k.status === "IN_PREPARATION")) stage = "COOKING";
          else stage = "QUEUED";
        }
      }

      if (orderTargetStatus) {
        await transitionOrder(ticket.orderId, orderTargetStatus, orderRepo, req.auth!.userId).catch((err) => {
          console.error("KOT cascade transitionOrder failed:", err);
        });
      }

      import("../websockets").then(({ broadcast }) => {
        broadcast(req.auth!.outletId, "kot.status_updated", { kotTicketId, status: result.newStatus });
        broadcast(req.auth!.outletId, "order.status_updated", {
          orderId: ticket.orderId,
          tableId: ticket.order?.diningTableId,
          orderStatus: orderTargetStatus || ticket.order?.status,
          kotStatus: result.newStatus,
          stage,
        });
        broadcast(req.auth!.outletId, "table.status_updated", {
          tableId: ticket.order?.diningTableId,
          orderId: ticket.orderId,
          stage,
        });
      });
    }

    res.status(200).json({ status: result.newStatus });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "internal error" });
  }
});

router.post("/kot/:kotTicketId/recall", requireAuth, requirePermission("kot.status.update", "kitchen.kot.status"), async (req: AuthedRequest, res) => {
  try {
    const { kotTicketId } = req.params;
    const repository = new PrismaKotRepository(prisma);
    const result = await recallKot(kotTicketId, req.auth!.userId, repository);

    if (!result.ok) {
      const status = result.reason === "NOT_FOUND" ? 404 : 409;
      res.status(status).json({ error: result.reason });
      return;
    }

    import("../websockets").then(({ broadcast }) => {
      broadcast(req.auth!.outletId, "kot.status_updated", { kotTicketId, status: "READY" });
    });

    res.status(200).json({ status: "READY" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "internal error" });
  }
});

router.post("/kot/:kotTicketId/print", requireAuth, requirePermission("kot.read", "kitchen.kds.view"), async (req: AuthedRequest, res) => {
  try {
    const { kotTicketId } = req.params;
    const ticket = await prisma.kOTTicket.findUnique({
      where: { id: kotTicketId },
      include: {
        station: true,
        kotItems: { include: { menuItem: { select: { name: true } } } },
        order: { select: { orderNumber: true, orderType: true, diningTable: { select: { tableNumber: true } } } },
      },
    });

    if (!ticket) {
      res.status(404).json({ error: "kot ticket not found" });
      return;
    }

    let networkPrinted = false;
    if (ticket.station?.printerIp) {
      try {
        const { printKotTicket } = await import("@kapmeta/kitchen/src/printer-service");
        const lines = ticket.kotItems.map((ki) => ({
          menuItemId: ki.menuItem?.name || ki.menuItemId,
          quantity: ki.quantity,
          notes: ki.notes || undefined,
          course: ki.course || undefined,
          orderItemId: ki.orderItemId || undefined,
        }));
        printKotTicket(ticket.station.printerIp, ticket.ticketNumber, lines as any).catch((e) => {
          console.error(`[kitchen] Failed to print KOT ticket ${ticket.ticketNumber} to ${ticket.station?.printerIp}:`, e);
        });
        networkPrinted = true;
      } catch (err) {
        console.error("[kitchen] Printer service import failed:", err);
      }
    }

    // Record print timestamp
    await prisma.kOTTicket.update({
      where: { id: kotTicketId },
      data: { billPrintedAt: new Date() },
    }).catch(() => { });

    res.status(200).json({
      ok: true,
      ticketNumber: ticket.ticketNumber,
      networkPrinted,
      printerIp: ticket.station?.printerIp || null,
      printedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error("Error printing KOT ticket:", err);
    res.status(500).json({ error: "internal error" });
  }
});

// Avg prep time (QUEUED -> READY) per station over a selectable window, for
// the manager-facing kitchen throughput view. ?range=24h|7d|30d (default 24h).
const RANGE_MS: Record<string, number> = {
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
};

function toMinutes(ms: number) {
  return Math.round((ms / 60000) * 10) / 10;
}

// p=0.5 for median, p=0.9 for p90. Durations must be pre-sorted ascending.
function percentile(sortedMs: number[], p: number) {
  if (sortedMs.length === 0) return 0;
  const idx = Math.min(sortedMs.length - 1, Math.floor(p * sortedMs.length));
  return sortedMs[idx];
}

async function computeAggregate(outletId: string, since: Date, until: Date) {
  const tickets = await prisma.kOTTicket.findMany({
    where: { outletId, createdAt: { gt: since, lte: until } },
    include: { statusHistory: true },
  });
  const durations: number[] = [];
  for (const t of tickets) {
    const queuedAt = t.statusHistory.find((h) => h.status === "QUEUED")?.createdAt;
    const readyAt = t.statusHistory.find((h) => h.status === "READY")?.createdAt;
    if (!queuedAt || !readyAt) continue;
    durations.push(readyAt.getTime() - queuedAt.getTime());
  }
  if (durations.length === 0) return null;
  return durations.reduce((a, b) => a + b, 0) / durations.length;
}

router.get("/analytics", requireAuth, requirePermission("report.read"), async (req: AuthedRequest, res) => {
  try {
    const range = typeof req.query.range === "string" && RANGE_MS[req.query.range] ? req.query.range : "24h";
    const stationFilter = typeof req.query.stationId === "string" ? req.query.stationId : null;
    const rangeMs = RANGE_MS[range];
    const now = new Date();
    const since = new Date(now.getTime() - rangeMs);
    const outletId = req.auth!.outletId;

    const tickets = await prisma.kOTTicket.findMany({
      where: {
        outletId,
        createdAt: { gt: since },
        ...(stationFilter ? { stationId: stationFilter } : {}),
      },
      include: {
        statusHistory: true,
        station: { select: { name: true, slaWarningSeconds: true, slaBreachSeconds: true } },
        kotItems: { include: { menuItem: { select: { name: true } } } },
      },
    });

    const byStation = new Map<
      string,
      { name: string; durations: number[]; slaWarningSeconds: number; slaBreachSeconds: number }
    >();
    const byItem = new Map<string, { name: string; durations: number[] }>();
    // Trend buckets so a slow patch (e.g. a rush) shows up instead of getting
    // smoothed into the range average. Hourly for 24h; daily for 7d/30d,
    // otherwise a 30-day window would render 720 unreadable bars.
    const bucketMs = range === "24h" ? 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
    const byBucket = new Map<string, { totalMs: number; count: number }>();

    for (const t of tickets) {
      const queuedAt = t.statusHistory.find((h) => h.status === "QUEUED")?.createdAt ?? t.createdAt;
      const readyAt = t.statusHistory.find((h) => h.status === "READY" || h.status === "SERVED")?.createdAt ?? (t.servedAt || (t.status === "READY" ? t.updatedAt : null));
      if (!queuedAt || !readyAt) continue;
      const durationMs = readyAt.getTime() - queuedAt.getTime();

      const stationKey = t.stationId ?? "unassigned";
      const stationEntry = byStation.get(stationKey) ?? {
        name: t.station?.name ?? "Unassigned",
        durations: [] as number[],
        slaWarningSeconds: t.station?.slaWarningSeconds ?? 600,
        slaBreachSeconds: t.station?.slaBreachSeconds ?? 900,
      };
      stationEntry.durations.push(durationMs);
      byStation.set(stationKey, stationEntry);

      for (const ki of t.kotItems) {
        const itemEntry = byItem.get(ki.menuItemId) ?? { name: ki.menuItem!.name, durations: [] as number[] };
        itemEntry.durations.push(durationMs);
        byItem.set(ki.menuItemId, itemEntry);
      }

      const bucketKey = new Date(Math.floor(queuedAt.getTime() / bucketMs) * bucketMs).toISOString();
      const bucketEntry = byBucket.get(bucketKey) ?? { totalMs: 0, count: 0 };
      bucketEntry.totalMs += durationMs;
      bucketEntry.count += 1;
      byBucket.set(bucketKey, bucketEntry);
    }

    // Enhancement: median + p90 alongside the mean. A single slow outlier
    // ticket (e.g. a kitchen hold) drags the mean hard; median/p90 tell a
    // manager whether that's the norm or a one-off.
    const stations = Array.from(byStation.entries()).map(([stationId, v]) => {
      const sorted = [...v.durations].sort((a, b) => a - b);
      return {
        stationId,
        stationName: v.name,
        ticketCount: v.durations.length,
        avgPrepMinutes: toMinutes(v.durations.reduce((a, b) => a + b, 0) / v.durations.length),
        medianPrepMinutes: toMinutes(percentile(sorted, 0.5)),
        p90PrepMinutes: toMinutes(percentile(sorted, 0.9)),
        slaWarningMinutes: toMinutes(v.slaWarningSeconds * 1000),
        slaBreachMinutes: toMinutes(v.slaBreachSeconds * 1000),
      };
    });

    const items = Array.from(byItem.entries())
      .map(([menuItemId, v]) => {
        const sorted = [...v.durations].sort((a, b) => a - b);
        return {
          menuItemId,
          itemName: v.name,
          ticketCount: v.durations.length,
          avgPrepMinutes: toMinutes(v.durations.reduce((a, b) => a + b, 0) / v.durations.length),
          medianPrepMinutes: toMinutes(percentile(sorted, 0.5)),
          p90PrepMinutes: toMinutes(percentile(sorted, 0.9)),
        };
      })
      .sort((a, b) => b.avgPrepMinutes - a.avgPrepMinutes)
      .slice(0, 10);

    const trend = Array.from(byBucket.entries())
      .map(([bucket, v]) => ({
        bucket,
        ticketCount: v.count,
        avgPrepMinutes: toMinutes(v.totalMs / v.count),
      }))
      .sort((a, b) => a.bucket.localeCompare(b.bucket));

    // Enhancement: prior-period comparison — same-length window immediately
    // before `since`, so the UI can show "improving" / "worsening" instead
    // of a number with no reference point.
    const overallAvgMs = tickets.length
      ? (() => {
        const all: number[] = [];
        for (const t of tickets) {
          const q = t.statusHistory.find((h) => h.status === "QUEUED")?.createdAt;
          const r = t.statusHistory.find((h) => h.status === "READY")?.createdAt;
          if (q && r) all.push(r.getTime() - q.getTime());
        }
        return all.length ? all.reduce((a, b) => a + b, 0) / all.length : null;
      })()
      : null;
    const previousSince = new Date(since.getTime() - rangeMs);
    const previousAvgMs = await computeAggregate(outletId, previousSince, since);
    const comparison =
      overallAvgMs !== null && previousAvgMs !== null
        ? {
          currentAvgMinutes: toMinutes(overallAvgMs),
          previousAvgMinutes: toMinutes(previousAvgMs),
          deltaPercent: Math.round(((overallAvgMs - previousAvgMs) / previousAvgMs) * 1000) / 10,
        }
        : null;

    // Enhancement: tickets still cooking right now that are already past
    // their station's SLA warning — the "what needs attention this second"
    // view, not just a historical average.
    const liveTickets = await prisma.kOTTicket.findMany({
      where: { outletId, status: { in: ["QUEUED", "PREPARING"] } },
      include: {
        statusHistory: true,
        station: { select: { name: true, slaWarningSeconds: true, slaBreachSeconds: true } },
        order: { select: { orderNumber: true } },
      },
    });
    const atRisk = liveTickets
      .map((t) => {
        const queuedAt = t.statusHistory.find((h) => h.status === "QUEUED")?.createdAt ?? t.createdAt;
        const elapsedMs = now.getTime() - queuedAt.getTime();
        const warnSec = t.station?.slaWarningSeconds ?? 600;
        const breachSec = t.station?.slaBreachSeconds ?? 900;
        return {
          kotTicketId: t.id,
          ticketNumber: t.ticketNumber,
          orderNumber: t.order?.orderNumber ?? null,
          stationName: t.station?.name ?? "Unassigned",
          elapsedMinutes: toMinutes(elapsedMs),
          status: t.status,
          severity: elapsedMs >= breachSec * 1000 ? "BREACH" : elapsedMs >= warnSec * 1000 ? "WARNING" : "OK",
        };
      })
      .filter((t) => t.severity !== "OK")
      .sort((a, b) => b.elapsedMinutes - a.elapsedMinutes);

    res.status(200).json({
      range,
      granularity: range === "24h" ? "hour" : "day",
      stationFilter,
      stations,
      items,
      trend,
      comparison,
      atRisk,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "internal error" });
  }
});

export const kitchenRouter = router;

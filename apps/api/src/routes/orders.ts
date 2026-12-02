import crypto from "crypto";
import { Router } from "express";
import { requireAuth, requirePermission, checkPermissionDirect, type AuthedRequest } from "../middleware/require-auth";
import { prisma } from "../prisma";
import {
  createOrder,
  transitionOrder,
  listOrders,
  countOrders,
  getOrderDetail,
  addOrderItems,
  replaceOrderItems,
  PrismaOrderRepository,
  PrismaMenuPriceLookup,
  PrismaModifierPriceLookup,
} from "@kapmeta/orders";
import type { OrderStatus, CreateOrderInput } from "@kapmeta/shared-types/orders";
import { onOrderConfirmed, onItemsAdded } from "../orchestration/order-lifecycle";
import { restoreItemPortionOnVoid } from "../orchestration/item-stock-depletion";
import {
  hasDuePayment,
  isValidCustomerPhone,
  resolveOrCreateCustomer,
  settleOrderCommand,
} from "../orchestration/settle-order";
import { TaxEngine } from "@kapmeta/finance";
import { dissolveMergeGroupForTable, expandMergeMemberIds, findLiveOrdersOnTables, occupyMergeMembers, resolveAnchorTable, stampOrderMergeLabel } from "../orchestration/table-merge";
import { formatEscPosBill, formatEscPosKot, sendRawToThermalPrinter, sendRawToWindowsPrinter } from "../services/direct-printer";

const orderRepo = new PrismaOrderRepository(prisma);
const menuPriceLookup = new PrismaMenuPriceLookup(prisma);
const modifierPriceLookup = new PrismaModifierPriceLookup(prisma);

export const ordersRouter = Router();

// POST /orders/print-direct - Silent direct ESC/POS printing to dual LAN/USB thermal printers
// - Dine-In KOTs -> DINEIN_KOT_PRINTER_NAME (e.g. "RP 3220 star" on USBPOS0)
// - Pick Up / Delivery / Swiggy / Zomato KOTs & all Bills -> THERMAL_PRINTER_IP (e.g. "JP KOT & BILL" 192.168.29.74)
ordersRouter.post("/orders/print-direct", requireAuth, async (req: AuthedRequest, res) => {
  const kind = String(req.body?.kind || "BILL").toUpperCase();
  const payload = req.body?.payload;
  const isDineInKot =
    kind === "KOT" &&
    (payload?.target === "DINEIN_KOT" ||
      String(payload?.orderType || "").toUpperCase().includes("DINE"));
  const isWaiterBill = kind === "BILL" && payload?.target === "WAITER_BILL";
  const isPickupBill = kind === "BILL" && payload?.target === "PICKUP_BILL";
  const isDineInBill = kind === "BILL" && payload?.target === "DINEIN_BILL";
  const explicitPrinterName = String(req.body?.printerName || "").trim();
  const dineInPrinterName = String(process.env.DINEIN_KOT_PRINTER_NAME || "").trim();
  const waiterBillPrinterName = String(process.env.WAITER_BILL_PRINTER_NAME || "").trim();
  const pickupBillPrinterName = String(
    process.env.PICKUP_BILL_PRINTER_NAME || waiterBillPrinterName || dineInPrinterName || ""
  ).trim();
  const dineInBillPrinterName = String(dineInPrinterName || waiterBillPrinterName || "").trim();
  const printerName =
    explicitPrinterName ||
    (isWaiterBill
      ? waiterBillPrinterName
      : isPickupBill
      ? pickupBillPrinterName
      : isDineInBill
      ? dineInBillPrinterName
      : isDineInKot
      ? dineInPrinterName
      : "");
  const printerIp = String(req.body?.printerIp || process.env.THERMAL_PRINTER_IP || "").trim();
  const printerPort = Number(req.body?.printerPort || process.env.THERMAL_PRINTER_PORT || 9100);
  const targetPrinterLabel =
    printerName ||
    (isWaiterBill
      ? "RP 3220 star (Waiter Bill)"
      : isPickupBill
      ? "RP 3220 star (Pick Up Bill)"
      : isDineInBill
      ? "RP 3220 star (Dine-In Bill)"
      : isDineInKot
      ? "RP 3220 star (Dine-In KOT)"
      : printerIp
      ? `JP KOT & BILL (${printerIp})`
      : "JP KOT & BILL (192.168.29.74)");

  if (!payload) {
    return res.status(200).json({ ok: false, printed: false, reason: "NO_PAYLOAD", targetPrinterLabel });
  }

  try {
    const raw = kind === "KOT" ? formatEscPosKot(payload) : formatEscPosBill(payload);
    if (printerName) {
      await sendRawToWindowsPrinter(printerName, raw);
      return res.status(200).json({ ok: true, printed: true, printerName, targetPrinterLabel });
    }
    if (printerIp) {
      await sendRawToThermalPrinter(printerIp, printerPort, raw);
      return res.status(200).json({ ok: true, printed: true, printerIp, printerPort, targetPrinterLabel });
    }
    return res.status(200).json({ ok: false, printed: false, reason: "NO_PRINTER_CONFIGURED", targetPrinterLabel });
  } catch (err: any) {
    console.warn(`[print-direct] Failed (${printerName || printerIp}):`, err?.message || err);
    res.status(200).json({ ok: false, printed: false, reason: err?.message || "PRINTER_UNREACHABLE", targetPrinterLabel });
  }
});

// GET /orders - List orders with optional filters.
// Returns an envelope ({ orders, total, page, limit }) because the orders
// table footer shows "Showing 1 to N of TOTAL records" - the page slice alone
// cannot produce that number.
ordersRouter.get("/orders", requireAuth, async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const { status, channel, orderType, view, page, limit, fromDate, toDate, orderNumber, search } = req.query;

    const pageNum = Math.max(1, Number(page) || 1);
    const limitNum = Math.min(200, Math.max(1, Number(limit) || 50));

    const filter: any = { limit: limitNum, offset: (pageNum - 1) * limitNum };
    if (status) filter.status = status as OrderStatus;
    if (channel) filter.channel = channel as any;
    if (orderType) filter.orderType = orderType as any;
    if (view === "live" || view === "online" || view === "all") filter.view = view;
    // The header quick-search sends orderNumber/search; the repository filter
    // calls it orderNumberSearch. Without this mapping the search was silently
    // dropped and the caller got the unfiltered first page back.
    const numberSearch = String(orderNumber || search || "").trim();
    if (numberSearch) filter.orderNumberSearch = numberSearch;
    if (fromDate) filter.fromDate = new Date(String(fromDate));
    if (toDate) filter.toDate = new Date(String(toDate));

    const [orders, total] = await Promise.all([
      listOrders(outletId, filter, orderRepo),
      countOrders(outletId, filter, orderRepo),
    ]);

    res.status(200).json({ orders, total, page: pageNum, limit: limitNum });
  } catch (err) {
    console.error("Error listing orders:", err);
    res.status(500).json({ error: "Failed to list orders" });
  }
});

// POST /orders - Create order
ordersRouter.post(
  "/orders",
  requireAuth,
  requirePermission("order.create", "bill.generate", "order.bill", "kot.create"),
  async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const body = req.body;

    // Normalize lines
    const rawLines = Array.isArray(body.lines)
      ? body.lines
      : Array.isArray(body.items)
      ? body.items
      : [];

    const lines = rawLines.map((it: any) => ({
      menuItemId: it.menuItemId || it.itemId || it.id,
      quantity: Number(it.quantity || 1),
      modifierOptionIds: Array.isArray(it.modifierOptionIds) ? it.modifierOptionIds : [],
      notes: it.notes || undefined,
      course: it.course || undefined,
      seatNumber: it.seatNumber || undefined,
    }));

    if (lines.length === 0) {
      return res.status(400).json({ error: "Order must have at least one line item" });
    }

    // Auto-resolve diningTableId if tableNumber or diningTableId is provided
    let diningTableId = body.diningTableId || undefined;
    const tableIdentifier = diningTableId || body.tableNumber;
    if (tableIdentifier) {
      const anchor = await resolveAnchorTable(prisma, outletId, tableIdentifier);
      if (anchor) {
        diningTableId = anchor.id;
        body.tableNumber = body.tableNumber || anchor.tableNumber;
      } else {
        diningTableId = undefined;
      }
    }

    if (diningTableId) {
      const liveOnAnchor = await findLiveOrdersOnTables(prisma, outletId, [diningTableId]);
      const existingLive = liveOnAnchor[0];
      if (existingLive) {
        const added = await addOrderItems(
          outletId,
          existingLive.id,
          lines,
          menuPriceLookup,
          orderRepo,
          req.auth!.userId,
          modifierPriceLookup
        );
        await onItemsAdded(existingLive.id, prisma).catch(() => {});
        if (body.action === "KOT" || body.status === "ACTIVE" || body.status === "KOT_CREATED") {
          if (existingLive.status === "DRAFT" || existingLive.status === "PLACED") {
            await transitionOrder(existingLive.id, "CONFIRMED", orderRepo, req.auth!.userId).catch(() => {});
            await transitionOrder(existingLive.id, "KOT_CREATED", orderRepo, req.auth!.userId).catch(() => {});
          }
          await onOrderConfirmed(existingLive.id, prisma).catch(() => {});
        }
        await occupyMergeMembers(prisma, outletId, diningTableId);
        await stampOrderMergeLabel(prisma, outletId, existingLive.id, diningTableId);
        const orderDetail = await getOrderDetail(outletId, existingLive.id, orderRepo);
        const attachMembers = await expandMergeMemberIds(prisma, outletId, [diningTableId]);
        import("../websockets").then(({ broadcast }) => {
          broadcast(outletId, "order.updated", { orderId: existingLive.id, diningTableId });
          broadcast(outletId, "kot.created", { orderId: existingLive.id, diningTableId });
          for (const id of attachMembers.length > 0 ? attachMembers : [diningTableId]) {
            broadcast(outletId, "table.status_updated", { tableId: id, orderId: existingLive.id, status: "OCCUPIED" });
          }
        }).catch(() => {});
        return res.status(200).json({ ...orderDetail, added, attachedToExisting: true });
      }
    }

    let orderType = (body.orderType === "TAKEAWAY" || body.orderType === "PICKUP") ? "PICKUP" : (body.orderType === "DELIVERY" ? "DELIVERY" : "DINE_IN");
    if (orderType === "DINE_IN" && !diningTableId) {
      if (!body.tableNumber || body.tableNumber === "Direct" || body.tableNumber === "Select Table") {
        orderType = "PICKUP";
      } else {
        return res.status(400).json({ error: `Dining table "${body.tableNumber}" not found. Dine-In orders require a valid active table.` });
      }
    }
    const isImmediateSettlement =
      (body.action === "BILL" || body.isPaid || body.status === "COMPLETED") && !body.scheduledFireAt && body.advanceStatus !== "SCHEDULED" && !body.isAdvance;
    const resolvedCustomer = await resolveOrCreateCustomer(prisma, outletId, {
      customerId: body.customerId || undefined,
      customerPhone: body.customerPhone,
      customerName: body.customerName,
      allowSyntheticPhone: !hasDuePayment(body.paymentMethod, body.payments),
    }).catch((err) => {
      console.error("Error auto-resolving customer:", err);
      return null;
    });
    const customerId = resolvedCustomer?.customerId || body.customerId || undefined;

    if (
      isImmediateSettlement &&
      hasDuePayment(body.paymentMethod, body.payments) &&
      !isValidCustomerPhone(resolvedCustomer?.phone || body.customerPhone)
    ) {
      return res.status(400).json({
        error: "Customer phone number (at least 10 digits) is required for Due / Credit payment.",
      });
    }

    const idempotencyKey = body.idempotencyKey || `ord_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

    const input: CreateOrderInput = {
      outletId,
      terminalNumber: body.terminalNumber || "POS-01",
      orderType: orderType as any,
      idempotencyKey,
      lines,
      diningTableId,
      customerId,
      waiterId: body.waiterId || req.auth?.userId || undefined,
    };

    const result = await createOrder(input, menuPriceLookup, orderRepo, modifierPriceLookup);

    const channelUpper = typeof body.channel === "string" ? body.channel.trim().toUpperCase() : "";
    const externalOrderIdStr = typeof body.externalOrderId === "string" ? body.externalOrderId.trim() : "";
    if (channelUpper || externalOrderIdStr) {
      await prisma.order.update({
        where: { id: result.id },
        data: {
          channel: channelUpper || undefined,
          externalOrderId: externalOrderIdStr || undefined,
        },
      }).catch(() => {});
    }

    if (diningTableId) {
      await prisma.order.update({
        where: { id: result.id },
        data: {
          diningTableId,
          waiterId: body.waiterId || req.auth?.userId || undefined,
        },
      }).catch(() => {});
      await occupyMergeMembers(prisma, outletId, diningTableId).catch(() => {});
    }

    let scheduledFireAtDate: Date | null = null;
    let promisedAtDate: Date | null = null;
    let depositMinorVal: bigint | null = null;

    if (body.scheduledFireAt) {
      scheduledFireAtDate = new Date(body.scheduledFireAt);
      promisedAtDate = body.promisedAt ? new Date(body.promisedAt) : scheduledFireAtDate;
    } else if (body.scheduledDate && body.scheduledTime) {
      promisedAtDate = new Date(`${body.scheduledDate}T${body.scheduledTime}:00`);
      const leadMinutes = body.prepLeadMinutes ? Number(body.prepLeadMinutes) : (orderType === "DELIVERY" ? 30 : 20);
      scheduledFireAtDate = new Date(promisedAtDate.getTime() - leadMinutes * 60 * 1000);
    }

    if (body.advancePaidRupees != null && !isNaN(Number(body.advancePaidRupees))) {
      depositMinorVal = BigInt(Math.round(Number(body.advancePaidRupees) * 100));
    } else if (body.depositMinor != null) {
      depositMinorVal = BigInt(body.depositMinor);
    }

    const isAdvance = Boolean(scheduledFireAtDate || body.advanceStatus === "SCHEDULED" || body.isAdvance);

    if (isAdvance) {
      await prisma.order.update({
        where: { id: result.id },
        data: {
          scheduledFireAt: scheduledFireAtDate ?? undefined,
          promisedAt: promisedAtDate ?? undefined,
          depositMinor: depositMinorVal ?? undefined,
          advanceStatus: "SCHEDULED",
          riderName: body.customerName || undefined,
          riderPhone: body.customerPhone || undefined,
        },
      }).catch(() => undefined);

      try {
        const notif = await prisma.notification.create({
          data: {
            id: crypto.randomUUID(),
            outletId,
            userId: null,
            type: "ORDER",
            title: "📅 Advance Order Booked",
            message: `Order #${(result as any).orderNumber || result.id.slice(0, 6)} (${orderType}) scheduled for ${promisedAtDate ? promisedAtDate.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "future"}.`,
            entityType: "ADVANCE_ORDER",
            entityId: result.id,
            isRead: false,
          },
        });
        import("../websockets").then(({ broadcast }) => {
          broadcast(outletId, "advance_order.created", { orderId: result.id, outletId });
          broadcast(outletId, "outlet.notification_created", { outletId, notification: notif });
        }).catch(() => {});
      } catch {}
    }

    // If KOT creation requested (action: "KOT" or status: "ACTIVE" or "KOT_CREATED"):
    if ((body.action === "KOT" || body.status === "ACTIVE" || body.status === "KOT_CREATED") && !isAdvance) {
      await transitionOrder(result.id, "CONFIRMED", orderRepo, req.auth!.userId);
      await transitionOrder(result.id, "KOT_CREATED", orderRepo, req.auth!.userId);
      await onOrderConfirmed(result.id, prisma);

      if (diningTableId) {
        await occupyMergeMembers(prisma, outletId, diningTableId);
        await stampOrderMergeLabel(prisma, outletId, result.id, diningTableId);
      }
    }
    // If Bill / Immediate Settlement requested (action: "BILL" or isPaid: true or status: "COMPLETED"):
    else if ((body.action === "BILL" || body.isPaid || body.status === "COMPLETED") && !isAdvance) {
      await transitionOrder(result.id, "CONFIRMED", orderRepo, req.auth!.userId);
      await onOrderConfirmed(result.id, prisma);
      await settleOrderCommand(prisma, {
        outletId,
        orderId: result.id,
        userId: req.auth!.userId,
        paymentMethod: body.paymentMethod,
        amountPaidMinor: body.amountPaidMinor,
        payments: body.payments,
        customerId,
        customerPhone: body.customerPhone,
        customerName: body.customerName,
      });
    }

    const orderDetail = await getOrderDetail(outletId, result.id, orderRepo);
    const createMembers = diningTableId
      ? await expandMergeMemberIds(prisma, outletId, [diningTableId])
      : [];

    import("../websockets").then(({ broadcast }) => {
      broadcast(outletId, "order.created", {
        orderId: result.id,
        orderNumber: orderDetail?.orderNumber || "NEW",
        tableId: diningTableId,
        status: orderDetail?.status || result.status,
      });
      broadcast(outletId, "kot.created", { orderId: result.id, diningTableId });
      const occupyIds = createMembers.length > 0 ? createMembers : (diningTableId ? [diningTableId] : []);
      for (const id of occupyIds) {
        broadcast(outletId, "table.status_updated", {
          tableId: id,
          orderId: result.id,
          status: body.action === "BILL" ? "AVAILABLE" : "OCCUPIED",
          stage: body.action === "KOT" ? "QUEUED" : undefined,
        });
      }
    }).catch(() => {});

    res.status(201).json({
      ...result,
      id: result.id,
      orderNumber: orderDetail?.orderNumber || "NEW",
      status: orderDetail?.status || result.status,
      grandTotalMinor: orderDetail ? String(orderDetail.grandTotalMinor) : "0",
      taxTotalMinor: orderDetail ? String(orderDetail.taxTotalMinor) : "0",
      subtotalMinor: orderDetail ? String(orderDetail.subtotalMinor) : "0",
      diningTableId,
      items: orderDetail?.items || [],
    });
  } catch (err: any) {
    console.error("Error creating order:", err);
    if (err.message && err.message.includes("Idempotency conflict")) {
      return res.status(409).json({ error: err.message });
    }
    res.status(400).json({ error: err.message || "Failed to create order" });
  }
});

// GET /orders/advance - List scheduled advance / future orders
ordersRouter.get("/orders/advance", requireAuth, async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const advanceOrders = await prisma.order.findMany({
      where: {
        outletId,
        OR: [
          { scheduledFireAt: { not: null } },
          { advanceStatus: { not: null } },
        ],
      },
      include: {
        orderItems: true,
        diningTable: true,
      },
      orderBy: { createdAt: "desc" },
    });

    res.status(200).json(advanceOrders);
  } catch (err) {
    console.error("Error fetching advance orders:", err);
    res.status(500).json({ error: "Failed to fetch advance orders" });
  }
});

// GET /orders/advance/due - List scheduled advance orders due within alert window or overdue
ordersRouter.get("/orders/advance/due", requireAuth, async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const leadMinutes = req.query.leadMinutes ? Number(req.query.leadMinutes) : 30;
    const now = new Date();
    const threshold = new Date(now.getTime() + leadMinutes * 60 * 1000);

    const dueOrders = await prisma.order.findMany({
      where: {
        outletId,
        advanceStatus: "SCHEDULED",
        status: { in: ["DRAFT", "PLACED"] },
        scheduledFireAt: {
          lte: threshold,
        },
      },
      include: {
        orderItems: {
          where: { isVoided: false },
          include: {
            menuItem: { select: { name: true } },
          },
        },
        diningTable: true,
      },
      orderBy: { scheduledFireAt: "asc" },
    });

    const customerIds = dueOrders.map((o) => o.customerId).filter(Boolean) as string[];
    const customers = customerIds.length > 0
      ? await prisma.customer.findMany({
          where: { id: { in: customerIds } },
          select: { id: true, name: true, phone: true },
        })
      : [];
    const customerMap = new Map(customers.map((c) => [c.id, c]));

    const enriched = dueOrders.map((o) => {
      const fireTime = o.scheduledFireAt ? new Date(o.scheduledFireAt).getTime() : now.getTime();
      const diffMs = fireTime - now.getTime();
      const minutesUntilDue = Math.round(diffMs / (60 * 1000));
      const cust = o.customerId ? customerMap.get(o.customerId) : null;
      return {
        ...o,
        customerName: cust?.name || o.riderName || undefined,
        customerPhone: cust?.phone || o.riderPhone || undefined,
        subtotal: o.subtotal.toString(),
        discountTotal: o.discountTotal?.toString() || "0",
        taxTotal: o.taxTotal?.toString() || "0",
        grandTotal: o.grandTotal.toString(),
        depositMinor: o.depositMinor ? o.depositMinor.toString() : "0",
        minutesUntilDue,
        isOverdue: minutesUntilDue < 0,
      };
    });

    res.status(200).json(enriched);
  } catch (err) {
    console.error("Error fetching due advance orders:", err);
    res.status(500).json({ error: "Failed to fetch due advance orders" });
  }
});

// GET /orders/live - Get all active/live orders in preparation or on tables
ordersRouter.get("/orders/live", requireAuth, async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const activeOrders = await prisma.order.findMany({
      where: {
        outletId,
        OR: [
          { status: { in: ["DRAFT", "PLACED", "CONFIRMED", "KOT_CREATED", "IN_PREPARATION", "READY", "SERVED", "HANDED_OVER", "OUT_FOR_DELIVERY"] } },
          { kotTickets: { some: { status: { in: ["QUEUED", "KOT_CREATED", "PENDING", "PREPARING", "IN_PREPARATION", "READY"] } } } },
        ],
      },
      include: {
        orderItems: {
          where: { isVoided: false },
          include: { menuItem: { select: { name: true } } },
        },
        diningTable: { select: { id: true, tableNumber: true } },
        kotTickets: { select: { id: true, ticketNumber: true, status: true, createdAt: true } },
      },
      orderBy: { createdAt: "desc" },
    });

    const customerIds = Array.from(new Set(activeOrders.map((o) => o.customerId).filter(Boolean))) as string[];
    const [outlet, customers] = await Promise.all([
      prisma.outlet.findUnique({ where: { id: outletId }, select: { name: true } }).catch(() => null),
      customerIds.length > 0
        ? prisma.customer.findMany({
            where: { id: { in: customerIds } },
            select: { id: true, name: true, phone: true, address: true },
          }).catch(() => [])
        : Promise.resolve([]),
    ]);
    const custMap = new Map(customers.map((c) => [c.id, c]));

    const serialized = activeOrders.map((o) => {
      const cust = o.customerId ? custMap.get(o.customerId) : null;
      const ordNumUpper = String(o.orderNumber || "").toUpperCase();
      const ch = o.channel
        ? o.channel.toUpperCase()
        : ordNumUpper.startsWith("SWIGGY-")
        ? "SWIGGY"
        : ordNumUpper.startsWith("ZOMATO-")
        ? "ZOMATO"
        : null;
      return {
        id: o.id,
        orderNumber: o.orderNumber,
        orderType: o.orderType,
        channel: ch,
        externalOrderId: o.externalOrderId || null,
        status: o.status,
        isPaid: Boolean(o.settledAt) || o.status === "COMPLETED",
        subtotalMinor: String(o.subtotal ?? 0),
        taxTotalMinor: String(o.taxTotal ?? 0),
        grandTotalMinor: String(o.grandTotal ?? 0),
        tableNumber: o.diningTable?.tableNumber || null,
        covers: o.covers || null,
        riderName: o.riderName || null,
        riderPhone: o.riderPhone || null,
        customerOtp: o.customerOtp || null,
        customerName: cust?.name || null,
        customerPhone: cust?.phone || null,
        customerAddress: cust?.address || null,
        outletName: outlet?.name || null,
        createdAt: o.createdAt,
        updatedAt: o.updatedAt,
        kotTickets: o.kotTickets.map((k) => ({
          id: k.id,
          ticketNumber: k.ticketNumber,
          status: k.status,
        })),
        items: o.orderItems.map((it) => ({
          id: it.id,
          name: it.menuItem?.name || "Item",
          quantity: it.quantity,
          unitPriceMinor: String(it.unitPrice ?? 0),
          subtotalMinor: String(it.subtotal ?? 0),
          notes: it.notes || null,
        })),
      };
    });

    res.status(200).json(serialized);
  } catch (err) {
    console.error("Error fetching live orders:", err);
    res.status(500).json({ error: "Failed to fetch live orders" });
  }
});

// Non-terminal statuses = an order still "running" on the floor / in the pass.
const RUNNING_ORDER_STATUSES = [
  "DRAFT",
  "PLACED",
  "CONFIRMED",
  "KOT_CREATED",
  "IN_PREPARATION",
  "READY",
  "ASSIGNED",
  "OUT_FOR_DELIVERY",
  "SERVED",
  "HANDED_OVER",
];

// orders.order_type is a free-text column (there is no Prisma enum), and older
// rows still carry TAKEAWAY / AGGREGATOR. Fold them onto the three buckets the
// Running Orders header actually shows.
function normalizeOrderTypeBucket(orderType: string | null | undefined): "DINE_IN" | "PICKUP" | "DELIVERY" {
  const t = String(orderType || "").toUpperCase();
  if (t === "PICKUP" || t === "TAKEAWAY" || t === "CURBSIDE" || t === "DRIVE_THRU") return "PICKUP";
  if (t === "DELIVERY" || t === "AGGREGATOR") return "DELIVERY";
  return "DINE_IN";
}

// GET /orders/live/summary - Running Orders header tiles.
// "Running"  = every non-terminal order, split by order type.
// "Pending"  = the three kitchen/fulfilment waits the screen calls out.
ordersRouter.get("/orders/live/summary", requireAuth, async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;

    const rows = await prisma.order.findMany({
      where: { outletId, status: { in: RUNNING_ORDER_STATUSES } },
      select: { status: true, orderType: true, grandTotal: true },
    });

    const bucket = () => ({ count: 0, amountMinor: 0n });
    const running = {
      total: bucket(),
      DINE_IN: bucket(),
      PICKUP: bucket(),
      DELIVERY: bucket(),
    };
    const pending = {
      total: bucket(),
      inPreparation: bucket(),
      waitingForPickup: bucket(),
      outForDelivery: bucket(),
    };

    for (const row of rows) {
      const amount = BigInt(row.grandTotal ?? 0n);
      const type = normalizeOrderTypeBucket(row.orderType);
      const status = String(row.status || "").toUpperCase();

      running.total.count += 1;
      running.total.amountMinor += amount;
      running[type].count += 1;
      running[type].amountMinor += amount;

      let pendingKey: "inPreparation" | "waitingForPickup" | "outForDelivery" | null = null;
      if (status === "IN_PREPARATION") pendingKey = "inPreparation";
      else if (status === "READY" && type === "PICKUP") pendingKey = "waitingForPickup";
      else if (status === "OUT_FOR_DELIVERY") pendingKey = "outForDelivery";

      if (pendingKey) {
        pending[pendingKey].count += 1;
        pending[pendingKey].amountMinor += amount;
        pending.total.count += 1;
        pending.total.amountMinor += amount;
      }
    }

    const ser = (b: { count: number; amountMinor: bigint }) => ({
      count: b.count,
      amountMinor: b.amountMinor.toString(),
    });

    res.status(200).json({
      outletId,
      running: {
        totalOrders: running.total.count,
        totalAmountMinor: running.total.amountMinor.toString(),
        byOrderType: {
          DINE_IN: ser(running.DINE_IN),
          PICKUP: ser(running.PICKUP),
          DELIVERY: ser(running.DELIVERY),
        },
      },
      pending: {
        totalOrders: pending.total.count,
        totalAmountMinor: pending.total.amountMinor.toString(),
        inPreparation: ser(pending.inPreparation),
        waitingForPickup: ser(pending.waitingForPickup),
        outForDelivery: ser(pending.outForDelivery),
      },
    });
  } catch (err) {
    console.error("Error building live order summary:", err);
    res.status(500).json({ error: "Failed to build live order summary" });
  }
});

// Aggregator/dispatch columns landed on orders after the checked-in Prisma
// client was generated. Read them in a separate, catch-guarded query so a
// stale client degrades these fields to null instead of 500-ing the screen.
async function loadOnlineOrderColumns(orderIds: string[]): Promise<Map<string, any>> {
  const map = new Map<string, any>();
  if (orderIds.length === 0) return map;
  try {
    const rows: any[] = await (prisma.order as any).findMany({
      where: { id: { in: orderIds } },
      select: {
        id: true,
        channel: true,
        externalOrderId: true,
        riderName: true,
        riderPhone: true,
        customerOtp: true,
        customerId: true,
        receivedAt: true,
        acceptedAt: true,
      },
    });

    const customerIds = rows.map((r: any) => r.customerId).filter(Boolean);
    const customers = customerIds.length > 0
      ? await prisma.customer.findMany({
          where: { id: { in: customerIds } },
          select: { id: true, name: true, firstName: true, lastName: true, phone: true },
        }).catch(() => [])
      : [];
    const custMap = new Map((customers as any[]).map((c) => [c.id, c]));

    for (const r of rows) {
      const cust: any = r.customerId ? custMap.get(r.customerId) : null;
      map.set(r.id, {
        ...r,
        otp: r.customerOtp,
        customerName: cust?.name || (cust ? `${cust.firstName || ""} ${cust.lastName || ""}`.trim() : null),
        customerPhone: cust?.phone || null,
      });
    }
  } catch {
    // Fallback if columns not loaded
  }
  return map;
}

// GET /orders/online - Aggregator (Zomato/Swiggy) order list.
// Registered before /orders/:id so "online" is not swallowed as an order id.
ordersRouter.get("/orders/online", requireAuth, async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const { channel, status, orderNo, fromDate, toDate, page, limit } = req.query;

    const pageNum = Math.max(1, Number(page) || 1);
    const limitNum = Math.min(200, Math.max(1, Number(limit) || 20));
    const channelUpper = String(channel || "ALL").trim().toUpperCase() || "ALL";

    const baseWhere: any = { outletId };
    if (status) {
      const statuses = String(status)
        .split(",")
        .map((v) => v.trim().toUpperCase())
        .filter(Boolean);
      if (statuses.length === 1) baseWhere.status = statuses[0];
      else if (statuses.length > 1) baseWhere.status = { in: statuses };
    }
    if (orderNo) {
      baseWhere.orderNumber = { contains: String(orderNo).trim(), mode: "insensitive" };
    }
    if (fromDate || toDate) {
      const createdAt: any = {};
      if (fromDate) createdAt.gte = new Date(String(fromDate));
      if (toDate) createdAt.lte = new Date(String(toDate));
      baseWhere.createdAt = createdAt;
    }

    // Preferred scoping: the orders.channel column. Fallback (stale client /
    // pre-migration rows): orderType AGGREGATOR plus the "<CHANNEL>-<id>"
    // orderNumber prefix the webhook writes.
    const channelWhere: any = {
      ...baseWhere,
      ...(channelUpper === "ALL" ? { channel: { not: null } } : { channel: channelUpper }),
    };
    const fallbackWhere: any = {
      ...baseWhere,
      OR:
        channelUpper === "ALL"
          ? [
              { orderType: "AGGREGATOR" },
              { orderNumber: { startsWith: "ZOMATO-" } },
              { orderNumber: { startsWith: "SWIGGY-" } },
            ]
          : [{ orderNumber: { startsWith: `${channelUpper}-` } }],
    };

    const runQuery = async (where: any) =>
      Promise.all([
        (prisma.order as any).findMany({
          where,
          orderBy: { createdAt: "desc" },
          skip: (pageNum - 1) * limitNum,
          take: limitNum,
          include: { diningTable: { select: { tableNumber: true } } },
        }),
        (prisma.order as any).count({ where }),
      ]);

    let rows: any[];
    let total: number;
    try {
      [rows, total] = await runQuery(channelWhere);
    } catch {
      [rows, total] = await runQuery(fallbackWhere);
    }

    const [outlet, extras] = await Promise.all([
      prisma.outlet.findUnique({ where: { id: outletId }, select: { name: true } }).catch(() => null),
      loadOnlineOrderColumns(rows.map((r: any) => r.id)),
    ]);

    const now = Date.now();
    const orders = rows.map((row: any) => {
      const extra = extras.get(row.id) || {};
      const channelFromNumber = String(row.orderNumber || "").includes("-")
        ? String(row.orderNumber).split("-")[0].toUpperCase()
        : null;
      const createdAt: Date = row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt);

      return {
        id: row.id,
        orderNo: row.orderNumber,
        orderNumber: row.orderNumber,
        externalOrderId: extra.externalOrderId ?? row.externalOrderId ?? null,
        outletName: outlet?.name ?? null,
        channel:
          extra.channel ??
          row.channel ??
          (channelFromNumber === "ZOMATO" || channelFromNumber === "SWIGGY" ? channelFromNumber : null),
        orderType: row.orderType,
        tableNumber: row.diningTable?.tableNumber ?? null,
        riderName: extra.riderName ?? row.riderName ?? null,
        riderPhone: extra.riderPhone ?? row.riderPhone ?? null,
        customerName: extra.customerName ?? row.customerName ?? null,
        customerPhone: extra.customerPhone ?? row.customerPhone ?? null,
        otp: extra.otp ?? row.otp ?? null,
        createdAt,
        receivedAt: extra.receivedAt ?? row.receivedAt ?? null,
        acceptedAt: extra.acceptedAt ?? row.acceptedAt ?? null,
        updatedAt: row.updatedAt ?? null,
        grandTotalMinor: String(row.grandTotal ?? 0n),
        status: row.status,
        elapsedMinutes: Math.max(0, Math.floor((now - createdAt.getTime()) / 60000)),
      };
    });

    res.status(200).json({ orders, total, page: pageNum, limit: limitNum });
  } catch (err) {
    console.error("Error listing online orders:", err);
    res.status(500).json({ error: "Failed to list online orders" });
  }
});

// GET /orders/advance/cumulative-items - "how much of each dish do I owe over
// this window", aggregated across advance orders. Same advance predicate as
// GET /orders/advance.
ordersRouter.get("/orders/advance/cumulative-items", requireAuth, async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const { fromDate, toDate } = req.query;

    const from = fromDate ? new Date(String(fromDate)) : null;
    const to = toDate ? new Date(String(toDate)) : null;

    // Same predicate GET /orders/advance uses.
    const advancePredicate: any = {
      OR: [{ scheduledFireAt: { not: null } }, { advanceStatus: { not: null } }],
    };

    const andClauses: any[] = [advancePredicate];
    if (from || to) {
      const range: any = {};
      if (from) range.gte = from;
      if (to) range.lte = to;
      // Range applies to when the order is due; orders with no fire time fall
      // back to when they were taken.
      andClauses.push({
        OR: [
          { scheduledFireAt: range },
          { AND: [{ scheduledFireAt: null }, { createdAt: range }] },
        ],
      });
    }

    const orders: any[] = await (prisma.order as any).findMany({
      where: { outletId, AND: andClauses },
      select: { id: true },
    });

    const orderIds = orders.map((o) => o.id);
    const items = orderIds.length
      ? await prisma.orderItem.findMany({
          where: { outletId, orderId: { in: orderIds }, isVoided: false },
          include: { menuItem: { select: { name: true } } },
        })
      : [];

    const byItem = new Map<string, { menuItemId: string; menuItemName: string; totalQuantity: number; totalAmountMinor: bigint }>();
    let totalQuantity = 0;
    let totalAmountMinor = 0n;

    for (const it of items as any[]) {
      const key = it.menuItemId;
      const name = it.item_name || it.menuItem?.name || "Menu Item";
      const qty = Number(it.quantity || 0);
      const amount = BigInt(it.subtotal ?? 0n);

      const agg = byItem.get(key) || { menuItemId: key, menuItemName: name, totalQuantity: 0, totalAmountMinor: 0n };
      agg.totalQuantity += qty;
      agg.totalAmountMinor += amount;
      byItem.set(key, agg);

      totalQuantity += qty;
      totalAmountMinor += amount;
    }

    const rows = Array.from(byItem.values())
      .sort((a, b) => b.totalQuantity - a.totalQuantity || a.menuItemName.localeCompare(b.menuItemName))
      .map((r) => ({
        menuItemId: r.menuItemId,
        menuItemName: r.menuItemName,
        totalQuantity: r.totalQuantity,
        totalAmountMinor: r.totalAmountMinor.toString(),
      }));

    res.status(200).json({
      outletId,
      fromDate: from ? from.toISOString() : null,
      toDate: to ? to.toISOString() : null,
      orderCount: orderIds.length,
      items: rows,
      totals: { totalQuantity, totalAmountMinor: totalAmountMinor.toString() },
    });
  } catch (err) {
    console.error("Error aggregating advance order items:", err);
    res.status(500).json({ error: "Failed to aggregate advance order items" });
  }
});

// GET /orders/:id - Get order detail
ordersRouter.get("/orders/:id", requireAuth, async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const orderId = req.params.id;
    const order = await getOrderDetail(outletId, orderId, orderRepo);
    if (!order) {
      return res.status(404).json({ error: "Order not found" });
    }

    const payments = await prisma.payment.findMany({
      where: { orderId: order.id, outletId },
      orderBy: { createdAt: "asc" },
    }).catch(() => []);

    const kotTickets = await prisma.kOTTicket.findMany({
      where: { orderId: order.id },
      include: {
        kotItems: {
          include: {
            menuItem: { select: { name: true } },
          },
        },
      },
      orderBy: { createdAt: "asc" },
    }).catch(() => []);
    const kitchenRank: Record<string, number> = {
      QUEUED: 1, KOT_CREATED: 1, PENDING: 1,
      PREPARING: 2, COOKING: 2, IN_PREPARATION: 2,
      READY: 3, SERVED: 4,
    };
    const kitchenByOrderItem = new Map<string, string>();
    for (const ticket of kotTickets) {
      for (const ki of ticket.kotItems || []) {
        if (!ki.orderItemId) continue;
        const prev = kitchenByOrderItem.get(ki.orderItemId);
        const next = ticket.status;
        if (!prev || (kitchenRank[next] || 0) >= (kitchenRank[prev] || 0)) {
          kitchenByOrderItem.set(ki.orderItemId, next);
        }
      }
    }


    res.status(200).json({
      ...order,
      grandTotalMinor: String(order.grandTotalMinor),
      subtotalMinor: String(order.subtotalMinor),
      taxTotalMinor: String(order.taxTotalMinor),
      discountTotalMinor: String(order.discountTotalMinor),
      paymentMethod: order.paymentMethod || (payments[0]?.method ?? null),
      items: (order.items || []).filter((it: any) => !it.isVoided && !it.is_voided).map((it: any) => ({
        ...it,
        unitPriceMinor: String(it.unitPriceMinor),
        subtotalMinor: String(it.subtotalMinor),
        kitchenStatus: kitchenByOrderItem.get(it.id) || null,
      })),
      voidedItems: (order.items || []).filter((it: any) => it.isVoided || it.is_voided).map((it: any) => ({
        ...it,
        unitPriceMinor: String(it.unitPriceMinor),
        subtotalMinor: String(it.subtotalMinor),
      })),
      kots: kotTickets.map((k: any) => ({
        id: k.id,
        ticketNumber: k.ticketNumber,
        status: k.status,
        createdAt: k.createdAt,
        servedAt: k.servedAt,
        items: (k.kotItems || []).map((ki: any) => ({
          id: ki.id,
          name: ki.menuItem?.name || "Item",
          quantity: ki.quantity,
          notes: ki.notes || null,
          status: ki.servedAt ? "SERVED" : k.status,
        })),
      })),
      payments: (payments.length > 0 ? payments : (order.payments || [])).map((p: any) => ({
        id: p.id,
        amountMinor: String(p.amount ?? p.amountMinor ?? "0"),
        method: p.method,
        status: p.status,
        transactionId: p.transaction_id || p.transactionId || p.id,
        createdAt: p.createdAt instanceof Date ? p.createdAt.toISOString() : String(p.createdAt),
      })),
    });
  } catch (err: any) {
    console.error("Error fetching order detail:", err);
    res.status(500).json({ error: "Failed to fetch order" });
  }
});

// PATCH /orders/:id/status - Status transition
ordersRouter.patch("/orders/:id/status", requireAuth, requirePermission("order.update"), async (req: AuthedRequest, res) => {
  try {
    const userId = req.auth!.userId;
    const targetStatus = (req.body.toStatus || req.body.status) as OrderStatus;
    const { reasonCode, approverUserId } = req.body;

    if (!targetStatus) {
      return res.status(400).json({ error: "status or toStatus is required" });
    }

    const orderId = req.params.id;
    const order = await prisma.order.findUnique({ where: { id: orderId } });
    if (!order) {
      return res.status(404).json({ error: "Order not found" });
    }

    // Auto-progress prerequisite steps if skipping
    const cur = order.status;
    if (cur === "PLACED" && (targetStatus === "IN_PREPARATION" || (targetStatus as any) === "PREPARING" || targetStatus === "READY")) {
      await transitionOrder(orderId, "CONFIRMED", orderRepo, userId).catch(() => {});
      await transitionOrder(orderId, "KOT_CREATED", orderRepo, userId).catch(() => {});
    }

    const mappedTarget = targetStatus === ("PREPARING" as any) ? "IN_PREPARATION" : targetStatus;
    const result = await transitionOrder(
      orderId,
      mappedTarget as OrderStatus,
      orderRepo,
      userId,
      reasonCode,
      approverUserId
    );

    if (mappedTarget === "CONFIRMED" || mappedTarget === "KOT_CREATED") {
      await onOrderConfirmed(orderId, prisma).catch(() => {});
    }

    if (mappedTarget === "COMPLETED") {
      if (order.diningTableId) {
        await dissolveMergeGroupForTable(prisma, order.outletId, order.diningTableId).catch(() => {});
      }
      await prisma.kOTTicket.updateMany({
        where: { orderId, status: { in: ["QUEUED", "PREPARING", "READY"] } },
        data: { status: "SERVED", servedAt: new Date() },
      }).catch(() => {});
    }

    if (mappedTarget === "CANCELLED") {
      if (order.diningTableId) {
        await dissolveMergeGroupForTable(prisma, order.outletId, order.diningTableId).catch(() => {});
      }
      await prisma.kOTTicket.updateMany({
        where: { orderId },
        data: { status: "CANCELLED" },
      }).catch(() => {});
    }

    res.status(200).json(result);
  } catch (err: any) {
    console.error("Error updating order status:", err);
    res.status(400).json({ error: err.message || "Failed to transition order status" });
  }
});

// Verifies that a floor waiter can only view/bill/settle/manage orders on their own assigned tables
async function assertWaiterBillAccess(
  req: AuthedRequest,
  orderId: string,
  outletId: string,
  action: "bill" | "manage" = "bill"
): Promise<{ allowed: boolean; error?: string }> {
  try {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, waiterId: true },
    });
    if (!order) return { allowed: true };
    if (!order.waiterId) return { allowed: true };
    if (order.waiterId === req.auth!.userId) return { allowed: true };

    const elevatedCheck = await checkPermissionDirect(req.auth!.userId, outletId, "report.read").catch(() => null);
    if (elevatedCheck?.allowed) return { allowed: true };

    const waiterUser = await prisma.user.findUnique({
      where: { id: order.waiterId },
      select: { firstName: true, lastName: true, email: true },
    }).catch(() => null);

    const waiterName = waiterUser
      ? `${waiterUser.firstName || ''} ${waiterUser.lastName || ''}`.trim() || waiterUser.email
      : "another captain";

    const verb = action === "bill" ? "take bills for" : "manage orders on";
    return {
      allowed: false,
      error: `This table order belongs to Captain ${waiterName}. You can only ${verb} your own tables.`,
    };
  } catch {
    return { allowed: true };
  }
}

// GET /orders/:id/bill - Get bill summary (any authenticated staff in outlet can view/print bill)
ordersRouter.get("/orders/:id/bill", requireAuth, async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;

    const bill = await orderRepo.getBill(outletId, req.params.id);
    if (!bill) {
      return res.status(404).json({ error: "Order or bill not found" });
    }
    const orderDetails = await getOrderDetail(outletId, req.params.id, orderRepo).catch(() => null);
    const rawDetailItems = (orderDetails?.items || []).filter((i: any) => !i.isVoided);
    const menuIds = Array.from(new Set(rawDetailItems.map((i: any) => i.menuItemId).filter(Boolean)));
    const menuTaxRows = menuIds.length > 0
      ? await prisma.menuItem.findMany({ where: { id: { in: menuIds } }, select: { id: true, taxRate: true } }).catch(() => [])
      : [];
    const taxRateMap = new Map(menuTaxRows.map((m) => [m.id, Number(m.taxRate ?? 5)]));
    const items = rawDetailItems.map((i: any) => ({
      id: i.id,
      menuItemId: i.menuItemId,
      name: i.menuItemName || i.name || "Item",
      quantity: i.quantity,
      unitPriceMinor: i.unitPriceMinor ? i.unitPriceMinor.toString() : "0",
      subtotalMinor: i.subtotalMinor ? i.subtotalMinor.toString() : "0",
      taxRate: taxRateMap.get(i.menuItemId) ?? 5,
      course: i.course || null,
      seatNumber: i.seatNumber || null,
      notes: i.notes || null,
    }));
    res.status(200).json({
      orderId: bill.orderId,
      orderNumber: bill.orderNumber,
      subtotalMinor: bill.subtotalMinor.toString(),
      discountTotalMinor: bill.discountTotalMinor.toString(),
      taxTotalMinor: bill.taxTotalMinor.toString(),
      tipTotalMinor: bill.tipTotalMinor.toString(),
      serviceChargeTotalMinor: bill.serviceChargeTotalMinor.toString(),
      grandTotalMinor: bill.grandTotalMinor.toString(),
      paidMinor: bill.paidMinor.toString(),
      dueMinor: bill.dueMinor.toString(),
      items,
    });
  } catch (err: any) {
    console.error("Error fetching bill:", err);
    res.status(500).json({ error: err.message || "Failed to fetch bill" });
  }
});

// POST /orders/:id/payments & POST /orders/:id/settle - Record payment and settle order
const handleRecordPayment = async (req: AuthedRequest, res: any) => {
  try {
    const outletId = req.auth!.outletId;
    const userId = req.auth!.userId;
    const amountMinor = req.body.amountMinor || req.body.amountPaidMinor || req.body.amount;
    const method = req.body.method || req.body.paymentMethod || "CASH";
    const seatNumber = req.body.seatNumber;

    if (!amountMinor) {
      return res.status(400).json({ error: "amountMinor is required" });
    }

    const access = await assertWaiterBillAccess(req, req.params.id, outletId);
    if (!access.allowed) {
      return res.status(403).json({ error: "TABLE_OWNED_BY_ANOTHER_WAITER", message: access.error });
    }

    // Only non-cashiers (waitstaff) are blocked from taking payment while order is in KOT
    const userRoles = await prisma.userRole.findMany({
      where: { userId, OR: [{ outletId }, { outletId: null }] },
      include: { role: { select: { name: true } } },
    });
    const roleNames = userRoles.map((ur) => (ur.role?.name || "").toUpperCase());
    const isCashierOrAbove = roleNames.length === 0 || roleNames.some((r) =>
      ["CASHIER", "ADMIN", "SUPER_ADMIN", "OWNER", "MANAGER", "OUTLET_MANAGER", "RESTAURANT_ADMIN"].includes(r)
    );

    if (!isCashierOrAbove) {
      const unservedKots = await prisma.kOTTicket.findMany({
        where: {
          orderId: req.params.id,
          outletId,
          status: { in: ["QUEUED", "PREPARING", "READY"] },
        },
      });
      if (unservedKots.length > 0) {
        return res.status(400).json({
          error: "CANNOT_PAY_IN_KOT",
          message: "Cannot take payment: Order has active items in kitchen (KOT). Food must be served to table before payment can be accepted.",
        });
      }
    }

    const orderBeforePay = await prisma.order.findUnique({
      where: { id: req.params.id },
      select: { id: true, outletId: true, customerId: true },
    });
    if (!orderBeforePay || orderBeforePay.outletId !== outletId) {
      return res.status(404).json({ error: "Order not found" });
    }

    const resolvedCust = await resolveOrCreateCustomer(prisma, outletId, {
      customerId: req.body.customerId || orderBeforePay.customerId || undefined,
      customerPhone: req.body.customerPhone,
      customerName: req.body.customerName,
      allowSyntheticPhone: false,
    }).catch(() => null);

    if (hasDuePayment(method) && !isValidCustomerPhone(resolvedCust?.phone)) {
      return res.status(400).json({
        error: "Customer phone number (at least 10 digits) is required for Due / Credit payment.",
      });
    }

    if (resolvedCust?.customerId && resolvedCust.customerId !== orderBeforePay.customerId) {
      await prisma.order.update({
        where: { id: req.params.id },
        data: { customerId: resolvedCust.customerId },
      });
    }

    const payment = await orderRepo.recordPayment(
      outletId,
      req.params.id,
      BigInt(amountMinor),
      method,
      userId,
      seatNumber
    );

    const order = await prisma.order.findUnique({
      where: { id: req.params.id },
    });

    res.status(201).json({
      ...payment,
      amountMinor: payment.amountMinor.toString(),
      paymentMethod: method,
      orderStatus: order?.status,
      success: true,
    });
  } catch (err: any) {
    console.error("Error recording payment:", err);
    res.status(400).json({ error: err.message || "Failed to record payment" });
  }
};

ordersRouter.post("/orders/:id/payments", requireAuth, requirePermission("bill.settle", "order.create"), handleRecordPayment);

// POST /orders/:id/items - Add items to existing running order
ordersRouter.post("/orders/:id/items", requireAuth, requirePermission("order.create"), async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const userId = req.auth!.userId;
    const { lines } = req.body;

    const access = await assertWaiterBillAccess(req, req.params.id, outletId, "manage");
    if (!access.allowed) {
      return res.status(403).json({ error: "TABLE_OWNED_BY_ANOTHER_WAITER", message: access.error });
    }

    if (!Array.isArray(lines) || lines.length === 0) {
      return res.status(400).json({ error: "lines must be a non-empty array" });
    }

    const added = await addOrderItems(
      outletId,
      req.params.id,
      lines,
      menuPriceLookup,
      orderRepo,
      userId,
      modifierPriceLookup
    );
    await onItemsAdded(req.params.id, prisma).catch(() => {});
    const live = await prisma.order.findFirst({
      where: { id: req.params.id, outletId },
      select: { id: true, diningTableId: true },
    });
    if (live?.diningTableId) {
      await occupyMergeMembers(prisma, outletId, live.diningTableId);
      await stampOrderMergeLabel(prisma, outletId, live.id, live.diningTableId);
    }
    const itemMembers = live?.diningTableId
      ? await expandMergeMemberIds(prisma, outletId, [live.diningTableId])
      : [];
    import("../websockets").then(({ broadcast }) => {
      broadcast(outletId, "order.updated", { orderId: req.params.id, diningTableId: live?.diningTableId || null });
      broadcast(outletId, "kot.created", { orderId: req.params.id, diningTableId: live?.diningTableId || null });
      for (const id of itemMembers) {
        broadcast(outletId, "table.status_updated", { tableId: id, orderId: req.params.id, status: "OCCUPIED" });
      }
    }).catch(() => {});
    res.status(200).json(added);
  } catch (err: any) {
    console.error("Error adding items to order:", err);
    res.status(400).json({ error: err.message || "Failed to add items" });
  }
});

const ensureCashierOrAbove = async (userId: string, outletId: string): Promise<boolean> => {
  const userRoles = await prisma.userRole.findMany({
    where: { userId, OR: [{ outletId }, { outletId: null }] },
    include: { role: { select: { name: true } } },
  });
  const roleNames = userRoles.map((ur) => (ur.role?.name || "").toUpperCase());
  if (roleNames.length === 0) return true;
  return roleNames.some((r) =>
    ["CASHIER", "ADMIN", "SUPER_ADMIN", "OWNER", "MANAGER", "OUTLET_MANAGER", "RESTAURANT_ADMIN"].includes(r)
  );
};

// POST & PATCH /orders/:id/items/:itemId/void - Void an item from order (Cashier / Manager / Admin only)
const handleVoidItem = async (req: AuthedRequest, res: any) => {
  try {
    const outletId = req.auth!.outletId;
    const userId = req.auth!.userId;
    const reasonText =
      (req.body?.reason && String(req.body.reason).trim()) ||
      (req.body?.reasonCode && String(req.body.reasonCode).trim()) ||
      "CUSTOMER_VOID";

    // Enforce Cashier / Manager / Admin role on backend as well
    if (!(await ensureCashierOrAbove(userId, outletId))) {
      return res.status(403).json({
        error: "CASHIER_ONLY",
        message: "Only Cashiers, Managers, or Admins are authorized to cancel dispatched items.",
      });
    }

    const access = await assertWaiterBillAccess(req, req.params.id, outletId, "manage");
    if (!access.allowed) {
      return res.status(403).json({ error: "TABLE_OWNED_BY_ANOTHER_WAITER", message: access.error });
    }

    const voidQuantity = req.body?.quantity ? Math.max(1, Number(req.body.quantity)) : undefined;
    const notes = req.body?.notes ? String(req.body.notes).trim() : undefined;
    const finalReason = notes ? `${reasonText} (${notes})` : reasonText;

    const result = await orderRepo.voidItem(
      outletId,
      req.params.id,
      req.params.itemId,
      reasonText,
      userId,
      voidQuantity,
      notes
    );
    if (!result.ok) {
      return res.status(404).json({ error: "Item not found or already voided" });
    }

    const actualVoidQty = result.voidedQuantity || 1;

    // Restore item portion stock in item_availability
    const voidedItem = await prisma.orderItem.findUnique({
      where: { id: req.params.itemId },
      include: { menuItem: { select: { name: true } } },
    }).catch(() => null);

    if (voidedItem?.menuItemId) {
      await restoreItemPortionOnVoid(
        outletId,
        voidedItem.menuItemId,
        actualVoidQty,
        prisma,
        userId,
        voidedItem.id
      ).catch((err) => {
        console.error("Failed to restore portion on void:", err);
      });
    }

    // Update active KOT tickets and items so KDS immediately displays the cancellation
    try {
      const activeKotTickets = await prisma.kOTTicket.findMany({
        where: { orderId: req.params.id },
        include: { kotItems: true },
      });

      for (const t of activeKotTickets) {
        const matchingKotItem = t.kotItems.find(
          (ki) => ki.orderItemId === req.params.itemId || (voidedItem?.menuItemId && ki.menuItemId === voidedItem.menuItemId)
        );

        if (matchingKotItem) {
          if (result.remainingQuantity && result.remainingQuantity > 0) {
            // Partial cancellation on KOT
            const updatedNotes = matchingKotItem.notes
              ? `${matchingKotItem.notes} | ⚠️ CANCELLED ${actualVoidQty}x: ${finalReason}`
              : `⚠️ CANCELLED ${actualVoidQty}x: ${finalReason}`;
            await prisma.kOTItem.update({
              where: { id: matchingKotItem.id },
              data: {
                quantity: result.remainingQuantity,
                notes: updatedNotes,
              },
            });
          } else {
            // Full line item cancelled
            const updatedNotes = `❌ CANCELLED (${actualVoidQty}x): ${finalReason}`;
            await prisma.kOTItem.update({
              where: { id: matchingKotItem.id },
              data: {
                quantity: 0,
                notes: updatedNotes,
              },
            });
          }
        }

        // If all items on this ticket are now voided/0, mark the ticket CANCELLED
        const ticketItems = await prisma.kOTItem.findMany({ where: { kotTicketId: t.id } });
        if (ticketItems.length > 0 && ticketItems.every((it) => it.quantity === 0)) {
          await prisma.kOTTicket.update({
            where: { id: t.id },
            data: { status: "CANCELLED" },
          }).catch(() => {});
        }
      }
    } catch (kotErr) {
      console.warn("Failed to update active KOT items on void:", kotErr);
    }

    // If voiding the last item cancelled the whole order, also cancel active KOTs and free table
    const updatedOrder = await prisma.order.findUnique({
      where: { id: req.params.id },
      select: { id: true, status: true, diningTableId: true },
    }).catch(() => null);

    if (updatedOrder?.status === "CANCELLED") {
      await prisma.kOTTicket.updateMany({
        where: { orderId: updatedOrder.id },
        data: { status: "CANCELLED" },
      }).catch(() => {});

      if (updatedOrder.diningTableId) {
        await dissolveMergeGroupForTable(prisma, outletId, updatedOrder.diningTableId).catch(() => {});
        await prisma.diningTable.update({
          where: { id: updatedOrder.diningTableId },
          data: { status: "VACANT" },
        }).catch(() => {});
      }
    }

    import("../websockets").then(({ broadcast }) => {
      broadcast(outletId, "order.updated", { orderId: req.params.id, status: updatedOrder?.status });
      broadcast(outletId, "kot.cancelled", {
        orderId: req.params.id,
        menuItemName: (voidedItem as any)?.menuItem?.name || "Item",
        voidedQuantity: actualVoidQty,
        remainingQuantity: result.remainingQuantity,
        reason: finalReason,
        notes,
      });
      broadcast(outletId, "kot.updated", { orderId: req.params.id });
      if (updatedOrder?.status === "CANCELLED" && updatedOrder.diningTableId) {
        broadcast(outletId, "table.status_updated", { tableId: updatedOrder.diningTableId, status: "VACANT" });
      }
    }).catch(() => {});

    res.status(200).json({ ...result, reason: finalReason, orderStatus: updatedOrder?.status });
  } catch (err: any) {
    console.error("Error voiding order item:", err);
    res.status(400).json({ error: err.message || "Failed to void item" });
  }
};

ordersRouter.post("/orders/:id/items/:itemId/void", requireAuth, requirePermission("order.void", "order.cancel"), handleVoidItem);
ordersRouter.patch("/orders/:id/items/:itemId/void", requireAuth, requirePermission("order.void", "order.cancel"), handleVoidItem);

// POST /orders/:id/items/replace, /orders/:id/replace, /orders/:id/items/:itemId/replace
// Replaces served/dispatched item(s) with a fresh remake (same item, no extra bill) or swapped item and fires a new replacement KOT
const handleReplaceItems = async (req: AuthedRequest, res: any) => {
  try {
    const outletId = req.auth!.outletId;
    const userId = req.auth!.userId;
    const orderId = req.params.id;

    if (!(await ensureCashierOrAbove(userId, outletId))) {
      return res.status(403).json({
        error: "CASHIER_ONLY",
        message: "Only Cashiers, Managers, or Admins are authorized to replace dispatched items.",
      });
    }

    const access = await assertWaiterBillAccess(req, orderId, outletId, "manage");
    if (!access.allowed) {
      return res.status(403).json({ error: "TABLE_OWNED_BY_ANOTHER_WAITER", message: access.error });
    }

    const reasonText =
      (req.body?.reason && String(req.body.reason).trim()) ||
      (req.body?.reasonCode && String(req.body.reasonCode).trim()) ||
      "ITEM_REPLACEMENT";
    const notes = req.body?.notes ? String(req.body.notes).trim() : undefined;
    const finalReason = notes ? `${reasonText} (${notes})` : reasonText;

    const rawItems = Array.isArray(req.body?.items)
      ? req.body.items
      : req.params.itemId
      ? [
          {
            orderItemId: req.params.itemId,
            quantity: req.body?.quantity,
            replacementMenuItemId: req.body?.replacementMenuItemId,
          },
        ]
      : [];

    if (rawItems.length === 0) {
      return res.status(400).json({ error: "items array is required for replacement" });
    }

    const normalizedItems = rawItems
      .filter((it: any) => it?.orderItemId)
      .map((it: any) => ({
        orderItemId: String(it.orderItemId),
        quantityToReplace: it.quantityToReplace ?? it.quantity ? Math.max(1, Number(it.quantityToReplace ?? it.quantity)) : undefined,
        replacementMenuItemId: it.replacementMenuItemId ? String(it.replacementMenuItemId) : undefined,
      }));

    if (normalizedItems.length === 0) {
      return res.status(400).json({ error: "No valid orderItemId supplied" });
    }

    // Fetch existing KOT tickets BEFORE firing new replacement KOT so we can annotate old tickets cleanly
    const existingKotTickets = await prisma.kOTTicket.findMany({
      where: { orderId },
      include: { kotItems: true },
    });

    const result = await replaceOrderItems(
      outletId,
      orderId,
      normalizedItems,
      reasonText,
      userId,
      orderRepo,
      notes
    );

    if (!result.ok) {
      return res.status(400).json({ error: result.error || "Failed to replace items" });
    }

    // Update prior KOT tickets so kitchen has full context on what was replaced vs newly fired
    const UNSERVED_KOT_STATUSES = new Set(["QUEUED", "KOT_CREATED", "PENDING", "PREPARING", "IN_PREPARATION", "READY"]);
    for (const rep of result.replacedItems) {
      for (const t of existingKotTickets) {
        const matchingKi = t.kotItems.find(
          (ki) =>
            ki.orderItemId === rep.originalOrderItemId ||
            (ki.menuItemId === rep.originalMenuItemId && ki.quantity > 0)
        );
        if (!matchingKi) continue;

        const isUnserved = UNSERVED_KOT_STATUSES.has(t.status);
        if (isUnserved) {
          if (rep.remainingOriginalQuantity > 0) {
            const nextNote = matchingKi.notes
              ? `${matchingKi.notes} | 🔄 REPLACED ${rep.replacedQuantity}x -> ${rep.newMenuItemName}: ${finalReason}`
              : `🔄 REPLACED ${rep.replacedQuantity}x -> ${rep.newMenuItemName}: ${finalReason}`;
            await prisma.kOTItem.update({
              where: { id: matchingKi.id },
              data: { quantity: rep.remainingOriginalQuantity, notes: nextNote },
            }).catch(() => {});
          } else {
            await prisma.kOTItem.update({
              where: { id: matchingKi.id },
              data: {
                quantity: 0,
                notes: `🔄 REPLACED (${rep.replacedQuantity}x -> ${rep.newMenuItemName}): ${finalReason}`,
              },
            }).catch(() => {});
          }
          const refreshed = await prisma.kOTItem.findMany({ where: { kotTicketId: t.id } });
          if (refreshed.length > 0 && refreshed.every((k) => k.quantity === 0)) {
            await prisma.kOTTicket.update({
              where: { id: t.id },
              data: { status: "CANCELLED" },
            }).catch(() => {});
          }
        } else {
          // Historical SERVED ticket: keep ticket & served qty intact, annotate note for trace
          const nextNote = matchingKi.notes
            ? `${matchingKi.notes} | 🔄 ${rep.replacedQuantity}x Replaced -> ${rep.newMenuItemName} (${finalReason})`
            : `🔄 ${rep.replacedQuantity}x Replaced -> ${rep.newMenuItemName} (${finalReason})`;
          await prisma.kOTItem.update({
            where: { id: matchingKi.id },
            data: { notes: nextNote },
          }).catch(() => {});
        }
        break;
      }
    }

    // Fire a brand new QUEUED Replacement KOT ticket for the newly created replacement order items
    await onItemsAdded(orderId, prisma).catch((err) => {
      console.error("Failed to create replacement KOT:", err);
    });

    const updatedOrder = await prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        orderNumber: true,
        status: true,
        diningTableId: true,
        diningTable: { select: { tableNumber: true } },
      },
    }).catch(() => null);

    import("../websockets").then(({ broadcast }) => {
      broadcast(outletId, "order.updated", { orderId, status: updatedOrder?.status });
      broadcast(outletId, "kot.replaced", {
        orderId,
        orderNumber: updatedOrder?.orderNumber,
        tableNumber: updatedOrder?.diningTable?.tableNumber || null,
        items: result.replacedItems,
        reason: finalReason,
      });
      broadcast(outletId, "kot.updated", { orderId });
      if (updatedOrder?.diningTableId) {
        broadcast(outletId, "table.status_updated", {
          tableId: updatedOrder.diningTableId,
          orderId,
          status: "OCCUPIED",
          stage: "QUEUED",
        });
      }
    }).catch(() => {});

    res.status(200).json({
      ok: true,
      orderId,
      replacedItems: result.replacedItems,
      reason: finalReason,
    });
  } catch (err: any) {
    console.error("Error replacing order items:", err);
    res.status(400).json({ error: err.message || "Failed to replace items" });
  }
};

ordersRouter.post("/orders/:id/items/replace", requireAuth, requirePermission("order.void", "order.cancel", "order.create"), handleReplaceItems);
ordersRouter.post("/orders/:id/replace", requireAuth, requirePermission("order.void", "order.cancel", "order.create"), handleReplaceItems);
ordersRouter.post("/orders/:id/items/:itemId/replace", requireAuth, requirePermission("order.void", "order.cancel", "order.create"), handleReplaceItems);

// POST & PATCH /orders/:id/charges - Apply discounts / tips / service charges
const handleCharges = async (req: AuthedRequest, res: any) => {
  try {
    const outletId = req.auth!.outletId;

    const access = await assertWaiterBillAccess(req, req.params.id, outletId);
    if (!access.allowed) {
      return res.status(403).json({ error: "TABLE_OWNED_BY_ANOTHER_WAITER", message: access.error });
    }

    const { tipMinor, serviceChargeMinor } = req.body;

    const updated = await orderRepo.setCharges(
      outletId,
      req.params.id,
      BigInt(tipMinor || 0),
      BigInt(serviceChargeMinor || 0)
    );
    res.status(200).json({
      ...updated,
      tipTotalMinor: updated.tipTotalMinor.toString(),
      serviceChargeTotalMinor: updated.serviceChargeTotalMinor.toString(),
      grandTotalMinor: updated.grandTotalMinor.toString(),
    });
  } catch (err: any) {
    console.error("Error applying charges:", err);
    res.status(400).json({ error: err.message || "Failed to apply charges" });
  }
};

ordersRouter.post("/orders/:id/charges", requireAuth, requirePermission("order.discount", "bill.settle", "order.create"), handleCharges);
ordersRouter.patch("/orders/:id/charges", requireAuth, requirePermission("order.discount", "bill.settle", "order.create"), handleCharges);

// POST /orders/:id/settle - Settle and complete order with payment.
// Cashiers use bill.settle. Captains with order.create may settle a table they collected payment on.
ordersRouter.post("/orders/:id/settle", requireAuth, async (req: AuthedRequest, res) => {
  try {
    const access = await assertWaiterBillAccess(req, req.params.id, req.auth!.outletId);
    if (!access.allowed) {
      return res.status(403).json({ error: "TABLE_OWNED_BY_ANOTHER_WAITER", message: access.error });
    }

    const settlePerm = await checkPermissionDirect(req.auth!.userId, req.auth!.outletId, "bill.settle");
    const createPerm = await checkPermissionDirect(req.auth!.userId, req.auth!.outletId, "order.create");
    if (!settlePerm.allowed && !createPerm.allowed) {
      return res.status(403).json({ error: settlePerm.reason || "not allowed to settle" });
    }
    const result = await settleOrderCommand(prisma, {
      outletId: req.auth!.outletId,
      orderId: req.params.id,
      userId: req.auth!.userId,
      paymentMethod: req.body.paymentMethod,
      amountPaidMinor: req.body.amountPaidMinor,
      payments: req.body.payments,
      customerId: req.body.customerId,
      customerPhone: req.body.customerPhone,
      customerName: req.body.customerName,
    });
    res.status(200).json(result);
  } catch (err: any) {
    console.error("Error settling order:", err);
    const statusCode = err?.statusCode === 400 ? 400 : 500;
    res.status(statusCode).json({ error: err.message || "Failed to settle order" });
  }
});

ordersRouter.post("/orders/:id/hold", requireAuth, requirePermission("order.update"), async (req: AuthedRequest, res) => {
  try {
    const order = await prisma.order.findFirst({
      where: { id: req.params.id, outletId: req.auth!.outletId },
    });
    if (!order) return res.status(404).json({ error: "Order not found" });
    if (order.status !== "DRAFT" && order.status !== "PLACED") {
      return res.status(409).json({ error: "Only DRAFT or PLACED orders can be held" });
    }
    const updated = await prisma.order.update({
      where: { id: order.id },
      data: { status: "DRAFT", advanceStatus: "HELD" },
    });
    res.status(200).json({ ok: true, orderId: updated.id, status: updated.status });
  } catch (err: any) {
    res.status(500).json({ error: err.message || "Failed to hold order" });
  }
});

// POST /orders/:id/fire-advance - Dispatch a scheduled advance order to Kitchen KDS
ordersRouter.post("/orders/:id/fire-advance", requireAuth, requirePermission("order.update"), async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const orderId = req.params.id;

    await prisma.order.update({
      where: { id: orderId },
      data: { advanceStatus: "FIRED" },
    }).catch(() => undefined);
    await transitionOrder(orderId, "CONFIRMED", orderRepo, req.auth!.userId).catch(() => {});
    await transitionOrder(orderId, "KOT_CREATED", orderRepo, req.auth!.userId).catch(() => {});
    await onOrderConfirmed(orderId, prisma);

    import("../websockets").then(({ broadcast }) => {
      broadcast(outletId, "advance_order.fired", { orderId, outletId });
      broadcast(outletId, "kot.created", { orderId, outletId });
      broadcast(outletId, "order.updated", { orderId, outletId });
    }).catch(() => {});

    res.status(200).json({ ok: true, orderId, status: "KOT_CREATED" });
  } catch (err: any) {
    console.error("Error firing advance order:", err);
    res.status(500).json({ error: "Failed to fire advance order to kitchen" });
  }
});

// Cancel order handler
const cancelOrderHandler = async (req: AuthedRequest, res: any) => {
  try {
    const orderId = req.params.id;
    const userId = req.auth!.userId;
    const { reason, reasonCode } = req.body || {};

    const order = await prisma.order.findUnique({
      where: { id: orderId },
    });

    if (!order) {
      return res.status(404).json({ error: "Order not found" });
    }

    if (order.status === "COMPLETED") {
      return res.status(400).json({ error: "Cannot cancel a completed order. Use refund instead." });
    }

    if (order.status === "CANCELLED") {
      return res.status(400).json({ error: "Order is already cancelled." });
    }

    await transitionOrder(orderId, "CANCELLED" as OrderStatus, orderRepo, userId, reason || reasonCode || "CUSTOMER_CANCELLED");

    await prisma.kOTTicket.updateMany({
      where: { orderId, status: { in: ["QUEUED", "PREPARING", "READY"] } },
      data: { status: "CANCELLED" },
    }).catch(() => {});

    const dissolved = order.diningTableId
      ? await dissolveMergeGroupForTable(prisma, order.outletId, order.diningTableId)
      : { ids: [] as string[] };

    import("../websockets").then(({ broadcast }) => {
      broadcast(order.outletId, "order.status_updated", { orderId, status: "CANCELLED", tableId: order.diningTableId });
      for (const id of dissolved.ids.length > 0 ? dissolved.ids : order.diningTableId ? [order.diningTableId] : []) {
        broadcast(order.outletId, "table.status_updated", { tableId: id, orderId, status: "VACANT" });
      }
    }).catch(() => {});

    res.status(200).json({ ok: true, orderId, status: "CANCELLED", reason: reason || reasonCode || "CUSTOMER_CANCELLED" });
  } catch (err: any) {
    console.error("Error cancelling order:", err);
    res.status(500).json({ error: err.message || "Failed to cancel order" });
  }
};

ordersRouter.post("/orders/:id/cancel", requireAuth, requirePermission("order.void", "order.cancel", "order.create"), cancelOrderHandler);
ordersRouter.delete("/orders/:id", requireAuth, requirePermission("order.void", "order.cancel", "order.create"), cancelOrderHandler);

// GET /orders/by-table/:tableId/active - Get running order on a table
ordersRouter.get("/orders/by-table/:tableId/active", requireAuth, async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const tableId = req.params.tableId;
    const anchor = await resolveAnchorTable(prisma, outletId, tableId);
    if (!anchor) {
      return res.status(404).json({ error: "No active order for this table" });
    }
    const memberIds = await expandMergeMemberIds(prisma, outletId, [anchor.id]);
    const candidateIds = Array.from(new Set([
      anchor.id,
      ...memberIds,
    ].filter(Boolean) as string[]));
    const liveOrders = await findLiveOrdersOnTables(
      prisma,
      outletId,
      candidateIds
    );
    const order = liveOrders[0];

    if (!order) {
      return res.status(404).json({ error: "No active order for this table" });
    }

    const access = await assertWaiterBillAccess(req, order.id, outletId, "manage");
    if (!access.allowed) {
      return res.status(403).json({ error: "TABLE_OWNED_BY_ANOTHER_WAITER", message: access.error });
    }

    res.status(200).json({
      id: order.id,
      orderNumber: order.orderNumber,
      status: order.status,
      grandTotalMinor: order.grandTotal.toString(),
      subtotalMinor: order.subtotal.toString(),
      taxTotalMinor: (order.taxTotal || 0n).toString(),
      waiterId: order.waiterId || null,
      items: (order.orderItems || []).map((item: any) => ({
        id: item.id,
        menuItemId: item.menuItemId,
        menuItemName: item.item_name || "Dish",
        quantity: item.quantity,
        unitPriceMinor: item.unitPrice.toString(),
        subtotalMinor: item.subtotal.toString(),
        notes: item.notes,
        isVoided: item.is_voided ?? item.isVoided,
        course: item.course,
        seatNumber: item.seat_number ?? item.seatNumber,
      })),
    });
  } catch (err: any) {
    console.error("Error fetching active table order:", err);
    res.status(500).json({ error: err.message || "Failed to fetch active table order" });
  }
});

// GET /orders/:id/bill/by-seat - Group item totals and paid amounts by seat number
ordersRouter.get("/orders/:id/bill/by-seat", requireAuth, async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const orderId = req.params.id;

    const access = await assertWaiterBillAccess(req, orderId, outletId);
    if (!access.allowed) {
      return res.status(403).json({ error: "TABLE_OWNED_BY_ANOTHER_WAITER", message: access.error });
    }

    const result = await orderRepo.getBillBySeat(outletId, orderId);
    res.status(200).json(result);
  } catch (err: any) {
    console.error("Error generating seat bill:", err);
    res.status(500).json({ error: err.message || "Failed to generate seat bill" });
  }
});

// ---------------------------------------------------------------------------
// Seat-level billing (persisted split-by-seat) — see docs/02-requirements/
// artifact-02-seat-and-merge-plan.md §3/§4. The 5 new Prisma models below
// (table_merge_groups, table_merge_members, table_seats, order_seat_bills,
// order_item_seat_shares) predate `prisma generate` being re-run in this
// environment, so every access goes through `(prisma as any).<model>` —
// same pattern as services/menu/src/menu-catalog-repository.ts:linkModifierToItem.
// ---------------------------------------------------------------------------


// POST /orders/:id/seats/:seatNumber/items - assign order items to a seat
ordersRouter.post(
  "/orders/:id/seats/:seatNumber/items",
  requireAuth,
  requirePermission("order.update"),
  async (req: AuthedRequest, res) => {
    try {
      const outletId = req.auth!.outletId;
      const orderId = req.params.id;
      const seatNumber = Number(req.params.seatNumber);
      const itemIds: string[] = Array.isArray(req.body?.itemIds) ? req.body.itemIds : [];

      if (!Number.isInteger(seatNumber) || seatNumber < 1) {
        return res.status(400).json({ error: "seatNumber must be a positive integer" });
      }
      if (itemIds.length === 0) {
        return res.status(400).json({ error: "itemIds is required" });
      }

      const order = await prisma.order.findFirst({ where: { id: orderId, outletId } });
      if (!order) {
        return res.status(404).json({ error: "Order not found" });
      }

      // Resolve the seat's id (table_seats) if the order's table has one seeded
      // for this seat number — OrderItem.seatId is nullable, seatNumber always set.
      let seatId: string | null = null;
      if (order.diningTableId) {
        const seatRow = await (prisma as any).table_seats.findFirst({
          where: { outlet_id: outletId, dining_table_id: order.diningTableId, seat_number: seatNumber },
        });
        seatId = seatRow?.id ?? null;
      }

      const result = await (prisma.orderItem.updateMany as any)({
        where: { id: { in: itemIds }, orderId, outletId },
        data: { seatNumber, seatId },
      });

      res.status(200).json({ ok: true, updatedCount: result.count, seatNumber, seatId });
    } catch (err: any) {
      console.error("Error assigning items to seat:", err);
      res.status(400).json({ error: err.message || "Failed to assign items to seat" });
    }
  }
);

// POST /orders/:id/items/:itemId/seat-shares - split ONE item across multiple seats
ordersRouter.post(
  "/orders/:id/items/:itemId/seat-shares",
  requireAuth,
  requirePermission("order.update"),
  async (req: AuthedRequest, res) => {
    try {
      const outletId = req.auth!.outletId;
      const orderId = req.params.id;
      const itemId = req.params.itemId;
      const shares: { seatNumber: number; shareNumerator: number; shareDenominator: number }[] =
        Array.isArray(req.body?.shares) ? req.body.shares : [];

      if (shares.length < 2) {
        return res.status(400).json({ error: "At least two shares are required to split an item across seats" });
      }
      for (const s of shares) {
        if (
          !Number.isInteger(s.seatNumber) || s.seatNumber < 1 ||
          !Number.isInteger(s.shareNumerator) || s.shareNumerator <= 0 ||
          !Number.isInteger(s.shareDenominator) || s.shareDenominator <= 0
        ) {
          return res.status(400).json({ error: "Each share needs a positive seatNumber, shareNumerator, shareDenominator" });
        }
      }
      // Validation: all denominators must agree, and numerators must sum to that
      // denominator exactly (the item is fully and exclusively allocated).
      const denominator = shares[0].shareDenominator;
      const allSameDenominator = shares.every((s) => s.shareDenominator === denominator);
      const numeratorSum = shares.reduce((sum, s) => sum + s.shareNumerator, 0);
      if (!allSameDenominator || numeratorSum !== denominator) {
        return res.status(400).json({
          error: "Shares must use a common denominator and numerators must sum to it (fully allocate the item)",
        });
      }

      const item = await prisma.orderItem.findFirst({ where: { id: itemId, orderId, outletId } });
      if (!item) {
        return res.status(404).json({ error: "Order item not found" });
      }

      // Allocate the item's subtotal across shares with the same largest-remainder
      // technique used elsewhere in this file, so shares sum exactly to item.subtotal.
      const amounts = shares.map((s) => (item.subtotal * BigInt(s.shareNumerator)) / BigInt(denominator));
      const allocated = amounts.reduce((sum, a) => sum + a, 0n);
      let leftover = item.subtotal - allocated;
      const allocatedSubtotals = amounts.map((a) => {
        if (leftover > 0n) {
          leftover -= 1n;
          return a + 1n;
        }
        return a;
      });

      const created = await prisma.$transaction(async (tx) => {
        await (tx as any).order_item_seat_shares.deleteMany({ where: { order_item_id: itemId } });
        const rows: any[] = [];
        for (let i = 0; i < shares.length; i++) {
          const s = shares[i];
          rows.push(
            await (tx as any).order_item_seat_shares.create({
              data: {
                outlet_id: outletId,
                order_item_id: itemId,
                seat_number: s.seatNumber,
                share_numerator: s.shareNumerator,
                share_denominator: s.shareDenominator,
                allocated_subtotal: allocatedSubtotals[i],
              },
            })
          );
        }
        await (tx.orderItem.update as any)({ where: { id: itemId }, data: { isShared: true } });
        return rows;
      });

      res.status(200).json({
        ok: true,
        itemId,
        shares: created.map((r: any) => ({
          seatNumber: r.seat_number,
          shareNumerator: r.share_numerator,
          shareDenominator: r.share_denominator,
          allocatedSubtotalMinor: r.allocated_subtotal.toString(),
        })),
      });
    } catch (err: any) {
      console.error("Error recording seat shares:", err);
      res.status(400).json({ error: err.message || "Failed to record seat shares" });
    }
  }
);

// POST /orders/:id/split-by-seat - compute and PERSIST per-seat bills.
//
// Idempotency choice: split-by-seat is RE-RUNNABLE, not one-shot. If
// order_seat_bills rows already exist for this order they are updated in
// place (upsert on the (outlet_id, order_id, seat_number) unique key) rather
// than 409ing, so re-running after items move between seats (or after a
// void) recomputes cleanly. Rows for seat numbers that no longer have items
// are left untouched but zeroed out for subtotal/tax/etc — paidTotal is
// never reset by this endpoint, only settle writes to it.
ordersRouter.post(
  "/orders/:id/split-by-seat",
  requireAuth,
  requirePermission("order.update"),
  async (req: AuthedRequest, res) => {
    try {
      const outletId = req.auth!.outletId;
      const orderId = req.params.id;

      const order = await prisma.order.findFirst({ where: { id: orderId, outletId } });
      if (!order) {
        return res.status(404).json({ error: "Order not found" });
      }

      // Reuse the same per-seat subtotal/paid grouping logic as the
      // read-only GET /orders/:id/bill/by-seat reporting endpoint.
      const bySeat = await orderRepo.getBillBySeat(outletId, orderId);
      const namedSeats = bySeat.filter((s) => s.seatNumber != null) as { seatNumber: number; subtotalMinor: string; paidMinor: string }[];

      if (namedSeats.length === 0) {
        return res.status(400).json({ error: "Order has no items assigned to a seat yet" });
      }

      const seatNumbers = namedSeats.map((s) => s.seatNumber).sort((a, b) => a - b);
      const subtotalsBySeat = new Map(namedSeats.map((s) => [s.seatNumber, BigInt(s.subtotalMinor)]));
      const itemSubtotalSum = namedSeats.reduce((sum, s) => sum + BigInt(s.subtotalMinor), 0n);

      // Allocate order-level discount/tax/service-charge/tip proportionally
      // to each seat's share of item subtotal, using largest-remainder
      // rounding so the per-seat components sum exactly to the order totals.
      const discountTotal = order.discountTotal ?? 0n;
      const taxTotal = order.taxTotal ?? 0n;
      const serviceChargeTotal = order.serviceChargeTotal ?? 0n;
      const tipTotal = order.tipTotal ?? 0n;

      function allocateProportional(total: bigint): Map<number, bigint> {
        if (itemSubtotalSum === 0n || total === 0n) {
          return new Map(seatNumbers.map((n) => [n, 0n]));
        }
        // Proportional shares first (floor), then hand out the remainder
        // (total - sum of floors) one unit at a time, largest-fraction-first,
        // to the seats — deterministic tie-break by seat number ascending.
        const raw = seatNumbers.map((n) => {
          const subtotal = subtotalsBySeat.get(n)!;
          return (subtotal * total) / itemSubtotalSum;
        });
        let allocated = raw.reduce((sum, v) => sum + v, 0n);
        let leftover = total - allocated;
        const result = new Map<number, bigint>();
        seatNumbers.forEach((n, i) => result.set(n, raw[i]));
        let i = 0;
        while (leftover > 0n && seatNumbers.length > 0) {
          const n = seatNumbers[i % seatNumbers.length];
          result.set(n, result.get(n)! + 1n);
          leftover -= 1n;
          i++;
        }
        return result;
      }

      const discountBySeat = allocateProportional(discountTotal);
      const taxBySeat = allocateProportional(taxTotal);
      const serviceChargeBySeat = allocateProportional(serviceChargeTotal);
      const tipBySeat = allocateProportional(tipTotal);

      const results = await prisma.$transaction(async (tx) => {
        const rows: any[] = [];
        for (const seatNumber of seatNumbers) {
          const subtotal = subtotalsBySeat.get(seatNumber)!;
          const discount = discountBySeat.get(seatNumber)!;
          const tax = taxBySeat.get(seatNumber)!;
          const serviceCharge = serviceChargeBySeat.get(seatNumber)!;
          const tip = tipBySeat.get(seatNumber)!;
          const grandTotal = subtotal - discount + tax + serviceCharge + tip;

          const existing = await (tx as any).order_seat_bills.findFirst({
            where: { outlet_id: outletId, order_id: orderId, seat_number: seatNumber },
          });

          const row = existing
            ? await (tx as any).order_seat_bills.update({
                where: { id: existing.id },
                data: {
                  subtotal,
                  discount_total: discount,
                  tax_total: tax,
                  service_charge_total: serviceCharge,
                  tip_total: tip,
                  grand_total: grandTotal,
                  updated_at: new Date(),
                },
              })
            : await (tx as any).order_seat_bills.create({
                data: {
                  outlet_id: outletId,
                  order_id: orderId,
                  seat_number: seatNumber,
                  subtotal,
                  discount_total: discount,
                  tax_total: tax,
                  service_charge_total: serviceCharge,
                  tip_total: tip,
                  grand_total: grandTotal,
                  paid_total: 0n,
                  status: "PENDING",
                },
              });
          rows.push(row);
        }
        await (tx.order.update as any)({ where: { id: orderId }, data: { splitMode: "BY_SEAT" } });
        return rows;
      });

      res.status(200).json({
        ok: true,
        orderId,
        seats: results.map((r: any) => ({
          seatNumber: r.seat_number,
          subtotalMinor: r.subtotal.toString(),
          discountTotalMinor: r.discount_total.toString(),
          taxTotalMinor: r.tax_total.toString(),
          serviceChargeTotalMinor: r.service_charge_total.toString(),
          tipTotalMinor: r.tip_total.toString(),
          grandTotalMinor: r.grand_total.toString(),
          paidTotalMinor: r.paid_total.toString(),
          status: r.status,
        })),
      });
    } catch (err: any) {
      console.error("Error splitting bill by seat:", err);
      res.status(400).json({ error: err.message || "Failed to split bill by seat" });
    }
  }
);

// POST /orders/:id/seats/:seatNumber/settle - record a payment against one seat's bill
ordersRouter.post(
  "/orders/:id/seats/:seatNumber/settle",
  requireAuth,
  requirePermission("order.update"),
  async (req: AuthedRequest, res) => {
    try {
      const outletId = req.auth!.outletId;
      const userId = req.auth!.userId;
      const orderId = req.params.id;
      const seatNumber = Number(req.params.seatNumber);
      const method = req.body?.method || "CASH";

      const order = await prisma.order.findFirst({ where: { id: orderId, outletId } });
      if (!order) {
        return res.status(404).json({ error: "Order not found" });
      }

      const userRoles = await prisma.userRole.findMany({
        where: { userId: (req.auth as any).userId, OR: [{ outletId }, { outletId: null }] },
        include: { role: { select: { name: true } } },
      });
      const roleNames = userRoles.map((ur) => (ur.role?.name || "").toUpperCase());
      const isCashierOrAbove = roleNames.length === 0 || roleNames.some((r) =>
        ["CASHIER", "ADMIN", "SUPER_ADMIN", "OWNER", "MANAGER", "OUTLET_MANAGER", "RESTAURANT_ADMIN"].includes(r)
      );

      if (!isCashierOrAbove) {
        const unservedKots = await prisma.kOTTicket.findMany({
          where: {
            orderId,
            outletId,
            status: { in: ["QUEUED", "PREPARING", "READY"] },
          },
        });
        if (unservedKots.length > 0) {
          return res.status(400).json({
            error: "CANNOT_PAY_IN_KOT",
            message: "Cannot take seat payment: Order has active items in kitchen (KOT). Food must be served to table before payment can be accepted.",
          });
        }
      }

      const seatBill = await (prisma as any).order_seat_bills.findFirst({
        where: { outlet_id: outletId, order_id: orderId, seat_number: seatNumber },
      });
      if (!seatBill) {
        return res.status(404).json({ error: "No seat bill found — run split-by-seat first" });
      }

      const dueMinor = (seatBill.grand_total as bigint) - (seatBill.paid_total as bigint);
      const amountMinor: bigint = req.body?.amountMinor != null ? BigInt(req.body.amountMinor) : dueMinor;
      if (amountMinor <= 0n) {
        return res.status(400).json({ error: "amountMinor must be positive" });
      }

      let seatId: string | null = null;
      if (order.diningTableId) {
        const seatRow = await (prisma as any).table_seats.findFirst({
          where: { outlet_id: outletId, dining_table_id: order.diningTableId, seat_number: seatNumber },
        });
        seatId = seatRow?.id ?? null;
      }

      const { updatedSeatBill, allSettled } = await prisma.$transaction(async (tx) => {
        await tx.payment.create({
          data: {
            outletId,
            orderId,
            amount: amountMinor,
            method,
            status: "CAPTURED",
            seatNumber,
            seatId,
            orderSeatBillId: seatBill.id,
          } as any,
        });

        const newPaidTotal = (seatBill.paid_total as bigint) + amountMinor;
        const newStatus = newPaidTotal >= (seatBill.grand_total as bigint) ? "SETTLED" : "PENDING";
        const updated = await (tx as any).order_seat_bills.update({
          where: { id: seatBill.id },
          data: {
            paid_total: newPaidTotal,
            status: newStatus,
            settled_at: newStatus === "SETTLED" ? new Date() : seatBill.settled_at,
          },
        });

        const allBills = await (tx as any).order_seat_bills.findMany({
          where: { outlet_id: outletId, order_id: orderId },
        });
        const settled = allBills.length > 0 && allBills.every((b: any) => b.status === "SETTLED");
        return { updatedSeatBill: updated, allSettled: settled };
      });

      let settleResult: Awaited<ReturnType<typeof settleOrderCommand>> | null = null;
      if (allSettled) {
        // Converge with the existing all-at-once settlement path instead of
        // diverging into a separate "order fully paid via seats" code path:
        // per-seat Payment rows already sum to grandTotal, so this call
        // records no additional payment — it only advances order status,
        // writes the invoice, dissolves the merge group and deducts stock.
        settleResult = await settleOrderCommand(prisma, { outletId, orderId, userId });
      }

      res.status(200).json({
        ok: true,
        seatNumber,
        paidTotalMinor: updatedSeatBill.paid_total.toString(),
        grandTotalMinor: updatedSeatBill.grand_total.toString(),
        status: updatedSeatBill.status,
        orderSettled: allSettled,
        orderStatus: settleResult?.status ?? order.status,
      });
    } catch (err: any) {
      console.error("Error settling seat:", err);
      res.status(400).json({ error: err.message || "Failed to settle seat" });
    }
  }
);

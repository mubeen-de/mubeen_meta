import type { PrismaClient } from "@prisma/client";
import { transitionOrder, PrismaOrderRepository } from "@kapmeta/orders";
import type { OrderStatus } from "@kapmeta/shared-types/orders";
import { deductBomStockForOrder } from "./inventory-depletion";
import { dissolveMergeGroupForTable } from "./table-merge";

export interface SettleOrderInput {
  outletId: string;
  orderId: string;
  userId: string;
  paymentMethod?: string;
  amountPaidMinor?: bigint | string | number;
  payments?: { method: string; amountMinor: bigint | string | number }[];
  customerId?: string;
  customerPhone?: string;
  customerName?: string;
}

export function isValidCustomerPhone(phone?: string | null): boolean {
  const raw = String(phone || "").trim();
  if (!raw || raw.startsWith("cust-")) return false;
  const digits = raw.replace(/\D/g, "");
  return digits.length >= 10;
}

export function hasDuePayment(
  paymentMethod?: string,
  payments?: { method: string; amountMinor?: bigint | string | number }[]
): boolean {
  if (Array.isArray(payments) && payments.length > 0) {
    return payments.some(
      (p) => String(p.method || "").trim().toUpperCase() === "DUE" && BigInt(p.amountMinor ?? 0) > 0n
    );
  }
  return String(paymentMethod || "").trim().toUpperCase() === "DUE";
}

export async function resolveOrCreateCustomer(
  prisma: PrismaClient,
  outletId: string,
  opts: {
    customerId?: string;
    customerPhone?: string;
    customerName?: string;
    allowSyntheticPhone?: boolean;
  }
): Promise<{ customerId: string; phone: string; name: string | null } | null> {
  const rawPhone = String(opts.customerPhone || "").trim();
  const cleanName = String(opts.customerName || "").trim();

  if (opts.customerId) {
    const existingById = await prisma.customer.findUnique({
      where: { id: opts.customerId },
      select: { id: true, phone: true, name: true },
    });
    if (existingById) {
      if (rawPhone && (!existingById.phone || existingById.phone.startsWith("cust-"))) {
        const updated = await prisma.customer.update({
          where: { id: existingById.id },
          data: {
            phone: rawPhone,
            ...(cleanName && (!existingById.name || existingById.name === "Guest") ? { name: cleanName } : {}),
          },
          select: { id: true, phone: true, name: true },
        }).catch(() => existingById);
        return { customerId: updated.id, phone: updated.phone, name: updated.name };
      }
      if (!rawPhone) {
        return { customerId: existingById.id, phone: existingById.phone, name: existingById.name };
      }
    }
  }

  const phoneToUse = rawPhone || (opts.allowSyntheticPhone && cleanName ? `cust-${Date.now()}` : "");
  if (!phoneToUse) return null;

  const outlet = await prisma.outlet.findUnique({
    where: { id: outletId },
    select: { organizationId: true },
  });
  const organization_id = outlet?.organizationId || "11111111-1111-1111-1111-111111111111";

  const existingCust = await prisma.customer.findFirst({
    where: {
      OR: [
        { organization_id, phone: phoneToUse },
        { phone: phoneToUse },
      ],
    },
    select: { id: true, phone: true, name: true },
  });

  if (existingCust) {
    if (cleanName && (!existingCust.name || existingCust.name === "Guest")) {
      const updated = await prisma.customer.update({
        where: { id: existingCust.id },
        data: { name: cleanName },
        select: { id: true, phone: true, name: true },
      }).catch(() => existingCust);
      return { customerId: updated.id, phone: updated.phone, name: updated.name };
    }
    return { customerId: existingCust.id, phone: existingCust.phone, name: existingCust.name };
  }

  const created = await prisma.customer.create({
    data: {
      organization_id,
      outletId,
      phone: phoneToUse,
      name: cleanName || "Guest",
    },
    select: { id: true, phone: true, name: true },
  });
  return { customerId: created.id, phone: created.phone, name: created.name };
}

export interface SettleOrderResult {
  ok: true;
  orderId: string;
  status: string;
  invoiceNumber: string;
  alreadySettled: boolean;
}

const DINE_CHAIN: OrderStatus[] = [
  "CONFIRMED",
  "KOT_CREATED",
  "IN_PREPARATION",
  "READY",
  "SERVED",
  "COMPLETED",
];

const TAKEAWAY_CHAIN: OrderStatus[] = [
  "CONFIRMED",
  "KOT_CREATED",
  "IN_PREPARATION",
  "READY",
  "HANDED_OVER",
  "COMPLETED",
];

async function enqueueOutbox(
  prisma: PrismaClient,
  outletId: string,
  eventType: string,
  payload: Record<string, unknown>
): Promise<void> {
  try {
    await prisma.outboxEvent.create({
      data: { outletId, eventType, payload: payload as object },
    });
  } catch (err) {
    console.error("outbox enqueue failed", eventType, err);
  }
}

async function nextInvoiceNumber(prisma: PrismaClient, outletId: string): Promise<string> {
  const year = new Date().getFullYear();
  const count = await prisma.invoice.count({
    where: { outletId, invoiceNumber: { startsWith: `INV-${year}-` } },
  });
  return `INV-${year}-${String(count + 1).padStart(5, "0")}`;
}

export async function settleOrderCommand(
  prisma: PrismaClient,
  input: SettleOrderInput
): Promise<SettleOrderResult> {
  const { outletId, orderId, userId } = input;
  const orderRepo = new PrismaOrderRepository(prisma);

  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { orderItems: true },
  });
  if (!order || order.outletId !== outletId) {
    throw new Error("Order not found");
  }

  const existingInvoice = await prisma.invoice.findFirst({ where: { orderId } }).catch(() => null);
  if (order.status === "COMPLETED") {

    const existingPays = await prisma.payment.findMany({
      where: { orderId, outletId, status: "CAPTURED" },
    });
    const alreadyPaid = existingPays.reduce((sum, p) => sum + p.amount, 0n);
    let invoice = existingInvoice;
    let invoiceNumber = invoice?.invoiceNumber;
    if (!invoice) {
      invoiceNumber = await nextInvoiceNumber(prisma, outletId);
      invoice = await prisma.invoice.create({
        data: {
          outletId,
          orderId,
          invoiceNumber,
          amount: order.grandTotal,
          taxAmount: order.taxTotal ?? 0n,
        },
      });
    }
    if (!order.settledAt) {
      await prisma.order.update({
        where: { id: orderId },
        data: { settledAt: new Date() },
      });
    }
    // Cleanly transition any unserved KOTs to SERVED so no ghost tickets linger in kitchen
    await prisma.kOTTicket.updateMany({
      where: {
        orderId,
        outletId,
        status: { in: ["QUEUED", "PREPARING", "READY"] },
      },
      data: {
        status: "SERVED",
        servedAt: new Date(),
      },
    }).catch(() => undefined);
    const dissolved = order.diningTableId
      ? await dissolveMergeGroupForTable(prisma, outletId, order.diningTableId)
      : { ids: [] as string[], numbers: [] as string[] };
    if (order.diningTableId) {
      await prisma.diningTable.update({
        where: { id: order.diningTableId },
        data: { status: "VACANT", mergeGroupId: null, mergePrimaryTableId: null },
      }).catch(() => undefined);
    }
    const bom = await deductBomStockForOrder(orderId, outletId, prisma, userId, "ORDER_SETTLED");
    await enqueueOutbox(prisma, outletId, "order.settled", {
      orderId,
      invoiceNumber: invoice.invoiceNumber || invoiceNumber || "",
      paymentMethod: input.paymentMethod || null,
      amountMinor: alreadyPaid.toString(),
    });
    import("../websockets").then(({ broadcast }) => {
      broadcast(outletId, "finance.order_settled", {
        orderId,
        outletId,
        paymentMethod: input.paymentMethod || null,
        amountMinor: alreadyPaid.toString(),
        invoiceNumber: invoice!.invoiceNumber || invoiceNumber || "",
      });
      broadcast(outletId, "table.unmerged", { tableIds: dissolved.ids, orderId });
      const vacantIds = dissolved.ids.length > 0
        ? dissolved.ids
        : (order.diningTableId ? [order.diningTableId] : []);
      for (const id of vacantIds) {
        broadcast(outletId, "table.status_updated", { tableId: id, orderId, status: "VACANT" });
      }
      if (bom.deductedCount > 0) {
        broadcast(outletId, "inventory.stock_updated", { orderId, deductedCount: bom.deductedCount });
      }
    }).catch(() => undefined);
    return {
      ok: true,
      orderId,
      status: "COMPLETED",
      invoiceNumber: invoice.invoiceNumber || invoiceNumber || "",
      alreadySettled: true,
    };
  }
  if (order.status === "CANCELLED" || order.status === "FAILED") {
    throw new Error(`Cannot settle order in status ${order.status}`);
  }

  // Cashiers/Managers/Admins can settle and accept payment at any time.
  // Waitstaff cannot settle if items are still unserved in the kitchen.
  const userRoles = input.userId ? await prisma.userRole.findMany({
    where: { userId: input.userId, OR: [{ outletId }, { outletId: null }] },
    include: { role: { select: { name: true } } },
  }) : [];
  const roleNames = userRoles.map((ur) => (ur.role?.name || "").toUpperCase());
  const isCashierOrAbove = !input.userId || roleNames.length === 0 || roleNames.some((r) =>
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
      throw new Error(
        `Cannot take payment or settle bill: Order has ${unservedKots.length} unserved KOT item(s) in kitchen. All items must be marked as served to table before payment can be accepted.`
      );
    }
  }

  const resolvedCustomer = await resolveOrCreateCustomer(prisma, outletId, {
    customerId: input.customerId || order.customerId || undefined,
    customerPhone: input.customerPhone,
    customerName: input.customerName,
    allowSyntheticPhone: false,
  });

  if (hasDuePayment(input.paymentMethod, input.payments) && !isValidCustomerPhone(resolvedCustomer?.phone)) {
    const err: any = new Error("Customer phone number (at least 10 digits) is required for Due / Credit payment.");
    err.statusCode = 400;
    throw err;
  }

  if (resolvedCustomer?.customerId && resolvedCustomer.customerId !== order.customerId) {
    await prisma.order.update({
      where: { id: orderId },
      data: { customerId: resolvedCustomer.customerId },
    });
    order.customerId = resolvedCustomer.customerId;
  }

  const isTakeaway = order.orderType === "PICKUP" || String(order.orderType) === "TAKEAWAY";
  const statusChain = isTakeaway ? TAKEAWAY_CHAIN : DINE_CHAIN;
  const terminal = new Set(["COMPLETED", "CANCELLED", "FAILED"]);

  for (const targetStatus of statusChain) {
    const fresh = await prisma.order.findUnique({ where: { id: orderId } });
    if (!fresh || terminal.has(fresh.status)) break;
    const currentIdx = statusChain.indexOf(fresh.status as OrderStatus);
    const targetIdx = statusChain.indexOf(targetStatus);
    if (currentIdx >= 0 && currentIdx >= targetIdx) continue;
    const result = await transitionOrder(orderId, targetStatus, orderRepo, userId);
    if (!result.ok) {
      console.error(`Settlement transition ${fresh.status} -> ${targetStatus} failed`, result);
    }
  }

  const splitPays = Array.isArray(input.payments) && input.payments.length > 0
    ? input.payments.map((p) => ({ method: p.method, amount: BigInt(p.amountMinor) }))
    : (input.paymentMethod
      ? [{ method: input.paymentMethod, amount: input.amountPaidMinor != null ? BigInt(input.amountPaidMinor) : order.grandTotal }]
      : []);
  const payAmount = splitPays.reduce((sum, p) => sum + p.amount, 0n);
  const payMethod = splitPays.length > 1 ? "SPLIT" : (splitPays[0]?.method || input.paymentMethod);

  const existingPays = await prisma.payment.findMany({
    where: { orderId, outletId, status: "CAPTURED" },
  });
  const alreadyPaid = existingPays.reduce((sum, p) => sum + p.amount, 0n);
  let remainingToRecord = alreadyPaid;
  for (const p of splitPays) {
    if (remainingToRecord >= order.grandTotal) break;
    const chunk = remainingToRecord + p.amount > order.grandTotal
      ? order.grandTotal - remainingToRecord
      : p.amount;
    if (chunk <= 0n) continue;
    await orderRepo.recordPayment(outletId, orderId, chunk, p.method, userId);
    remainingToRecord += chunk;
    if (String(p.method).toUpperCase() === "CASH") {
      const activeDrawer = await prisma.cash_drawer_sessions.findFirst({
        where: { outlet_id: outletId, status: "OPEN" },
        orderBy: { opened_at: "desc" },
      });
      if (activeDrawer) {
        await prisma.cash_drawer_sessions.update({
          where: { id: activeDrawer.id },
          data: {
            expected_close_balance_minor: { increment: chunk },
            updated_at: new Date(),
          },
        });
      }
    }
  }

  let invoice = await prisma.invoice.findFirst({ where: { orderId } });
  let invoiceNumber = invoice?.invoiceNumber;
  if (!invoice) {
    invoiceNumber = await nextInvoiceNumber(prisma, outletId);
    invoice = await prisma.invoice.create({
      data: {
        outletId,
        orderId,
        invoiceNumber,
        amount: order.grandTotal,
        taxAmount: order.taxTotal ?? 0n,
      },
    });
  }

  await prisma.order.update({
    where: { id: orderId },
    data: { settledAt: new Date() },
  });

  // Cleanly transition any unserved KOTs to SERVED so no ghost tickets linger in kitchen
  await prisma.kOTTicket.updateMany({
    where: {
      orderId,
      outletId,
      status: { in: ["QUEUED", "PREPARING", "READY"] },
    },
    data: {
      status: "SERVED",
      servedAt: new Date(),
    },
  }).catch(() => undefined);

  const dissolved = order.diningTableId
    ? await dissolveMergeGroupForTable(prisma, outletId, order.diningTableId)
    : { ids: [] as string[], numbers: [] as string[] };
  if (order.diningTableId) {
    await prisma.diningTable.update({
      where: { id: order.diningTableId },
      data: { status: "VACANT", mergeGroupId: null, mergePrimaryTableId: null },
    }).catch(() => undefined);
  }

  const bom = await deductBomStockForOrder(orderId, outletId, prisma, userId, "ORDER_SETTLED");

  if (order.customerId) {
    const outlet = await prisma.outlet.findUnique({ where: { id: outletId } });
    const paisePerPoint = (outlet as any)?.loyaltyPaisePerPoint;
    if (paisePerPoint && paisePerPoint > 0n) {
      const pointsEarned = Number(payAmount / paisePerPoint);
      if (pointsEarned > 0) {
        await prisma.customer.update({
          where: { id: order.customerId },
          data: { loyaltyPoints: { increment: pointsEarned } },
        }).catch(() => undefined);
        await prisma.loyalty_accounts.upsert({
          where: { customer_id: order.customerId },
          update: { balance: { increment: pointsEarned }, updated_at: new Date() },
          create: {
            customer_id: order.customerId,
            balance: pointsEarned,
            tier: "SILVER",
          },
        }).catch(() => undefined);
      }
    }
  }

  await enqueueOutbox(prisma, outletId, "order.settled", {
    orderId,
    invoiceNumber: invoice.invoiceNumber || invoiceNumber || "",
    paymentMethod: payMethod || null,
    amountMinor: payAmount.toString(),
  });

  import("../websockets").then(({ broadcast }) => {
    broadcast(outletId, "finance.order_settled", {
      orderId,
      outletId,
      paymentMethod: payMethod,
      amountMinor: payAmount.toString(),
      invoiceNumber: invoice!.invoiceNumber || invoiceNumber || "",
    });
    broadcast(outletId, "table.status_updated", {
      tableId: order.diningTableId,
      orderId,
      status: "VACANT",
    });
    for (const id of dissolved.ids) {
      if (id !== order.diningTableId) {
        broadcast(outletId, "table.status_updated", { tableId: id, orderId, status: "VACANT" });
      }
    }
    if (dissolved.ids.length > 0) {
      broadcast(outletId, "table.unmerged", { tableIds: dissolved.ids, orderId });
    }
    if (bom.deductedCount > 0) {
      broadcast(outletId, "inventory.stock_updated", { orderId, deductedCount: bom.deductedCount });
    }
    broadcast(outletId, "kot.status_updated", { orderId, status: "SERVED" });
  }).catch(() => undefined);

  return {
    ok: true,
    orderId,
    status: "COMPLETED",
    invoiceNumber: invoice.invoiceNumber || invoiceNumber || "",
    alreadySettled: false,
  };
}

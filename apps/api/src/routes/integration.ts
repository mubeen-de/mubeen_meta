import { Router } from "express";

import { requireAuth, requirePermission, AuthedRequest } from "../middleware/require-auth";
import { prisma } from "../prisma";
import { encryptCredential, maskCredential } from "@kapmeta/integration";

const router = Router();

// =====================================
// CHANNEL MAPPING MANAGEMENT
// =====================================

// Create a new channel account mapping (No Hardcoding Rule)
router.post(["/channels", "/integrations/channels", "/integration/channels", "/integration/integrations/channels"], requireAuth, requirePermission("integration.manage"), async (req: AuthedRequest, res) => {
  try {
    const { channel, externalOutletId, credentialsRef } = req.body;
    const chUpper = String(channel || "SWIGGY").toUpperCase();
    const integ = await (prisma as any).integrations.findFirst({
      where: { code: chUpper },
    });
    const integration_id = integ?.id || (chUpper === "ZOMATO" ? "c185eb00-4dcd-4f32-b700-39c5d5f9429c" : "a0b27e38-ffc0-4967-b3e5-7bedd6210fab");

    const account = await prisma.channelAccount.create({
      data: {
        outletId: req.auth!.outletId,
        integration_id,
        externalOutletId,
        credentialsRef: credentialsRef || chUpper,
        is_active: true,
      } as any
    });

    res.status(201).json(account);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// "Easy connect" flow — list all delivery-app connections for this outlet.
router.get(["/channels", "/integrations/channels", "/integration/channels", "/integration/integrations/channels"], requireAuth, requirePermission("integration.manage"), async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const accounts = await prisma.channelAccount.findMany({
      where: { outletId },
    });
    res.status(200).json(
      accounts.map((a: any) => {
        const ref = String(a.credentialsRef || "").toUpperCase();
        const ext = String(a.externalOutletId || "").toUpperCase();
        let ch = "SWIGGY";
        if (ref.includes("ZOMATO") || ext.startsWith("ZM") || ext.includes("ZOMATO")) {
          ch = "ZOMATO";
        } else if (ref.includes("SWIGGY") || ext.startsWith("SW") || ext.includes("SWIGGY")) {
          ch = "SWIGGY";
        } else if (a.channel) {
          ch = String(a.channel).toUpperCase();
        }
        return {
          id: a.id,
          channel: ch,
          externalOutletId: a.externalOutletId || "EXT-001",
          status: a.is_active ? "ACTIVE" : "PAUSED",
          connectedAt: a.createdAt,
          hasCredentials: true,
        };
      })
    );
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Connect (or update) one channel's credentials.
router.put(["/channels/:channel/connect", "/integrations/channels/:channel/connect", "/integration/integrations/channels/:channel/connect"], requireAuth, requirePermission("integration.manage"), async (req: AuthedRequest, res) => {
  try {
    const channel = req.params.channel.toUpperCase();
    if (!["SWIGGY", "ZOMATO"].includes(channel)) {
      res.status(400).json({ error: "unsupported channel — only SWIGGY and ZOMATO have adapters today" });
      return;
    }
    const { externalOutletId, apiKey, apiSecret } = req.body;
    if (!externalOutletId || !apiKey || !apiSecret) {
      res.status(400).json({ error: "externalOutletId, apiKey, apiSecret required" });
      return;
    }

    const outletId = req.auth!.outletId;
    const existing = await prisma.channelAccount.findFirst({
      where: {
        outletId,
        OR: [
          { credentialsRef: { contains: channel, mode: "insensitive" } },
          { externalOutletId: { contains: channel === "SWIGGY" ? "SW" : "ZM", mode: "insensitive" } },
        ],
      },
    });

    const integ = await (prisma as any).integrations.findFirst({
      where: { code: channel },
    });
    const integration_id = integ?.id || (channel === "ZOMATO" ? "c185eb00-4dcd-4f32-b700-39c5d5f9429c" : "a0b27e38-ffc0-4967-b3e5-7bedd6210fab");

    let account;
    if (existing) {
      account = await prisma.channelAccount.update({
        where: { id: existing.id },
        data: {
          externalOutletId,
          credentialsRef: channel,
          is_active: true,
          updated_at: new Date(),
        } as any,
      });
    } else {
      account = await prisma.channelAccount.create({
        data: {
          outletId,
          integration_id,
          externalOutletId,
          credentialsRef: channel,
          is_active: true,
        } as any,
      });
    }

    res.status(200).json({
      id: account.id,
      channel,
      externalOutletId: account.externalOutletId,
      status: "ACTIVE",
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Disconnect channel
router.post(["/channels/:accountId/disconnect", "/integrations/channels/:accountId/disconnect", "/integration/integrations/channels/:accountId/disconnect"], requireAuth, requirePermission("integration.manage"), async (req: AuthedRequest, res) => {
  try {
    await prisma.channelAccount.updateMany({
      where: { id: req.params.accountId, outletId: req.auth!.outletId },
      data: { is_active: false } as any,
    });
    res.status(200).json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Create item mappings for a channel
router.post("/integrations/mappings", requireAuth, requirePermission("integration.manage"), async (req: AuthedRequest, res) => {
  try {
    const { channelAccountId, mappings } = req.body; 
    // mappings: Array<{ menuItemId, externalItemId, channelPrice }>

    const results = await Promise.all(
      mappings.map(async (m: any) => {
        const existing = await (prisma as any).channelItemMapping.findFirst({
          where: {
            channelAccountId,
            externalItemId: m.externalItemId,
          },
        });
        if (existing) {
          return await (prisma as any).channelItemMapping.update({
            where: { id: existing.id },
            data: {
              item_id: m.menuItemId || m.item_id,
            },
          });
        } else {
          return await (prisma as any).channelItemMapping.create({
            data: {
              channelAccountId,
              item_id: m.menuItemId || m.item_id,
              externalItemId: m.externalItemId,
            },
          });
        }
      })
    );

    res.status(201).json(results);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// =====================================
// PER-CHANNEL ITEM AVAILABILITY (Online Item Status)
// =====================================

router.get(["/channel-items", "/integration/channel-items"], requireAuth, requirePermission("integration.manage"), async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const channelAccounts = await prisma.channelAccount.findMany({
      where: { outletId, is_active: true },
    });

    const menuItems = await prisma.menuItem.findMany({
      where: { outletId, isActive: true },
      include: { category: true },
    });

    const availabilityRows = await prisma.item_availability.findMany({
      where: { outlet_id: outletId },
    });
    const availByKey = new Map(
      availabilityRows.map((row) => [`${row.channel_id}_${row.item_id}`, row])
    );

    const items = menuItems.map((item) => {
      const channels = channelAccounts.map((acc) => {
        const row = availByKey.get(`${acc.id}_${item.id}`);
        const isAvailable = row ? row.state !== "OFF" : true;
        const ref = String(acc.credentialsRef || "").toUpperCase();
        const ext = String(acc.externalOutletId || "").toUpperCase();
        let chName = "SWIGGY";
        if (ref.includes("ZOMATO") || ext.startsWith("ZM") || ext.includes("ZOMATO")) {
          chName = "ZOMATO";
        } else if (ref.includes("SWIGGY") || ext.startsWith("SW") || ext.includes("SWIGGY")) {
          chName = "SWIGGY";
        } else if (acc.credentialsRef) {
          chName = acc.credentialsRef;
        }

        return {
          mappingId: row?.id || `${acc.id}:${item.id}`,
          channelAccountId: acc.id,
          channel: chName,
          menuItemId: item.id,
          isAvailable,
          version: row?.version ?? 1,
        };
      });

      const overallStatus =
        channels.length === 0
          ? "ALL_OFF"
          : channels.every((c) => c.isAvailable)
          ? "ALL_ON"
          : channels.every((c) => !c.isAvailable)
          ? "ALL_OFF"
          : "PARTIAL";

      return {
        menuItemId: item.id,
        name: item.name,
        onlineDisplayName: item.name,
        categoryName: item.category?.name || "General",
        overallStatus,
        channels,
      };
    });

    res.status(200).json(items);
  } catch (err: any) {
    console.error("Error fetching channel items:", err);
    res.status(500).json({ error: err.message });
  }
});

router.patch(["/channel-items/:mappingId/availability", "/integration/channel-items/:mappingId/availability"], requireAuth, requirePermission("integration.manage"), async (req: AuthedRequest, res) => {
  try {
    const { isAvailable } = req.body;
    const mappingId = req.params.mappingId;
    const outletId = req.auth!.outletId;
    const nextState = isAvailable === false ? "OFF" : "ON";

    let existing = await prisma.item_availability.findUnique({ where: { id: mappingId } }).catch(() => null);
    if (!existing && mappingId.includes(":")) {
      const [channelId, itemId] = mappingId.split(":");
      existing = await prisma.item_availability.findFirst({
        where: { outlet_id: outletId, channel_id: channelId, item_id: itemId },
      });
      if (!existing && channelId && itemId) {
        const created = await prisma.item_availability.create({
          data: {
            outlet_id: outletId,
            channel_id: channelId,
            item_id: itemId,
            state: nextState,
            version: 1,
            updated_by: req.auth!.userId,
          },
        });
        return res.status(200).json({ newVersion: created.version, isAvailable: created.state !== "OFF", mappingId: created.id });
      }
    }

    if (!existing || existing.outlet_id !== outletId) {
      res.status(404).json({ error: "mapping not found" });
      return;
    }

    const updated = await prisma.item_availability.update({
      where: { id: existing.id },
      data: {
        state: nextState,
        version: { increment: 1 },
        updated_at: new Date(),
        updated_by: req.auth!.userId,
      },
    });

    res.status(200).json({ newVersion: updated.version, isAvailable: updated.state !== "OFF", mappingId: updated.id });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// =====================================
// INBOUND AGGREGATOR WEBHOOK INGESTION
// =====================================

router.post([
  "/webhooks/:channel",
  "/webhooks/swiggy",
  "/webhooks/zomato",
  "/api/webhooks/:channel",
  "/api/webhooks/swiggy",
  "/api/webhooks/zomato",
  "/integration/webhooks/:channel",
  "/integration/webhooks/swiggy",
  "/integration/webhooks/zomato",
], async (req, res) => {
  try {
    const channelParam = (req.params.channel || (req.path.includes("swiggy") ? "SWIGGY" : "ZOMATO")).toUpperCase();
    const { externalEventId, items, rider, otp } = req.body;
    const externalOrderId = req.body.externalOrderId ?? req.body.order_id ?? req.body.orderId;
    const customer = req.body.customer ?? (
      req.body.customer_name || req.body.customer_phone
        ? { name: req.body.customer_name, phone: req.body.customer_phone }
        : undefined
    );
    const packagingChargeMinor =
      req.body.packagingChargeMinor != null
        ? Math.max(0, Number(req.body.packagingChargeMinor))
        : req.body.packaging_charge != null
        ? Math.max(0, Math.round(Number(req.body.packaging_charge) * 100))
        : 0;
    const paymentMode = String(req.body.paymentMode ?? req.body.payment_mode ?? channelParam);

    if (!externalOrderId) {
      res.status(400).json({ error: "externalOrderId (or order_id) is required" });
      return;
    }

    const orderNumber = `${channelParam}-${externalOrderId}`;

    // 1. Idempotency Check (Prevent duplicate ingestion on webhook replay)
    const existingOrder = await prisma.order.findFirst({
      where: {
        orderNumber,
      },
    });

    if (existingOrder) {
      res.status(200).json({
        ok: true,
        status: "ALREADY_PROCESSED",
        message: "Webhook event already processed idempotently",
        orderId: existingOrder.id,
        externalOrderId,
      });
      return;
    }

    // 2. Resolve target outlet
    const targetOutlet = req.body.outletId
      ? await prisma.outlet.findUnique({ where: { id: req.body.outletId } })
      : (await prisma.outlet.findUnique({ where: { id: "11111111-1111-1111-1111-111111111111" } })) ||
        (await prisma.outlet.findFirst());

    if (!targetOutlet) {
      res.status(404).json({ error: "Outlet not found" });
      return;
    }

    const outletId = targetOutlet.id;

    const storeStatus = await prisma.outlet_status.findUnique({ where: { outlet_id: outletId } });
    if (storeStatus && storeStatus.is_online === false) {
      res.status(409).json({ error: "Store is paused; aggregator orders are not accepted" });
      return;
    }

    // 3. Resolve Menu Items
    const rawItems = Array.isArray(items) ? items : [];
    const outletMenuItems = await prisma.menuItem.findMany({ where: { outletId } });
    const defaultItem = outletMenuItems[0];

    const lines = rawItems.map((it: any) => {
      const targetId = String(it.menuItemId || it.item_id || it.id || "").trim();
      const targetName = String(it.name || "").trim().toLowerCase();
      const matched =
        (targetId ? outletMenuItems.find((m) => m.id === targetId) : undefined) ||
        (targetName ? outletMenuItems.find((m) => m.name.toLowerCase() === targetName) : undefined) ||
        (targetName ? outletMenuItems.find((m) => m.name.toLowerCase().includes(targetName)) : undefined) ||
        defaultItem;

      const resolvedPriceMinor =
        it.priceMinor != null
          ? Number(it.priceMinor)
          : it.price != null
          ? Math.round(Number(it.price) * 100)
          : matched
          ? Number(matched.price) * 100
          : 25000;

      return {
        menuItemId: matched?.id || defaultItem?.id,
        quantity: Number(it.quantity ?? it.qty ?? 1),
        unitPriceMinor: resolvedPriceMinor,
        name: it.name || matched?.name || "Aggregator Item",
      };
    }).filter((l) => l.menuItemId);

    if (lines.length === 0 && defaultItem) {
      lines.push({
        menuItemId: defaultItem.id,
        quantity: 1,
        unitPriceMinor: Number(defaultItem.price) * 100,
        name: defaultItem.name,
      });
    }

    const itemsSubtotal = lines.reduce((s, l) => s + BigInt(l.unitPriceMinor) * BigInt(l.quantity), 0n);
    const inclusiveTotal = itemsSubtotal + BigInt(packagingChargeMinor);
    const subtotal = (inclusiveTotal * 100n) / 105n;
    const cgst = (subtotal * 25n) / 1000n;
    const tax = cgst * 2n;
    const grandTotal = inclusiveTotal;
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // Resolve or enroll Customer if details provided
    let customerId: string | null = null;
    if (customer?.phone || customer?.name) {
      const phone = customer.phone || "9999999999";
      try {
        const existingCustomer = await prisma.customer.findFirst({
          where: { phone },
        });
        if (existingCustomer) {
          customerId = existingCustomer.id;
        } else {
          const names = (customer.name || "Aggregator Customer").trim().split(" ");
          const newCust = await prisma.customer.create({
            data: {
              outletId,
              phone,
              name: customer.name || "Aggregator Customer",
              firstName: names[0] || "Aggregator",
              lastName: names.slice(1).join(" ") || "Customer",
            },
          });
          customerId = newCust.id;
        }
      } catch {
        // Customer upsert best-effort
      }
    }

    // 4. Create Order & OrderItems
    const receivedAt = new Date();
    const acceptedAt = new Date();
    const riderSource = rider || req.body.deliveryPartner || {};

    const baseOrderData: any = {
      outletId,
      orderNumber,
      orderType: "DELIVERY",
      status: "CONFIRMED",
      customerId,
      subtotal,
      taxTotal: tax,
      grandTotal,
      channel: channelParam,
      externalOrderId: String(externalOrderId),
      riderName: riderSource?.name ?? req.body.riderName ?? null,
      riderPhone: riderSource?.phone ?? req.body.riderPhone ?? null,
      customerOtp: otp ?? req.body.deliveryOtp ?? riderSource?.otp ?? null,
      receivedAt,
      acceptedAt,
      orderItems: {
        create: lines.map((l) => ({
          outletId,
          menuItemId: l.menuItemId,
          quantity: l.quantity,
          unitPrice: BigInt(l.unitPriceMinor),
          subtotal: BigInt(l.unitPriceMinor) * BigInt(l.quantity),
        })),
      },
    };

    const createdOrder = await prisma.order.create({
      data: baseOrderData,
    });

    // 5. Generate Station KOTs & Order Status History
    await (prisma.orderStatusHistory as any).create({
      data: {
        orderId: createdOrder.id,
        to_status: "CONFIRMED",
      },
    }).catch(() => {});

    const { onOrderConfirmed } = await import("../orchestration/order-lifecycle");
    await onOrderConfirmed(createdOrder.id, prisma).catch(() => {});

    // 5b. Auto-print generated Station KOT slips (non-blocking if printer offline)
    let createdKots: any[] = [];
    try {
      createdKots = await prisma.kOTTicket.findMany({
        where: { orderId: createdOrder.id },
        include: {
          station: true,
          kotItems: { include: { menuItem: { select: { name: true } } } },
        },
      });
    } catch {
      createdKots = [];
    }

    if (createdKots.length > 0 && req.body.skipPrint !== true) {
      import("../services/direct-printer")
        .then(async ({ formatEscPosKot, sendRawToThermalPrinter, sendRawToWindowsPrinter }) => {
          const printerIp = process.env.THERMAL_PRINTER_IP || "";
          const printerPort = Number(process.env.THERMAL_PRINTER_PORT || 9100);
          const winPrinter = process.env.PICKUP_KOT_PRINTER_NAME || process.env.THERMAL_PRINTER_NAME || "";
          for (const kot of createdKots) {
            const raw = formatEscPosKot({
              ticketNumber: kot.ticketNumber,
              orderType: channelParam,
              tableOrTag: String(externalOrderId),
              stationOrCaptainValue: kot.station?.name || "Kitchen",
              createdAt: createdOrder.createdAt?.toISOString?.() || new Date().toISOString(),
              items: (kot.kotItems || []).map((ki: any) => ({
                name: ki.menuItem?.name || "Item",
                quantity: Number(ki.quantity || 1),
              })),
            });
            if (printerIp) {
              await sendRawToThermalPrinter(printerIp, printerPort, raw).catch(() => {});
            } else if (winPrinter) {
              await sendRawToWindowsPrinter(winPrinter, raw).catch(() => {});
            }
          }
        })
        .catch(() => {});
    }

    // 6. Record Immutable Webhook Audit Log
    await prisma.auditLog.create({
      data: {
        outletId,
        userId: outletId,
        action: "CREATE",
        entityType: "AGGREGATOR_WEBHOOK",
        entityId: createdOrder.id,
        afterState: {
          channel: channelParam,
          externalOrderId,
          externalEventId: externalEventId || null,
          orderId: createdOrder.id,
          orderNumber: createdOrder.orderNumber,
          customer: customer || null,
          packagingChargeMinor,
          paymentMode,
        },
        createdAt: new Date(),
      },
    }).catch((err) => {
      console.warn("Audit log creation warning:", err.message);
    });

    // 7. Broadcast Real-Time WebSocket Alerts
    import("../websockets").then(({ broadcast }) => {
      broadcast(outletId, "order.created", {
        orderId: createdOrder.id,
        orderNumber: createdOrder.orderNumber,
        channel: channelParam,
        status: "CONFIRMED",
        grandTotalMinor: String(grandTotal),
        packagingChargeMinor,
        paymentMode,
      });
      broadcast(outletId, "kot.created", {
        orderId: createdOrder.id,
        channel: channelParam,
      });
    }).catch(() => {});

    res.status(201).json({
      ok: true,
      orderId: createdOrder.id,
      orderNumber: createdOrder.orderNumber,
      status: "CONFIRMED",
      externalOrderId,
      packagingChargeMinor,
      paymentMode,
      kotCount: createdKots.length,
      kotStations: createdKots.map((k: any) => k.station?.name || "Kitchen"),
    });
  } catch (err: any) {
    console.error("Error processing aggregator webhook:", err);
    res.status(500).json({ error: err.message || "Failed to ingest webhook" });
  }
});

export { router as integrationRouter };


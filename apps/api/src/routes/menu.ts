import { Router } from "express";
import { prisma } from "../prisma";
import {
  PrismaAvailabilityRepository,
  PrismaMenuCatalogRepository,
  setAvailability,
  listAvailability,
} from "@kapmeta/menu";
import { requireAuth, requirePermission, type AuthedRequest } from "../middleware/require-auth";

const router = Router();

router.get("/categories", requireAuth, requirePermission("menu.read"), async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const catalogRepository = new PrismaMenuCatalogRepository(prisma);
    const categories = await catalogRepository.listCategories(outletId);
    res.status(200).json(categories);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "internal error" });
  }
});

router.get("/stations", requireAuth, requirePermission("menu.read"), async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const stations = await prisma.station.findMany({
      where: { outletId },
      orderBy: { name: "asc" },
    });
    res.status(200).json(stations);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "internal error" });
  }
});

function serializeMenuItem(item: any) {
  return {
    ...item,
    priceMinor: String(item.priceMinor ?? 0),
    parcelPriceMinor: item.parcelPriceMinor != null ? String(item.parcelPriceMinor) : String(item.priceMinor ?? 0),
    zomatoPriceMinor: item.zomatoPriceMinor != null ? String(item.zomatoPriceMinor) : String(item.priceMinor ?? 0),
    swiggyPriceMinor: item.swiggyPriceMinor != null ? String(item.swiggyPriceMinor) : String(item.priceMinor ?? 0),
  };
}

router.get("/items", requireAuth, requirePermission("menu.read"), async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const catalogRepository = new PrismaMenuCatalogRepository(prisma);
    const items = await catalogRepository.listAllItems(outletId);
    res.status(200).json(items.map(serializeMenuItem));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "internal error" });
  }
});

router.post("/categories", requireAuth, requirePermission("menu.category.manage"), async (req: AuthedRequest, res) => {
  try {
    const { name, description, station_id, stationId } = req.body;
    const outletId = req.auth!.outletId;

    const catalogRepository = new PrismaMenuCatalogRepository(prisma);
    const category = await catalogRepository.createCategory({
      outletId,
      name,
      description,
      station_id: station_id || stationId,
    });

    res.status(201).json(category);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "internal error" });
  }
});

router.post("/items", requireAuth, requirePermission("menu.item.manage"), async (req: AuthedRequest, res) => {
  try {
    const {
      categoryId,
      name,
      description,
      onlineDisplayName,
      shortCode,
      priceMinor,
      parcelPriceMinor,
      parcelAvailable,
      zomatoPriceMinor,
      zomatoAvailable,
      swiggyPriceMinor,
      swiggyAvailable,
      isVeg,
      taxRate,
      imageUrl,
      station_id,
      stationId,
    } = req.body;
    const outletId = req.auth!.outletId;

    if (!categoryId || !name) {
      res.status(400).json({ error: "categoryId and name are required" });
      return;
    }

    const catalogRepository = new PrismaMenuCatalogRepository(prisma);
    const item = await catalogRepository.createMenuItem({
      outletId,
      categoryId,
      name: String(name).trim(),
      description: description ? String(description).trim() : undefined,
      onlineDisplayName: onlineDisplayName ? String(onlineDisplayName).trim() : undefined,
      shortCode: shortCode ? String(shortCode).trim() : undefined,
      priceMinor: BigInt(priceMinor || 0),
      parcelPriceMinor: parcelPriceMinor !== undefined && parcelPriceMinor !== null ? BigInt(parcelPriceMinor) : undefined,
      parcelAvailable: typeof parcelAvailable === "boolean" ? parcelAvailable : true,
      zomatoPriceMinor: zomatoPriceMinor !== undefined && zomatoPriceMinor !== null ? BigInt(zomatoPriceMinor) : undefined,
      zomatoAvailable: typeof zomatoAvailable === "boolean" ? zomatoAvailable : true,
      swiggyPriceMinor: swiggyPriceMinor !== undefined && swiggyPriceMinor !== null ? BigInt(swiggyPriceMinor) : undefined,
      swiggyAvailable: typeof swiggyAvailable === "boolean" ? swiggyAvailable : true,
      isVeg: typeof isVeg === "boolean" ? isVeg : true,
      taxRate: typeof taxRate === "number" ? taxRate : Number(taxRate || 5),
      imageUrl: imageUrl ? String(imageUrl).trim() : undefined,
      station_id: station_id || stationId,
    });

    res.status(201).json(serializeMenuItem(item));
  } catch (err: any) {
    console.error("Error creating menu item:", err);
    res.status(500).json({ error: err.message || "Failed to create menu item" });
  }
});

router.post("/items/bulk-upload", requireAuth, requirePermission("menu.item.manage"), async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    let itemsInput: Array<{
      category: string;
      name: string;
      price: number | string;
      isVeg?: boolean | string;
      taxRate?: number | string;
      description?: string;
      code?: string;
    }> = [];

    if (Array.isArray(req.body.items)) {
      itemsInput = req.body.items;
    } else if (typeof req.body.csvText === "string") {
      const lines = req.body.csvText.split(/\r?\n/).map((l: string) => l.trim()).filter(Boolean);
      if (lines.length > 0) {
        const header = lines[0].toLowerCase().split(",").map((h: string) => h.trim().replace(/^["']|["']$/g, ""));
        const catIdx = header.findIndex((h: string) => h.includes("cat"));
        const nameIdx = header.findIndex((h: string) => h === "name" || h.includes("item") || h.includes("dish"));
        const priceIdx = header.findIndex((h: string) => h.includes("price") || h.includes("rate") || h.includes("amount"));
        const vegIdx = header.findIndex((h: string) => h.includes("veg") || h.includes("type"));
        const taxIdx = header.findIndex((h: string) => h.includes("tax") || h.includes("gst"));
        const descIdx = header.findIndex((h: string) => h.includes("desc"));
        const codeIdx = header.findIndex((h: string) => h.includes("code") || h.includes("sku"));

        for (let i = 1; i < lines.length; i++) {
          const cols = lines[i].split(",").map((c: string) => c.trim().replace(/^["']|["']$/g, ""));
          if (cols.length < 2) continue;
          itemsInput.push({
            category: catIdx !== -1 ? cols[catIdx] : "General",
            name: nameIdx !== -1 ? cols[nameIdx] : cols[0],
            price: priceIdx !== -1 ? cols[priceIdx] : "0",
            isVeg: vegIdx !== -1 ? (cols[vegIdx].toLowerCase() === "true" || cols[vegIdx].toLowerCase() === "veg" || cols[vegIdx].toLowerCase() === "yes" || cols[vegIdx] === "1") : true,
            taxRate: taxIdx !== -1 ? parseFloat(cols[taxIdx]) || 5 : 5,
            description: descIdx !== -1 ? cols[descIdx] : undefined,
            code: codeIdx !== -1 ? cols[codeIdx] : undefined,
          });
        }
      }
    } else {
      res.status(400).json({ error: "Expected 'items' array or 'csvText' string in request body" });
      return;
    }

    if (itemsInput.length === 0) {
      res.status(400).json({ error: "No valid menu items found in payload" });
      return;
    }

    let categoriesCreated = 0;
    let itemsCreated = 0;
    let itemsUpdated = 0;
    const errors: string[] = [];

    const categoryCache = new Map<string, string>();
    const existingCategories = await prisma.menuCategory.findMany({
      where: { outletId },
    });
    existingCategories.forEach((c) => categoryCache.set(c.name.toLowerCase().trim(), c.id));

    for (const raw of itemsInput) {
      const catName = (raw.category || "General").trim();
      const itemName = (raw.name || "").trim();
      if (!itemName) {
        errors.push(`Row skipped: item name is empty`);
        continue;
      }

      const priceNum = parseFloat(String(raw.price).replace(/[^0-9.]/g, ""));
      if (isNaN(priceNum) || priceNum < 0) {
        errors.push(`Item "${itemName}": invalid price "${raw.price}"`);
        continue;
      }

      const isVeg = typeof raw.isVeg === "boolean"
        ? raw.isVeg
        : (String(raw.isVeg).toLowerCase() === "true" || String(raw.isVeg).toLowerCase() === "veg" || String(raw.isVeg).toLowerCase() === "yes");

      const taxRateNum = typeof raw.taxRate === "number" ? raw.taxRate : parseFloat(String(raw.taxRate || "5"));
      const taxRate = isNaN(taxRateNum) ? 5.0 : taxRateNum;

      // 1. Ensure category exists
      let categoryId = categoryCache.get(catName.toLowerCase());
      if (!categoryId) {
        const newCat = await prisma.menuCategory.create({
          data: {
            outletId,
            name: catName,
            sortOrder: existingCategories.length + categoriesCreated,
            isActive: true,
          },
        });
        categoryId = newCat.id;
        categoryCache.set(catName.toLowerCase(), categoryId);
        categoriesCreated += 1;
      }

      // 2. Check if item exists in this category
      const existingItem = await prisma.menuItem.findFirst({
        where: {
          outletId,
          categoryId,
          name: { equals: itemName, mode: "insensitive" },
        },
      });

      if (existingItem) {
        await prisma.menuItem.update({
          where: { id: existingItem.id },
          data: {
            price: priceNum,
            isVeg,
            taxRate,
            description: raw.description !== undefined ? raw.description : existingItem.description,
            isActive: true,
          },
        });
        itemsUpdated += 1;
      } else {
        await prisma.menuItem.create({
          data: {
            outletId,
            categoryId,
            name: itemName,
            description: raw.description || null,
            price: priceNum,
            taxRate,
            isVeg,
            isActive: true,
          },
        });
        itemsCreated += 1;
      }
    }

    res.status(200).json({
      success: true,
      totalProcessed: itemsInput.length,
      categoriesCreated,
      itemsCreated,
      itemsUpdated,
      errors,
    });
  } catch (err: any) {
    console.error("Error in bulk menu upload:", err);
    res.status(500).json({ error: err.message || "Failed to bulk upload menu catalog" });
  }
});

router.post("/modifier-groups", requireAuth, requirePermission("menu.item.manage"), async (req: AuthedRequest, res) => {
  try {
    const { name, minSelect, maxSelect } = req.body;
    const outletId = req.auth!.outletId;

    const catalogRepository = new PrismaMenuCatalogRepository(prisma);
    const group = await catalogRepository.createModifierGroup(outletId, name, minSelect, maxSelect);

    res.status(201).json(group);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "internal error" });
  }
});

router.post("/modifier-options", requireAuth, requirePermission("menu.item.manage"), async (req: AuthedRequest, res) => {
  try {
    const { modifierGroupId, name, priceMinor } = req.body;
    const outletId = req.auth!.outletId;

    const catalogRepository = new PrismaMenuCatalogRepository(prisma);
    const option = await catalogRepository.createModifierOption(outletId, modifierGroupId, name, BigInt(priceMinor));

    res.status(201).json({ ...option, price: String(option.price) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "internal error" });
  }
});

router.post("/items/:menuItemId/modifiers/:modifierGroupId", requireAuth, requirePermission("menu.item.manage"), async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const catalogRepository = new PrismaMenuCatalogRepository(prisma);
    const link = await catalogRepository.linkModifierToItem(outletId, req.params.menuItemId, req.params.modifierGroupId);

    res.status(201).json(link);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "internal error" });
  }
});

router.delete("/items/:menuItemId/modifiers/:modifierGroupId", requireAuth, requirePermission("menu.item.manage"), async (req: AuthedRequest, res) => {
  try {
    const catalogRepository = new PrismaMenuCatalogRepository(prisma);
    await catalogRepository.unlinkModifierFromItem(req.params.menuItemId, req.params.modifierGroupId);
    res.status(204).send();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "internal error" });
  }
});

// GET /menu/modifier-groups - list modifier groups for the outlet (was create-only, invisible after creation)
router.get("/modifier-groups", requireAuth, requirePermission("menu.read"), async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const catalogRepository = new PrismaMenuCatalogRepository(prisma);
    const groups = await catalogRepository.listModifierGroups(outletId);
    res.status(200).json(groups);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "internal error" });
  }
});

router.patch("/modifier-groups/:id", requireAuth, requirePermission("menu.item.manage"), async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const catalogRepository = new PrismaMenuCatalogRepository(prisma);
    const group = await catalogRepository.updateModifierGroup(outletId, req.params.id, req.body);
    res.status(200).json(group);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "internal error" });
  }
});

router.delete("/modifier-groups/:id", requireAuth, requirePermission("menu.item.manage"), async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const catalogRepository = new PrismaMenuCatalogRepository(prisma);
    await catalogRepository.deleteModifierGroup(outletId, req.params.id);
    res.status(204).send();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "internal error" });
  }
});

router.get("/modifier-groups/:id/options", requireAuth, requirePermission("menu.read"), async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const catalogRepository = new PrismaMenuCatalogRepository(prisma);
    const options = await catalogRepository.listModifierOptions(outletId, req.params.id);
    res.status(200).json(options.map((o: any) => ({ ...o, price: String(o.price) })));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "internal error" });
  }
});

// PATCH /menu/items/:id - edit name/price/description/category/veg/tax/image/channel-prices
router.patch("/items/:id", requireAuth, requirePermission("menu.item.manage"), async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const catalogRepository = new PrismaMenuCatalogRepository(prisma);
    const {
      name,
      description,
      onlineDisplayName,
      shortCode,
      categoryId,
      isVeg,
      priceMinor,
      parcelPriceMinor,
      parcelAvailable,
      zomatoPriceMinor,
      zomatoAvailable,
      swiggyPriceMinor,
      swiggyAvailable,
      taxRate,
      imageUrl,
      station_id,
      stationId,
    } = req.body;
    const item = await catalogRepository.updateMenuItem(outletId, req.params.id, {
      name,
      description,
      onlineDisplayName,
      shortCode,
      categoryId,
      isVeg,
      priceMinor: priceMinor !== undefined ? BigInt(priceMinor) : undefined,
      parcelPriceMinor: parcelPriceMinor !== undefined ? (parcelPriceMinor === null ? null : BigInt(parcelPriceMinor)) : undefined,
      parcelAvailable,
      zomatoPriceMinor: zomatoPriceMinor !== undefined ? (zomatoPriceMinor === null ? null : BigInt(zomatoPriceMinor)) : undefined,
      zomatoAvailable,
      swiggyPriceMinor: swiggyPriceMinor !== undefined ? (swiggyPriceMinor === null ? null : BigInt(swiggyPriceMinor)) : undefined,
      swiggyAvailable,
      taxRate,
      imageUrl: imageUrl !== undefined ? (imageUrl ? String(imageUrl).trim() : null) : undefined,
      station_id: station_id !== undefined ? station_id : stationId,
    });
    res.status(200).json({ ...item, price: String(item.price ?? "") });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ error: err.message || "internal error" });
  }
});

// DELETE /menu/items/:id - soft delete (isActive=false); items are referenced by
// historical orders/KOTs so we never hard-delete.
router.delete("/items/:id", requireAuth, requirePermission("menu.item.manage"), async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const catalogRepository = new PrismaMenuCatalogRepository(prisma);
    await catalogRepository.deleteMenuItem(outletId, req.params.id);
    res.status(204).send();
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ error: err.message || "internal error" });
  }
});

// PATCH /menu/categories/:id - rename/reorder (was missing entirely)
router.patch("/categories/:id", requireAuth, requirePermission("menu.category.manage"), async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const catalogRepository = new PrismaMenuCatalogRepository(prisma);
    const category = await catalogRepository.updateCategory(outletId, req.params.id, req.body);
    res.status(200).json(category);
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ error: err.message || "internal error" });
  }
});

// DELETE /menu/categories/:id - soft delete (isActive=false)
router.delete("/categories/:id", requireAuth, requirePermission("menu.category.manage"), async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;
    const catalogRepository = new PrismaMenuCatalogRepository(prisma);
    await catalogRepository.deleteCategory(outletId, req.params.id);
    res.status(204).send();
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ error: err.message || "internal error" });
  }
});

router.get("/categories/:categoryId/items", requireAuth, requirePermission("menu.read"), async (_req: AuthedRequest, res) => {
  try {
    const catalogRepository = new PrismaMenuCatalogRepository(prisma);
    const items = await catalogRepository.listByCategory(_req.params.categoryId);

    res.status(200).json(items.map(serializeMenuItem));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "internal error" });
  }
});

function computeAutoResumeDate(params: {
  autoResumeAt?: string | null;
  durationOption?: string | null; // "1hr" | "2hr" | "6hr" | "nextday" | "indefinite"
  durationMinutes?: number | null;
}): Date | null {
  const { autoResumeAt, durationOption, durationMinutes } = params;
  if (autoResumeAt) {
    const d = new Date(autoResumeAt);
    if (!isNaN(d.getTime())) return d;
  }
  if (typeof durationMinutes === "number" && durationMinutes > 0) {
    return new Date(Date.now() + durationMinutes * 60 * 1000);
  }
  if (durationOption === "1hr") {
    return new Date(Date.now() + 60 * 60 * 1000);
  }
  if (durationOption === "2hr") {
    return new Date(Date.now() + 2 * 60 * 60 * 1000);
  }
  if (durationOption === "6hr") {
    return new Date(Date.now() + 6 * 60 * 60 * 1000);
  }
  if (durationOption === "nextday") {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(6, 0, 0, 0); // 6:00 AM tomorrow
    return d;
  }
  return null;
}

router.get("/availability", requireAuth, requirePermission("menu.read"), async (req: AuthedRequest, res) => {
  try {
    const outletId = req.auth!.outletId;

    // 1. Auto-resume any items whose auto_resume_at timestamp has passed
    await prisma.$executeRaw`
      UPDATE item_availability
      SET state = 'ON'::availability_state,
          stock_qty = CASE WHEN stock_qty <= 0 THEN 100 ELSE stock_qty END,
          auto_resume_at = NULL,
          version = version + 1,
          updated_at = NOW()
      WHERE outlet_id = ${outletId}::uuid
        AND state = 'OFF'::availability_state
        AND auto_resume_at IS NOT NULL
        AND auto_resume_at <= NOW()
    `.catch(() => {});

    await prisma.$executeRaw`
      UPDATE menu_item_availability
      SET is_out_of_stock = false,
          auto_resume_at = NULL,
          updated_at = NOW()
      WHERE outlet_id = ${outletId}::uuid
        AND is_out_of_stock = true
        AND auto_resume_at IS NOT NULL
        AND auto_resume_at <= NOW()
    `.catch(() => {});

    let menuItems = await prisma.menuItem.findMany({
      where: { outletId, isActive: true },
      include: { category: true },
      orderBy: [{ category: { sortOrder: "asc" } }, { name: "asc" }],
    });

    if (menuItems.length === 0) {
      menuItems = await prisma.menuItem.findMany({
        where: { isActive: true },
        include: { category: true },
        orderBy: [{ category: { sortOrder: "asc" } }, { name: "asc" }],
      });
    }

    // Deduplicate by name if multiple outlets returned same item
    const seen = new Set<string>();
    menuItems = menuItems.filter((m) => {
      const k = m.name.toLowerCase().trim();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });

    const itemIds = menuItems.map((m) => m.id);
    const channelRows = itemIds.length > 0
      ? await prisma.$queryRaw<Array<{
          id: string;
          short_code: string | null;
          parcel_price: bigint | null;
          parcel_available: boolean | null;
          zomato_price: bigint | null;
          zomato_available: boolean | null;
          swiggy_price: bigint | null;
          swiggy_available: boolean | null;
        }>>`
          SELECT id::text, short_code, parcel_price, parcel_available, zomato_price, zomato_available, swiggy_price, swiggy_available
          FROM menu_items
          WHERE id = ANY(${itemIds}::uuid[])
        `.catch(() => [])
      : [];
    const channelMap = new Map(channelRows.map((r) => [r.id, r]));

    const availabilityRows = await prisma.$queryRaw<Array<{
      item_id: string;
      state: string;
      version: number;
      stock_qty: number | null;
      auto_resume_at: Date | string | null;
    }>>`
      SELECT item_id, state::text, version, stock_qty, auto_resume_at
      FROM item_availability
      WHERE outlet_id = ${outletId}::uuid
    `.catch(() => []);

    const availByItem = new Map<string, { state: string; version: number; stockQty: number; autoResumeAt: string | null }>();
    for (const row of availabilityRows) {
      const prev = availByItem.get(row.item_id);
      const stock = row.stock_qty != null ? Number(row.stock_qty) : 100;
      const resumeStr = row.auto_resume_at ? new Date(row.auto_resume_at).toISOString() : null;
      if (!prev || (row.version || 1) >= prev.version) {
        availByItem.set(row.item_id, {
          state: row.state || "ON",
          version: row.version || 1,
          stockQty: stock,
          autoResumeAt: resumeStr,
        });
      }
    }

    res.status(200).json(
      menuItems.map((item) => {
        const avail = availByItem.get(item.id);
        const ch = channelMap.get(item.id);
        const stockQty = avail?.stockQty ?? 100;
        const isStocked = avail ? (avail.state !== "OFF" && stockQty > 0) : item.isActive;
        const autoResumeAt = !isStocked && avail?.autoResumeAt ? avail.autoResumeAt : null;
        const priceMinor = Number(item.price || 0);
        const parcelPriceMinor = ch?.parcel_price != null ? Number(ch.parcel_price) : priceMinor;
        const zomatoPriceMinor = ch?.zomato_price != null ? Number(ch.zomato_price) : priceMinor;
        const swiggyPriceMinor = ch?.swiggy_price != null ? Number(ch.swiggy_price) : priceMinor;
        return {
          id: item.id,
          menuItemId: item.id,
          name: item.name,
          onlineDisplayName: item.onlineDisplayName || null,
          shortCode: ch?.short_code ?? null,
          description: item.description || "",
          categoryName: item.category?.name || "General",
          category: item.category?.name || "General",
          isStocked,
          stockQty,
          autoResumeAt,
          version: avail?.version ?? 1,
          priceMinor: priceMinor.toString(),
          price: (priceMinor / 100).toFixed(2),
          parcelPriceMinor: parcelPriceMinor.toString(),
          parcelAvailable: ch?.parcel_available ?? true,
          zomatoPriceMinor: zomatoPriceMinor.toString(),
          zomatoAvailable: ch?.zomato_available ?? true,
          swiggyPriceMinor: swiggyPriceMinor.toString(),
          swiggyAvailable: ch?.swiggy_available ?? true,
          isVeg: item.isVeg,
          taxRate: Number(item.taxRate ?? 5),
          imageUrl: (item as any).imageUrl || null,
        };
      })
    );
  } catch (err: any) {
    console.error("Error fetching menu availability:", err);
    res.status(500).json({ error: err.message || "Failed to fetch menu availability" });
  }
});

router.patch("/items/:menuItemId/availability", requireAuth, requirePermission("menu.86.toggle"), async (req: AuthedRequest, res) => {
  try {
    const { isStocked, stockQty, expectedVersion } = req.body;
    const outletId = req.auth!.outletId;

    const item = await prisma.menuItem.findUnique({
      where: { id: req.params.menuItemId },
    });

    if (!item) {
      res.status(404).json({ error: "menu item not found" });
      return;
    }

    const nextState = typeof isStocked === "boolean" && isStocked === false ? "OFF" : "ON";
    const targetResumeAt = nextState === "OFF" ? computeAutoResumeDate(req.body) : null;
    const targetResumeIso = targetResumeAt ? targetResumeAt.toISOString() : null;

    const accounts = await prisma.channelAccount.findMany({
      where: { outletId },
      select: { id: true },
    });
    const channelIds = accounts.length > 0 ? accounts.map((a) => a.id) : [outletId];
    let newVersion = (expectedVersion || 1) + 1;

    for (const channelId of channelIds) {
      const existing = await prisma.item_availability.findFirst({
        where: { outlet_id: outletId, item_id: item.id, channel_id: channelId },
      });
      if (existing) {
        newVersion = existing.version + 1;
        const effectiveStock = typeof stockQty === "number" ? stockQty : (nextState === "OFF" ? 0 : 100);
        await prisma.$executeRaw`
          UPDATE item_availability
          SET state = ${nextState}::availability_state,
              stock_qty = ${effectiveStock},
              auto_resume_at = ${targetResumeIso}::timestamptz,
              version = version + 1,
              updated_at = NOW(),
              updated_by = ${req.auth!.userId || null}::uuid
          WHERE id = ${existing.id}::uuid
        `;
      } else {
        const initialQty = typeof stockQty === "number" ? stockQty : (nextState === "OFF" ? 0 : 100);
        await prisma.$executeRaw`
          INSERT INTO item_availability (outlet_id, item_id, channel_id, state, stock_qty, auto_resume_at, version, created_at, updated_at, created_by, updated_by)
          VALUES (
            ${outletId}::uuid,
            ${item.id}::uuid,
            ${channelId}::uuid,
            ${nextState}::availability_state,
            ${initialQty},
            ${targetResumeIso}::timestamptz,
            ${newVersion},
            NOW(),
            NOW(),
            ${req.auth!.userId || null}::uuid,
            ${req.auth!.userId || null}::uuid
          )
        `;
      }
    }

    const effectiveStockQty = typeof stockQty === "number" ? stockQty : (nextState === "OFF" ? 0 : 100);
    const finalStocked = nextState !== "OFF" && effectiveStockQty > 0;

    await prisma.menuItem.update({
      where: { id: req.params.menuItemId },
      data: { isActive: finalStocked },
    }).catch(() => {});

    await prisma.$executeRaw`
      INSERT INTO menu_item_availability (outlet_id, menu_item_id, is_out_of_stock, auto_resume_at, updated_at, updated_by)
      VALUES (
        ${outletId}::uuid,
        ${item.id}::uuid,
        ${!finalStocked},
        ${targetResumeIso}::timestamptz,
        NOW(),
        ${req.auth!.userId || null}::uuid
      )
      ON CONFLICT (menu_item_id) DO UPDATE
      SET is_out_of_stock = EXCLUDED.is_out_of_stock,
          auto_resume_at = EXCLUDED.auto_resume_at,
          updated_at = NOW(),
          updated_by = EXCLUDED.updated_by
    `.catch(() => {});

    await prisma.auditLog.create({
      data: {
        outletId,
        userId: req.auth!.userId,
        action: "UPDATE",
        entityType: "MENU_ITEM_86",
        entityId: item.id,
        beforeState: { isStocked: item.isActive },
        afterState: { isStocked: finalStocked, stockQty: effectiveStockQty, autoResumeAt: targetResumeIso, version: newVersion },
      },
    }).catch(() => {});

    import("../websockets").then(({ broadcast }) => {
      broadcast(outletId, "inventory.stock_updated", {
        items: [{ menuItemId: item.id, stockQty: effectiveStockQty, isStocked: finalStocked }],
      });
      broadcast(outletId, "menu.item_availability_changed", {
        itemId: item.id,
        stockQty: effectiveStockQty,
        isStocked: finalStocked,
        autoResumeAt: targetResumeIso,
        version: newVersion,
      });
    }).catch(() => {});

    res.status(200).json({
      newVersion,
      isStocked: finalStocked,
      stockQty: effectiveStockQty,
      autoResumeAt: targetResumeIso,
    });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

export const menuRouter = router;

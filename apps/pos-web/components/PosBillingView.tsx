import React, { useState, useEffect, useMemo, useRef } from "react";
import { useRouter } from "next/router";
import { authedFetch, fetchMe } from "../lib/auth";
import { useKapmetaSocket } from "../lib/useKapmetaSocket";
import BillSplitModal from "./BillSplitModal";
import MorePaymentModal from "./MorePaymentModal";
import OrderCommentsModal from "./OrderCommentsModal";
import AssignCaptainModal from "./AssignCaptainModal";
import AdvanceOrderModal from "./AdvanceOrderModal";
import AttractiveMenuItemCard, { MenuItemData } from "./menu/AttractiveMenuItemCard";
import MenuCustomizerModal, { CustomizedItemSelection } from "./menu/MenuCustomizerModal";
import CategoryNavbar, { DietaryFilter } from "./menu/CategoryNavbar";
import A2aAgentStatusDrawer from "./A2aAgentStatusDrawer";
import HeldOrdersDrawer, { HeldOrderData } from "./HeldOrdersDrawer";
import CustomerCrmModal, { CustomerData } from "./CustomerCrmModal";
import PosDiscountModal from "./PosDiscountModal";
import PosKeyboardShortcutsModal from "./PosKeyboardShortcutsModal";
import { posAudio } from "../lib/posAudio";
import {
  printThermalReceipt,
  printThermalKot,
  formatOrderChannelLine,
  formatReceiptDateParts,
} from "../lib/posPrint";
import { useChannelOperations } from "../lib/channelOperations";

type PriceChannel = "DINE_IN" | "PARCEL" | "ZOMATO" | "SWIGGY";

interface MenuItem {
  id: string;
  name: string;
  category: string;
  description?: string;
  shortCode?: string | null;
  priceMinor: number; // Dine-In base price (paise)
  parcelPriceMinor?: number;
  parcelAvailable?: boolean;
  zomatoPriceMinor?: number;
  zomatoAvailable?: boolean;
  swiggyPriceMinor?: number;
  swiggyAvailable?: boolean;
  isVeg: boolean;
  taxRate?: number;
  isStocked: boolean;
  stockQty: number;
  hasModifiers?: boolean;
  imageUrl?: string;
}

function getChannelPriceMinor(item: MenuItem, channel: PriceChannel): number {
  if (channel === "PARCEL") return item.parcelPriceMinor ?? item.priceMinor;
  if (channel === "ZOMATO") return item.zomatoPriceMinor ?? item.priceMinor;
  if (channel === "SWIGGY") return item.swiggyPriceMinor ?? item.priceMinor;
  return item.priceMinor;
}

interface CartItem {
  cartItemId: string;
  item: MenuItem;
  quantity: number;
  itemTotalMinor: number;
  notes?: string;
  checked?: boolean;
}

interface RunningOrderItem {
  id: string;
  menuItemId?: string;
  menuItemName: string;
  quantity: number;
  unitPriceMinor: number;
  subtotalMinor: number;
  status?: string;
  notes?: string;
}

interface PosBillingViewProps {
  initialTable?: string;
  initialTableId?: string;
  initialOrderId?: string;
  initialMode?: "DINE_IN" | "DELIVERY" | "PICKUP";
  isInspectMode?: boolean;
  onBackToTables?: () => void;
}

export default function PosBillingView({
  initialTable = "",
  initialTableId = "",
  initialOrderId = "",
  initialMode = "DINE_IN",
  isInspectMode = false,
  onBackToTables,
}: PosBillingViewProps) {
  const router = useRouter();
  const {
    isOnline: isStoreOnline,
    dineInActive,
    deliveryActive,
    takeawayActive,
  } = useChannelOperations();

  const [orderMode, setOrderMode] = useState<"DINE_IN" | "DELIVERY" | "PICKUP">(initialMode);
  const [priceChannel, setPriceChannel] = useState<PriceChannel>(
    initialMode === "DINE_IN" ? "DINE_IN" : "PARCEL"
  );

  // Sync price tier with order mode:
  // Dine In  -> Dine-In rates
  // Delivery / Pick Up -> Parcel / Takeaway rates (unless explicitly switched to Zomato/Swiggy)
  useEffect(() => {
    if (orderMode === "DINE_IN") {
      setPriceChannel("DINE_IN");
    } else if (orderMode === "DELIVERY" || orderMode === "PICKUP") {
      setPriceChannel("PARCEL");
    }
  }, [orderMode]);

  // Recalculate undispatched cart item prices whenever priceChannel changes
  useEffect(() => {
    setCart((prev) =>
      prev.map((c) => {
        const liveItem = catalog.find((it) => it.id === c.item.id) || c.item;
        const unitMinor = getChannelPriceMinor(liveItem, priceChannel);
        return {
          ...c,
          item: { ...liveItem, priceMinor: unitMinor },
          itemTotalMinor: c.quantity * unitMinor,
        };
      })
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [priceChannel]);

  // If currently selected order mode gets paused in Store Operations, auto-switch to an active channel
  useEffect(() => {
    if (!takeawayActive && orderMode === "PICKUP") {
      if (dineInActive) {
        setOrderMode("DINE_IN");
        setShowCustomerPanel(false);
      } else if (deliveryActive) {
        setOrderMode("DELIVERY");
        setShowCustomerPanel(false);
      }
    } else if (!deliveryActive && orderMode === "DELIVERY") {
      if (dineInActive) {
        setOrderMode("DINE_IN");
        setShowCustomerPanel(false);
      } else if (takeawayActive) {
        setOrderMode("PICKUP");
        setShowCustomerPanel(false);
      }
    } else if (!dineInActive && orderMode === "DINE_IN") {
      if (takeawayActive) {
        setOrderMode("PICKUP");
        setShowCustomerPanel(false);
      } else if (deliveryActive) {
        setOrderMode("DELIVERY");
        setShowCustomerPanel(false);
      }
    }
  }, [takeawayActive, deliveryActive, dineInActive, orderMode]);
  const [selectedCategory, setSelectedCategory] = useState<string>("All");
  const [searchQuery, setSearchQuery] = useState("");
  const [dietaryFilter, setDietaryFilter] = useState<DietaryFilter>("ALL");
  const [customizingItem, setCustomizingItem] = useState<MenuItemData | null>(null);
  const [catalog, setCatalog] = useState<MenuItem[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  // Dynamic Outlet Metadata — populated from /auth/me (no hardcoded fallbacks)
  const [outletName, setOutletName] = useState("");
  const [outletAddress, setOutletAddress] = useState("");
  const [outletGstin, setOutletGstin] = useState("");
  const [outletFssai, setOutletFssai] = useState("");
  const [channelOrderRef, setChannelOrderRef] = useState("");

  // Cart & Table Metadata
  const [selectedTableId, setSelectedTableId] = useState(initialTableId);
  const [tableNumber, setTableNumber] = useState(initialTable || "Select Table");
  const [tableSection, setTableSection] = useState("Main Dining");
  const [coversCount, setCoversCount] = useState(2);
  const [waiterName, setWaiterName] = useState("Captain 1");
  const [cart, setCart] = useState<CartItem[]>([]);

  // Cashier Change / Switch / Transfer Table Modal State
  const [showChangeTableModal, setShowChangeTableModal] = useState(false);
  const [changeTableAction, setChangeTableAction] = useState<"TRANSFER" | "SWITCH">("TRANSFER");
  const [changingTable, setChangingTable] = useState(false);
  const [changeTableReason, setChangeTableReason] = useState("Customer Shifted Table");

  useEffect(() => {
    setSelectedTableId(initialTableId);
  }, [initialTableId]);

  // Active Running Order from Table & Multi-KOT Waves
  const [activeOrder, setActiveOrder] = useState<any | null>(null);
  const [runningItems, setRunningItems] = useState<RunningOrderItem[]>([]);
  const [tableKots, setTableKots] = useState<Array<{
    id: string;
    ticketNumber: string;
    status: string;
    createdAt: string;
    items: Array<{ id: string; name: string; quantity: number; status: string; notes?: string | null }>;
  }>>([]);
  const [tableKitchenStage, setTableKitchenStage] = useState<string | null>(null);

  // Strict restaurant rule: Customer cannot pay and cashier cannot collect bill amount while order is in KOT (unserved in kitchen)
  const hasUnservedKots = useMemo(() => {
    // 1. If we have KOT tickets for this table/order, check if ANY are unserved (ignoring cancelled KOTs or fully voided items)
    if (tableKots.length > 0) {
      return tableKots.some(
        (kot) =>
          kot.status !== "CANCELLED" &&
          (kot.items || []).some((it) => Number(it.quantity || 0) > 0 && it.status !== "SERVED" && it.status !== "CANCELLED") &&
          ["QUEUED", "KOT_CREATED", "PENDING", "PREPARING", "IN_PREPARATION", "COOKING", "READY"].includes(kot.status)
      );
    }
    // 2. If table kitchen stage indicates active preparation
    if (tableKitchenStage && ["QUEUED", "COOKING", "READY", "PREPARING"].includes(tableKitchenStage)) {
      return true;
    }
    // 3. If kitchen stage or order status is explicitly served / handed over / settled, food is served to table!
    if (
      tableKitchenStage === "SERVED" ||
      activeOrder?.status === "SERVED" ||
      activeOrder?.status === "HANDED_OVER" ||
      activeOrder?.status === "COMPLETED" ||
      activeOrder?.status === "PAID" ||
      activeOrder?.status === "SETTLED"
    ) {
      return false;
    }
    // 4. If any running items have active kitchen status in preparation
    if (runningItems.length > 0) {
      const hasActiveKitchenItem = runningItems.some((it: any) =>
        it.status && ["QUEUED", "COOKING", "PREPARING", "READY", "IN_PREPARATION"].includes(it.status)
      );
      if (hasActiveKitchenItem) return true;
    }
    return false;
  }, [tableKots, tableKitchenStage, runningItems, activeOrder]);

  // Payment & Settlement
  const [taxPricingMode, setTaxPricingMode] = useState<"EXCLUSIVE" | "INCLUSIVE">("INCLUSIVE");
  const [paymentMethod, setPaymentMethod] = useState<string>("CASH");
  const [isPaidChecked, setIsPaidChecked] = useState(false);
  const [isSplitModalOpen, setIsSplitModalOpen] = useState(false);
  const [isMoreModalOpen, setIsMoreModalOpen] = useState(false);
  const [upiRefId, setUpiRefId] = useState("");
  const [roomServiceData, setRoomServiceData] = useState<{ roomNumber?: string; guestName?: string } | null>(null);
  const [showPartialPayModal, setShowPartialPayModal] = useState(false);
  const [partialAmounts, setPartialAmounts] = useState<{ CASH: string; UPI: string; CARD: string; DUE: string }>({
    CASH: "",
    UPI: "",
    CARD: "",
    DUE: "",
  });
  const [processingOrder, setProcessingOrder] = useState(false);

  const isOtherSelected =
    paymentMethod === "OTHER" ||
    paymentMethod === "UPI" ||
    paymentMethod.startsWith("OTHER") ||
    paymentMethod === "NOT_PAID" ||
    paymentMethod === "PART";

  const otherButtonLabel = useMemo(() => {
    if (paymentMethod === "UPI") return "Other (UPI)";
    if (paymentMethod.toLowerCase().includes("room service")) return "Other (Room)";
    if (paymentMethod === "NOT_PAID") return "Other (Not Paid)";
    if (paymentMethod === "PART") return "Other (Part)";
    return "Other";
  }, [paymentMethod]);

  // Modals & Feedback
  const [receiptModal, setReceiptModal] = useState<any | null>(null);
  const [receiptFontSize, setReceiptFontSize] = useState<number>(10);
  const [kotFeedback, setKotFeedback] = useState<{ orderNumber: string; items: string[] } | null>(null);

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem("kapmeta_receipt_font_size"));
      if ([10, 11, 12, 14, 16, 18].includes(saved)) setReceiptFontSize(saved);
    } catch {}
  }, []);

  const handleChangeReceiptFontSize = (sz: number) => {
    setReceiptFontSize(sz);
    try {
      localStorage.setItem("kapmeta_receipt_font_size", String(sz));
    } catch {}
  };

  const printThermalBill = (bill: any, baseFontPx: number) => {
    printThermalReceipt({
      orderNumber: String(bill.orderNumber || "INV-001"),
      statusHeader: bill.statusHeader || "PAID",
      outletName: bill.outletName || outletName,
      outletGstin: bill.outletGstin || outletGstin,
      outletAddress: bill.outletAddress || outletAddress,
      fssaiNumber: bill.fssaiNumber || outletFssai,
      tableNumber: bill.tableNumber,
      orderType: bill.orderTypeLabel || (orderMode === "DINE_IN" ? "Dine In" : orderMode === "DELIVERY" ? "Delivery" : "Pick Up"),
      orderChannel: bill.orderChannel,
      channelOrderRef: bill.channelOrderRef,
      cashierName: bill.cashierName || currentUser?.name || "biller",
      tokenNumber: bill.tokenNumber,
      coversCount: bill.coversCount,
      deliveryOtp: bill.deliveryOtp,
      customerName: bill.customerName,
      customerPhone: bill.customerPhone,
      customerAddress: bill.customerAddress,
      createdAt: bill.createdAt || new Date().toISOString(),
      items: (bill.items || []).map((it: any) => {
        const rawLine = Number(it.price || 0);
        const qty = Math.max(1, Number(it.qty || 1));
        const rawUnit = it.unitPrice !== undefined ? Number(it.unitPrice) : Math.round(rawLine / qty);
        const isTaxFree = Number(it.taxRate ?? 5) === 0;
        const useInclusiveEx = bill.taxableSubtotalMinor !== undefined && !isTaxFree;
        const lineMinor = useInclusiveEx ? Math.floor((rawLine * 100) / 105) : rawLine;
        const unitMinor = useInclusiveEx ? Math.floor((rawUnit * 100) / 105) : rawUnit;
        return {
          name: it.name,
          qty,
          unitPriceMinor: unitMinor,
          priceMinor: lineMinor,
        };
      }),
      totalSubtotalMinor: Number(bill.taxableSubtotalMinor ?? bill.totalSubtotalMinor ?? 0),
      discountMinor: Number(bill.discountMinor || 0),
      discountReason: bill.discountReason,
      cgstMinor: Number(bill.cgstMinor ?? Number(bill.taxMinor || 0) / 2),
      sgstMinor: Number(bill.sgstMinor ?? Number(bill.taxMinor || 0) / 2),
      roundOffMinor: Number(bill.roundOffMinor || 0),
      grandTotalMinor: Number(bill.grandTotalMinor || 0),
      paymentMethod: bill.paymentMethod || "Cash",
      cashTenderedRupees: bill.cashTendered !== undefined ? Number(bill.cashTendered) : undefined,
      changeDueRupees: bill.cashTendered !== undefined ? Number(bill.changeDue || 0) : undefined,
      baseFontPx,
      target: bill.target || "DEFAULT",
      showPrintDialog: Boolean(bill.showPrintDialog),
    });
  };

  // Enhancement States (Discount, CRM, Park/Recall, Multi-Agent A2A, Cash Tender, Hotkeys)
  const [isDiscountModalOpen, setIsDiscountModalOpen] = useState(false);
  const [discountMinor, setDiscountMinor] = useState(0);
  const [discountReason, setDiscountReason] = useState("");

  const [isCrmModalOpen, setIsCrmModalOpen] = useState(false);
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerData | null>(null);

  const [isHeldDrawerOpen, setIsHeldDrawerOpen] = useState(false);
  const [heldOrdersCount, setHeldOrdersCount] = useState(0);
  const [heldForCurrentTable, setHeldForCurrentTable] = useState<any | null>(null);

  const [isA2aDrawerOpen, setIsA2aDrawerOpen] = useState(false);
  const [isShortcutsModalOpen, setIsShortcutsModalOpen] = useState(false);

  const [cashTendered, setCashTendered] = useState<number | "">("");
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // PetPooja Parity States (Order Comments, Assign Captain, Advance Order)
  const [orderComment, setOrderComment] = useState("");
  const [isOrderCommentsModalOpen, setIsOrderCommentsModalOpen] = useState(false);
  const [isAssignCaptainModalOpen, setIsAssignCaptainModalOpen] = useState(false);
  const [isAdvanceOrderModalOpen, setIsAdvanceOrderModalOpen] = useState(false);
  const [advanceOrderDetails, setAdvanceOrderDetails] = useState<{
    scheduledDate: string;
    scheduledTime: string;
    advancePaidRupees: number;
    notes: string;
  } | null>(null);

  // Inline Customer Form States (for Pick Up, Delivery, or CRM)
  const [customerMobile, setCustomerMobile] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerAddress, setCustomerAddress] = useState("");
  const [customerLocality, setCustomerLocality] = useState("");
  const [showCustomerPanel, setShowCustomerPanel] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState(false);

  // User Authentication & Cashier Authorization
  const [currentUser, setCurrentUser] = useState<any>(null);
  const isCashier = Boolean(
    !currentUser || // Default to cashier counter on POS terminal so cashiers are not blocked while loading
    currentUser?.roles?.some((r: string) =>
      ["CASHIER", "OUTLET_MANAGER", "SUPER_ADMIN", "ADMIN", "OWNER", "MANAGER", "RESTAURANT_ADMIN"].includes(
        r.toUpperCase()
      )
    ) ||
    currentUser?.permissions?.includes("order.void") ||
    currentUser?.permissions?.includes("order.cancel") ||
    currentUser?.permissions?.includes("bill.settle") ||
    currentUser?.permissions?.includes("order.settle") ||
    currentUser?.permissions?.includes("table.transfer") ||
    !currentUser?.roles?.some((r: string) =>
      ["WAITER", "CAPTAIN", "SERVER"].includes(r.toUpperCase())
    )
  );

  // Cashiers can always take payment and settle, even while food is being prepared in KOT.
  // Payment is only blocked for non-cashier roles (waitstaff).
  const isPaymentBlocked = Boolean(hasUnservedKots && !isCashier);

  // Multi-item cancellation modal state (Cashier Only + Mandatory Reason)
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelSelections, setCancelSelections] = useState<Record<string, { selected: boolean; quantity: number }>>({});
  const [cancelReasonPreset, setCancelReasonPreset] = useState("Wrong Item Punched");
  const [cancelCustomReason, setCancelCustomReason] = useState("");
  const [cancellingItems, setCancellingItems] = useState(false);

  // Multi-item replacement modal state (Cashier Only + Mandatory Reason, e.g. cold tea -> fresh hot tea)
  const [showReplaceModal, setShowReplaceModal] = useState(false);
  const [replaceSelections, setReplaceSelections] = useState<
    Record<string, { selected: boolean; quantity: number; replacementMenuItemId: string }>
  >({});
  const [replaceReasonPreset, setReplaceReasonPreset] = useState("Item Became Cold / Needs Hot Remake");
  const [replaceCustomReason, setReplaceCustomReason] = useState("");
  const [replacingItems, setReplacingItems] = useState(false);

  // Item move modal state (Cashier Only + Mandatory Reason)
  const [moveTargetItem, setMoveTargetItem] = useState<RunningOrderItem | null>(null);
  const [moveTargetTableId, setMoveTargetTableId] = useState("");
  const [moveReasonPreset, setMoveReasonPreset] = useState("Customer Shifted Table");
  const [moveCustomReason, setMoveCustomReason] = useState("");
  const [allFloorTables, setAllFloorTables] = useState<any[]>([]);
  const [movingItem, setMovingItem] = useState(false);

  const handleOpenCancelModal = (preselectedItemId?: string) => {
    if (!isCashier && currentUser) {
      alert("⚠️ Cashier Authorization Required: Only Cashiers or Managers can cancel or void running items.");
      return;
    }
    if (runningItems.length === 0) {
      alert("No dispatched items available to cancel.");
      return;
    }

    const initialMap: Record<string, { selected: boolean; quantity: number }> = {};
    runningItems.forEach((it) => {
      const isSelected = preselectedItemId ? it.id === preselectedItemId : (runningItems.length === 1);
      initialMap[it.id] = {
        selected: isSelected,
        quantity: it.quantity,
      };
    });

    setCancelSelections(initialMap);
    setCancelReasonPreset("Wrong Item Punched");
    setCancelCustomReason("");
    setShowCancelModal(true);
  };

  const handleInitiateCancelItem = (rItem: RunningOrderItem) => {
    handleOpenCancelModal(rItem.id);
  };

  const handleConfirmCancelItems = async () => {
    if (!activeOrder?.id) return;

    const itemsToCancel = runningItems.filter(
      (it) => cancelSelections[it.id]?.selected && (cancelSelections[it.id]?.quantity || 0) > 0
    );

    if (itemsToCancel.length === 0) {
      alert("Please select at least one item to cancel.");
      return;
    }

    const finalReason = cancelReasonPreset === "Other" ? cancelCustomReason.trim() : cancelReasonPreset;
    if (!finalReason) {
      alert("Please enter a reason for cancellation (Cashier Requirement).");
      return;
    }
    if (cancelReasonPreset === "Other" && !cancelCustomReason.trim()) {
      alert("Please specify the detailed cancellation reason in the notes field.");
      return;
    }

    setCancellingItems(true);
    try {
      let cancelledCount = 0;
      for (const item of itemsToCancel) {
        const qtyToCancel = Math.min(item.quantity, Math.max(1, cancelSelections[item.id].quantity));
        const res = await authedFetch(`/orders/${activeOrder.id}/items/${item.id}/void`, {
          method: "POST",
          body: JSON.stringify({
            quantity: qtyToCancel,
            reasonCode: cancelReasonPreset === "Other" ? "OTHER" : "CUSTOMER_VOID",
            reason: finalReason,
            notes: cancelCustomReason.trim() || undefined,
          }),
        });
        if (res.ok) {
          cancelledCount++;
        } else {
          const err = await res.json().catch(() => ({}));
          console.error(`Failed to cancel item ${item.menuItemName}:`, err);
        }
      }

      setShowCancelModal(false);
      await loadActiveTableOrder();
      await loadMenu();
      alert(`✓ Successfully cancelled ${cancelledCount} item(s). KOT and bill updated.`);
    } catch (err: any) {
      alert(err.message || "Failed to cancel selected items");
    } finally {
      setCancellingItems(false);
    }
  };

  const handleOpenReplaceModal = (preselectedItemId?: string) => {
    if (!isCashier && currentUser) {
      alert("⚠️ Cashier Authorization Required: Only Cashiers or Managers can replace running items.");
      return;
    }
    if (runningItems.length === 0) {
      alert("No dispatched items available to replace.");
      return;
    }

    const initialMap: Record<string, { selected: boolean; quantity: number; replacementMenuItemId: string }> = {};
    runningItems.forEach((it) => {
      const isSelected = preselectedItemId ? it.id === preselectedItemId : runningItems.length === 1;
      initialMap[it.id] = {
        selected: isSelected,
        quantity: it.quantity,
        replacementMenuItemId: "", // empty = Same Item (Fresh Remake, ₹0.00 extra)
      };
    });

    setReplaceSelections(initialMap);
    setReplaceReasonPreset("Item Became Cold / Needs Hot Remake");
    setReplaceCustomReason("");
    setShowReplaceModal(true);
  };

  const handleConfirmReplaceItems = async () => {
    if (!activeOrder?.id) return;

    const itemsToReplace = runningItems.filter(
      (it) => replaceSelections[it.id]?.selected && (replaceSelections[it.id]?.quantity || 0) > 0
    );

    if (itemsToReplace.length === 0) {
      alert("Please select at least one item to replace.");
      return;
    }

    const finalReason = replaceReasonPreset === "Other" ? replaceCustomReason.trim() : replaceReasonPreset;
    if (!finalReason) {
      alert("Please enter a reason for replacement.");
      return;
    }
    if (replaceReasonPreset === "Other" && !replaceCustomReason.trim()) {
      alert("Please specify the detailed replacement reason in the notes field.");
      return;
    }

    setReplacingItems(true);
    try {
      const payloadItems = itemsToReplace.map((item) => {
        const sel = replaceSelections[item.id];
        return {
          orderItemId: item.id,
          quantity: Math.min(item.quantity, Math.max(1, sel.quantity)),
          replacementMenuItemId: sel.replacementMenuItemId || undefined,
        };
      });

      const res = await authedFetch(`/orders/${activeOrder.id}/items/replace`, {
        method: "POST",
        body: JSON.stringify({
          items: payloadItems,
          reasonCode: replaceReasonPreset === "Other" ? "OTHER_REPLACE" : "CUSTOMER_REPLACEMENT",
          reason: finalReason,
          notes: replaceCustomReason.trim() || undefined,
        }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || err.message || "Failed to replace selected items");
      }

      const data = await res.json().catch(() => ({}));
      const count = Array.isArray(data.replacedItems) ? data.replacedItems.length : itemsToReplace.length;

      setShowReplaceModal(false);
      await loadActiveTableOrder();
      await loadMenu();
      alert(`✓ Replaced ${count} item(s). Fresh Replacement KOT dispatched to Kitchen!`);
    } catch (err: any) {
      alert(err.message || "Failed to replace selected items");
    } finally {
      setReplacingItems(false);
    }
  };

  const handleInitiateMoveItem = async (rItem: RunningOrderItem) => {
    if (!isCashier && currentUser) {
      alert("⚠️ Cashier Authorization Required: Only Cashiers or Managers can move running items to another table.");
      return;
    }
    setMoveTargetItem(rItem);
    setMoveReasonPreset("Customer Shifted Table");
    setMoveCustomReason("");
    setMoveTargetTableId("");

    try {
      const res = await authedFetch("/tables");
      if (res.ok) {
        const data = await res.json();
        setAllFloorTables(Array.isArray(data) ? data.filter((t: any) => t.id !== selectedTableId) : []);
      }
    } catch (_) {}
  };

  const handleConfirmMoveItem = async () => {
    if (!moveTargetItem || !selectedTableId || !moveTargetTableId) {
      alert("Please select destination table.");
      return;
    }
    const finalReason = moveReasonPreset === "Other" ? moveCustomReason.trim() : moveReasonPreset;
    if (!finalReason) {
      alert("Please enter a reason for moving this item (Cashier Requirement).");
      return;
    }
    setMovingItem(true);
    try {
      const res = await authedFetch("/tables/transfer", {
        method: "POST",
        body: JSON.stringify({
          sourceTableId: selectedTableId,
          targetTableId: moveTargetTableId,
          transferMode: "ITEM",
          orderItemId: moveTargetItem.id,
          reason: finalReason,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || err.message || "Failed to move item");
      }
      setMoveTargetItem(null);
      await loadActiveTableOrder();
      alert(`Item "${moveTargetItem.menuItemName}" moved to target table! Reason: ${finalReason}`);
    } catch (err: any) {
      alert(err.message || "Failed to move item");
    } finally {
      setMovingItem(false);
    }
  };

  const handleOpenChangeTableModal = async () => {
    setChangeTableAction(activeOrder?.id && selectedTableId ? "TRANSFER" : "SWITCH");
    setChangeTableReason("Customer Shifted Table");
    setShowChangeTableModal(true);
    try {
      const res = await authedFetch("/tables");
      if (res.ok) {
        const data = await res.json();
        setAllFloorTables(Array.isArray(data) ? data : []);
      }
    } catch (_) {}
  };

  const handleSelectFloorTable = async (target: any) => {
    if (!target?.id) return;
    if (target.id === selectedTableId) {
      setShowChangeTableModal(false);
      return;
    }
    if (changeTableAction === "TRANSFER" && activeOrder?.id && selectedTableId) {
      setChangingTable(true);
      try {
        const res = await authedFetch("/tables/transfer", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sourceTableId: selectedTableId,
            targetTableId: target.id,
            transferMode: "FULL_TABLE",
            reason: changeTableReason || "Customer Shifted Table",
          }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error || err.message || "Failed to transfer table");
        }
        setSelectedTableId(target.id);
        setTableNumber(target.tableNumber);
        setTableSection(target.section || "Main Dining");
        setShowChangeTableModal(false);
        await loadActiveTableOrder(target.id, target.tableNumber);
        alert(`✓ Table shifted to Table ${target.tableNumber}!`);
      } catch (err: any) {
        alert(err.message || "Failed to transfer table");
      } finally {
        setChangingTable(false);
      }
      return;
    }

    // Switch Cashier view directly to the chosen table
    setSelectedTableId(target.id);
    setTableNumber(target.tableNumber);
    setTableSection(target.section || "Main Dining");
    setShowChangeTableModal(false);
    await loadActiveTableOrder(target.id, target.tableNumber);
  };

  // Quick Calculator Popup
  const [isCalculatorOpen, setIsCalculatorOpen] = useState(false);
  const [calcInput, setCalcInput] = useState("");

  const handleClearCart = () => {
    if (cart.length === 0) return;
    if (window.confirm("Are you sure you want to clear all un-dispatched items in the cart?")) {
      setCart([]);
    }
  };

  const handleCopyCustomerDetails = () => {
    const lines = [
      customerName ? `Name: ${customerName}` : "",
      customerMobile ? `Mobile: ${customerMobile}` : "",
      customerAddress ? `Address: ${customerAddress}` : "",
      customerLocality ? `Locality: ${customerLocality}` : "",
    ].filter(Boolean);

    if (lines.length === 0) {
      alert("No customer details to copy. Please enter Mobile or Name.");
      return;
    }

    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(lines.join("\n"));
      setCopyFeedback(true);
      setTimeout(() => setCopyFeedback(false), 2000);
    }
  };

  const handleCalcButtonClick = (btn: string) => {
    if (btn === "C") {
      setCalcInput("");
    } else if (btn === "=") {
      try {
        const sanitized = calcInput.replace(/[^0-9+\-*/.]/g, "");
        if (!sanitized) return;
        // eslint-disable-next-line no-eval
        const res = Function(`"use strict"; return (${sanitized})`)();
        setCalcInput(String(res));
      } catch {
        setCalcInput("Error");
      }
    } else {
      setCalcInput((prev) => (prev === "Error" ? btn : prev + btn));
    }
  };

  const syncHeldOrders = React.useCallback(() => {
    try {
      const stored = JSON.parse(localStorage.getItem("kapmeta_held_orders") || "[]");
      const list = Array.isArray(stored) ? stored : [];
      setHeldOrdersCount(list.length);
      const current = list.find(
        (h: any) =>
          h.tableNumber &&
          tableNumber &&
          tableNumber !== "Select Table" &&
          h.tableNumber.trim().toLowerCase() === tableNumber.trim().toLowerCase()
      );
      setHeldForCurrentTable(current || null);
    } catch {
      setHeldOrdersCount(0);
      setHeldForCurrentTable(null);
    }
  }, [tableNumber]);

  const refreshHeldCount = () => {
    syncHeldOrders();
  };

  const mergeHeldIntoCart = (heldCart: any[]) => {
    if (!Array.isArray(heldCart) || heldCart.length === 0) return;
    setCart((prevCart) => {
      const newCart = [...prevCart];
      for (const item of heldCart) {
        if (!item || !item.item) continue;
        const existingIdx = newCart.findIndex(
          (c) => c.item?.id === item.item?.id && (c.notes || "") === (item.notes || "")
        );
        if (existingIdx >= 0) {
          const existing = newCart[existingIdx];
          const newQty = existing.quantity + (item.quantity || 1);
          newCart[existingIdx] = {
            ...existing,
            quantity: newQty,
            itemTotalMinor: newQty * existing.item.priceMinor,
          };
        } else {
          newCart.push({
            ...item,
            cartItemId: item.cartItemId || `cart_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          });
        }
      }
      return newCart;
    });
  };

  const handleRestoreCurrentTableHeld = () => {
    if (!heldForCurrentTable) return;
    mergeHeldIntoCart(heldForCurrentTable.cart || []);
    if (heldForCurrentTable.customerName) {
      setSelectedCustomer({
        id: "crm-held",
        name: heldForCurrentTable.customerName,
        phone: heldForCurrentTable.customerPhone || "",
        loyaltyPoints: 50,
      });
      setCustomerName(heldForCurrentTable.customerName);
      if (heldForCurrentTable.customerPhone) setCustomerMobile(heldForCurrentTable.customerPhone);
      setShowCustomerPanel(true);
    }
    try {
      const stored = JSON.parse(localStorage.getItem("kapmeta_held_orders") || "[]");
      const filtered = (Array.isArray(stored) ? stored : []).filter((h: any) => h.id !== heldForCurrentTable.id);
      localStorage.setItem("kapmeta_held_orders", JSON.stringify(filtered));
    } catch (e) {
      console.error(e);
    }
    window.dispatchEvent(new Event("kapmeta_held_orders_updated"));
    posAudio.playItemAdd();
  };

  const handleDiscardCurrentTableHeld = () => {
    if (!heldForCurrentTable) return;
    if (!window.confirm(`Discard parked draft for Table ${tableNumber}?`)) return;
    try {
      const stored = JSON.parse(localStorage.getItem("kapmeta_held_orders") || "[]");
      const filtered = (Array.isArray(stored) ? stored : []).filter((h: any) => h.id !== heldForCurrentTable.id);
      localStorage.setItem("kapmeta_held_orders", JSON.stringify(filtered));
    } catch (e) {
      console.error(e);
    }
    window.dispatchEvent(new Event("kapmeta_held_orders_updated"));
  };

  // Sync held orders on mount and listen to updates
  useEffect(() => {
    syncHeldOrders();
    window.addEventListener("kapmeta_held_orders_updated", syncHeldOrders);
    window.addEventListener("storage", syncHeldOrders);
    return () => {
      window.removeEventListener("kapmeta_held_orders_updated", syncHeldOrders);
      window.removeEventListener("storage", syncHeldOrders);
    };
  }, [syncHeldOrders]);

  // Listen to resume held order events
  useEffect(() => {
    const handleResumeEvent = (e: any) => {
      const order = e.detail;
      if (!order) return;
      if (
        !order.tableNumber ||
        (tableNumber &&
          tableNumber !== "Select Table" &&
          order.tableNumber.trim().toLowerCase() === tableNumber.trim().toLowerCase())
      ) {
        mergeHeldIntoCart(order.cart || []);
        if (order.customerName) {
          setSelectedCustomer({
            id: "crm-held",
            name: order.customerName,
            phone: order.customerPhone || "",
            loyaltyPoints: 50,
          });
          setCustomerName(order.customerName);
          if (order.customerPhone) setCustomerMobile(order.customerPhone);
          setShowCustomerPanel(true);
        }
        posAudio.playItemAdd();
      }
    };
    window.addEventListener("kapmeta_resume_held_order", handleResumeEvent);
    return () => {
      window.removeEventListener("kapmeta_resume_held_order", handleResumeEvent);
    };
  }, [tableNumber]);

  // Load Menu, Outlet Info & Running Table Order
  useEffect(() => {
    fetchMe().then((me) => {
      if (me) setCurrentUser(me);
      if (me?.outlet?.name) setOutletName(me.outlet.name);
      if (me?.outlet?.address) setOutletAddress(me.outlet.address);
      if (me?.outlet?.taxNumber) setOutletGstin(me.outlet.taxNumber);
      if (me?.outlet?.fssaiNumber) setOutletFssai(me.outlet.fssaiNumber);
    });
    loadMenu();
    if (initialOrderId) {
      loadOrderById(initialOrderId);
    } else {
      loadActiveTableOrder();
    }
    syncHeldOrders();
  }, [initialTableId, initialTable, initialOrderId, isInspectMode, syncHeldOrders]);

  // Global POS Keyboard Shortcuts Listener (Pro Mode)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const isInput =
        e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;

      if (e.key === "F1" || (e.key === "/" && !isInput)) {
        e.preventDefault();
        const searchEl = document.querySelector<HTMLInputElement>(".search-field");
        if (searchEl) searchEl.focus();
      } else if (e.key === "F2") {
        e.preventDefault();
        handleHoldCart();
      } else if (e.key === "F3") {
        e.preventDefault();
        refreshHeldCount();
        setIsHeldDrawerOpen((v) => !v);
      } else if (e.key === "F4") {
        e.preventDefault();
        setIsDiscountModalOpen((v) => !v);
      } else if (e.key === "F8") {
        e.preventDefault();
        setPaymentMethod("CASH");
      } else if (e.key === "F9") {
        e.preventDefault();
        handleKotAndPrint();
      } else if (e.key === "F10") {
        e.preventDefault();
        handlePrintAndEBill();
      } else if (e.key === "m" || e.key === "M") {
        if (!isInput) {
          e.preventDefault();
          setIsA2aDrawerOpen((v) => !v);
        }
      } else if (e.key === "Escape") {
        if (isDiscountModalOpen) setIsDiscountModalOpen(false);
        else if (isCrmModalOpen) setIsCrmModalOpen(false);
        else if (isHeldDrawerOpen) setIsHeldDrawerOpen(false);
        else if (isA2aDrawerOpen) setIsA2aDrawerOpen(false);
        else if (isShortcutsModalOpen) setIsShortcutsModalOpen(false);
        else if (receiptModal) setReceiptModal(null);
        else if (onBackToTables) onBackToTables();
      } else if (e.key === "?" && !isInput) {
        e.preventDefault();
        setIsShortcutsModalOpen(true);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    cart,
    runningItems,
    isDiscountModalOpen,
    isCrmModalOpen,
    isHeldDrawerOpen,
    isA2aDrawerOpen,
    isShortcutsModalOpen,
    receiptModal,
    tableNumber,
    orderMode,
  ]);

  const refreshCurrentOrder = () => {
    if (selectedTableId) {
      loadActiveTableOrder(selectedTableId, tableNumber);
    } else if (activeOrder?.id) {
      loadOrderById(activeOrder.id);
    } else if (initialOrderId) {
      loadOrderById(initialOrderId);
    } else {
      loadActiveTableOrder();
    }
  };

  useKapmetaSocket(
    (payload) => {
      if (payload?.topic === "kot.status_updated" && payload?.data?.kotTicketId && payload?.data?.status) {
        const kotId = String(payload.data.kotTicketId);
        const nextStatus = String(payload.data.status);
        setTableKots((prev) => prev.map((k) => (k.id === kotId ? { ...k, status: nextStatus } : k)));
      }
      refreshCurrentOrder();
      if (
        payload?.topic === "inventory.stock_updated" ||
        payload?.topic === "menu.item_availability_changed"
      ) {
        loadMenu();
      }
    },
    true,
    "pos-billing"
  );

  // Fallback poller so Cashier RUNNING KOTS stays synced with Kitchen TVs even if WS drops
  useEffect(() => {
    if (!selectedTableId && !activeOrder?.id && !initialOrderId) return;
    const pollId = setInterval(() => {
      refreshCurrentOrder();
    }, 5000);
    return () => clearInterval(pollId);
  }, [selectedTableId, activeOrder?.id, initialOrderId, tableNumber]);

  const loadMenu = async () => {
    try {
      setLoading(true);
      const res = await authedFetch("/menu/availability");
      if (res.ok) {
        const data = await res.json();
        const items: MenuItem[] = (data || []).map((it: any) => ({
          id: it.menuItemId || it.id,
          name: it.name,
          category: it.categoryName || it.category?.name || "General",
          description: it.description || "",
          shortCode: it.shortCode || it.short_code || null,
          priceMinor: Number(it.priceMinor || 0),
          parcelPriceMinor: it.parcelPriceMinor != null ? Number(it.parcelPriceMinor) : Number(it.priceMinor || 0),
          parcelAvailable: it.parcelAvailable ?? true,
          zomatoPriceMinor: it.zomatoPriceMinor != null ? Number(it.zomatoPriceMinor) : Number(it.priceMinor || 0),
          zomatoAvailable: it.zomatoAvailable ?? true,
          swiggyPriceMinor: it.swiggyPriceMinor != null ? Number(it.swiggyPriceMinor) : Number(it.priceMinor || 0),
          swiggyAvailable: it.swiggyAvailable ?? true,
          isVeg: it.isVeg ?? true,
          taxRate: it.taxRate != null ? Number(it.taxRate) : 5,
          isStocked: typeof it.isStocked === "boolean" ? it.isStocked : (it.availability ? it.availability.isStocked : true),
          stockQty: typeof it.stockQty === "number" ? it.stockQty : (it.availability ? it.availability.stockQty : 100),
          imageUrl: it.imageUrl || it.image_url || undefined,
        }));

        setCatalog(items);

        const cats = Array.from(new Set(items.map((i) => i.category))).filter(Boolean);
        setCategories(["All", ...cats]);
        if (cats.length > 0) {
          setSelectedCategory("All");
        }
      }
    } catch (err) {
      console.error("Failed to load catalog", err);
    } finally {
      setLoading(false);
    }
  };

  const loadOrderById = async (orderId: string) => {
    if (!orderId) return;
    try {
      const ordRes = await authedFetch(`/orders/${orderId}`);
      if (!ordRes.ok) return;
      const ord = await ordRes.json();
      const ordStatus = String(ord?.status || "").toUpperCase();
      if (!ord || ordStatus === "CANCELLED" || ordStatus === "FAILED" || (ordStatus === "COMPLETED" && !isInspectMode)) {
        setActiveOrder(null);
        setRunningItems([]);
        setTableKots([]);
        setCart([]);
        if (onBackToTables) {
          onBackToTables();
        } else if (router.query.orderId) {
          router.replace("/", undefined, { shallow: true });
        }
        return;
      }

      setActiveOrder(ord);
      if (ord.diningTableId) setSelectedTableId(ord.diningTableId);
      if (ord.tableNumber) setTableNumber(ord.tableNumber);
      else setTableNumber("Direct");

      const ot = String(ord.orderType || "").toUpperCase();
      const ch = String(ord.channel || "").toUpperCase();
      if (ot === "DELIVERY" || ch === "SWIGGY" || ch === "ZOMATO") {
        setOrderMode("DELIVERY");
        setPriceChannel(ch === "SWIGGY" ? "SWIGGY" : ch === "ZOMATO" ? "ZOMATO" : "PARCEL");
      } else if (ot === "PICKUP" || ot === "TAKEAWAY") {
        setOrderMode("PICKUP");
        setPriceChannel("PARCEL");
      } else {
        setOrderMode("DINE_IN");
        setPriceChannel("DINE_IN");
      }
      if (ord.externalOrderId) setChannelOrderRef(ord.externalOrderId);
      if (ord.customerName) setCustomerName(ord.customerName);
      if (ord.customerPhone) setCustomerMobile(ord.customerPhone);

      if (ord.items && Array.isArray(ord.items)) {
        const activeOnly = ord.items.filter((it: any) => !it.isVoided && !it.is_voided && Number(it.quantity || 0) > 0);
        setRunningItems(
          activeOnly.map((it: any) => ({
            id: it.id,
            menuItemId: it.menuItemId || it.menu_item_id || undefined,
            menuItemName: it.menuItemName || it.item_name || it.name,
            quantity: it.quantity,
            unitPriceMinor: Number(it.unitPriceMinor || it.unitPrice || 0),
            subtotalMinor: Number(it.subtotalMinor || it.subtotal || (it.quantity * it.unitPriceMinor) || 0),
            status: it.kitchenStatus || it.status || "KOT_SENT",
            notes: it.notes,
          }))
        );
      }

      if (ord.kots && Array.isArray(ord.kots) && ord.kots.length > 0) {
        setTableKots(ord.kots);
      } else {
        const kotRes = await authedFetch(`/kitchen/kot?orderNumber=${ord.orderNumber || ""}`);
        if (kotRes.ok) {
          const allKots = await kotRes.json();
          const matchedKots = (allKots || []).filter((k: any) => k.orderId === ord.id);
          setTableKots(
            matchedKots.map((k: any) => ({
              id: k.id,
              ticketNumber: k.ticketNumber,
              status: k.status,
              createdAt: k.createdAt,
              items: (k.kotItems || []).map((ki: any) => ({
                id: ki.id,
                name: ki.menuItem?.name || "Item",
                quantity: ki.quantity,
                status: ki.servedAt ? "SERVED" : k.status,
                notes: ki.notes,
              })),
            }))
          );
        }
      }
    } catch (err) {
      console.error("Failed to load order by ID", err);
    }
  };

  const loadActiveTableOrder = async (overrideTableId?: string, overrideTableNumber?: string) => {
    const targetId = overrideTableId ?? selectedTableId;
    const targetNum = overrideTableNumber ?? initialTable;
    if (!targetId && !targetNum) return;
    try {
      const res = await authedFetch("/tables");
      if (res.ok) {
        const allTables = await res.json();
        const matched = allTables.find((t: any) => (targetId && t.id === targetId) || (targetNum && t.tableNumber === targetNum));
        if (matched) {
          setSelectedTableId(matched.id);
          setTableNumber(matched.tableNumber);
          setTableSection(matched.section || "Main Dining");
          setTableKitchenStage(matched.kitchenStage || null);

          
          if (matched.activeOrderId) {
            const ordRes = await authedFetch(`/orders/${matched.activeOrderId}`);
            if (ordRes.ok) {
              const ord = await ordRes.json();
              if (ord.status === "CANCELLED") {
                // If the entire order is cancelled, clear the active order & running items from cashier table view
                setActiveOrder(null);
                setRunningItems([]);
                setTableKots([]);
                setTableKitchenStage(null);
              } else {
                setActiveOrder(ord);
                if (ord.items && Array.isArray(ord.items)) {
                  const activeOnly = ord.items.filter((it: any) => !it.isVoided && !it.is_voided && Number(it.quantity || 0) > 0);
                  setRunningItems(
                    activeOnly.map((it: any) => ({
                      id: it.id,
                      menuItemId: it.menuItemId || it.menu_item_id || undefined,
                      menuItemName: it.menuItemName || it.item_name || it.name,
                      quantity: it.quantity,
                      unitPriceMinor: Number(it.unitPriceMinor || it.unitPrice || 0),
                      subtotalMinor: Number(it.subtotalMinor || it.subtotal || (it.quantity * it.unitPriceMinor) || 0),
                      status: it.kitchenStatus || it.status || "KOT_SENT",
                      notes: it.notes,
                    }))
                  );
                }

                // Also load KOT tickets for granular multi-wave display
                if (ord.kots && Array.isArray(ord.kots) && ord.kots.length > 0) {
                  setTableKots(ord.kots);
                } else if (matched.currentOrder?.kots && Array.isArray(matched.currentOrder.kots) && matched.currentOrder.kots.length > 0) {
                  setTableKots(matched.currentOrder.kots);
                } else {
                  const kotRes = await authedFetch(`/kitchen/kot?orderNumber=${ord.orderNumber || ""}`);
                  if (kotRes.ok) {
                    const allKots = await kotRes.json();
                    const matchedKots = (allKots || []).filter((k: any) => k.orderId === matched.activeOrderId);
                    setTableKots(
                      matchedKots.map((k: any) => ({
                        id: k.id,
                        ticketNumber: k.ticketNumber,
                        status: k.status,
                        createdAt: k.createdAt,
                        items: (k.kotItems || []).map((ki: any) => ({
                          id: ki.id,
                          name: ki.menuItem?.name || "Item",
                          quantity: ki.quantity,
                          notes: ki.notes || null,
                          status: ki.servedAt ? "SERVED" : (ki.quantity === 0 || k.status === "CANCELLED" ? "CANCELLED" : k.status),
                        })),
                      }))
                    );
                  }
                }
              }
            }
          } else {
            const byTable = await authedFetch(`/orders/by-table/${matched.id}/active`);
            if (byTable.ok) {
              const live = await byTable.json();
              const ordRes = await authedFetch(`/orders/${live.id}`);
              if (ordRes.ok) {
                const ord = await ordRes.json();
                if (ord.status === "CANCELLED") {
                  setActiveOrder(null);
                  setRunningItems([]);
                  setTableKots([]);
                  setTableKitchenStage(null);
                } else {
                  setActiveOrder(ord);
                  if (ord.items && Array.isArray(ord.items)) {
                    const activeOnly = ord.items.filter((it: any) => !it.isVoided && !it.is_voided && Number(it.quantity || 0) > 0);
                    setRunningItems(
                      activeOnly.map((it: any) => ({
                        id: it.id,
                        menuItemId: it.menuItemId || it.menu_item_id || undefined,
                        menuItemName: it.menuItemName || it.item_name || it.name,
                        quantity: it.quantity,
                        unitPriceMinor: Number(it.unitPriceMinor || it.unitPrice || 0),
                        subtotalMinor: Number(it.subtotalMinor || it.subtotal || (it.quantity * it.unitPriceMinor) || 0),
                        status: it.kitchenStatus || it.status || "KOT_SENT",
                        notes: it.notes,
                      }))
                    );
                  }
                  if (ord.kots && Array.isArray(ord.kots)) {
                    setTableKots(ord.kots);
                  }
                }
              }
            } else {
              setActiveOrder(null);
              setRunningItems([]);
              setTableKots([]);
              setTableKitchenStage(null);
            }
          }
        }
      }
    } catch (err) {
      console.error("Failed to load active table order", err);
    }
  };

  const handleServeKot = async (kotId: string) => {
    try {
      const res = await authedFetch(`/kitchen/kot/${kotId}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ toStatus: "SERVED" }),
      });
      if (res.ok) {
        setTableKots((prev) =>
          prev.map((k) =>
            k.id === kotId
              ? {
                  ...k,
                  status: "SERVED",
                  items: k.items.map((it) => ({ ...it, status: "SERVED" })),
                }
              : k
          )
        );
        await loadActiveTableOrder();
      } else {
        const err = await res.json().catch(() => ({}));
        alert(err.error || "Failed to mark KOT served");
      }
    } catch (e) {
      console.error("Failed to serve KOT", e);
    }
  };

  const handleServeAllKots = async () => {
    try {
      setProcessingOrder(true);
      const unserved = tableKots.filter((k) => k.status !== "SERVED");
      for (const kot of unserved) {
        await authedFetch(`/kitchen/kot/${kot.id}/status`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ toStatus: "SERVED" }),
        });
      }
      if (selectedTableId) {
        await authedFetch(`/tables/${selectedTableId}/serve`, { method: "POST" }).catch(() => {});
      }
      await loadActiveTableOrder();
    } catch (e) {
      console.error("Failed to serve all KOTs", e);
    } finally {
      setProcessingOrder(false);
    }
  };

  const handlePrintKotSlip = (kot: (typeof tableKots)[0]) => {
    authedFetch(`/kitchen/kot/${kot.id}/print`, { method: "POST" }).catch(() => {});

    printThermalKot({
      ticketNumber: kot.ticketNumber,
      outletName,
      orderType: orderMode || "DINE IN",
      tableOrTag: tableNumber ? `Table ${tableNumber}` : "Direct",
      stationOrCaptainLabel: "Captain",
      stationOrCaptainValue: waiterName || "Staff",
      createdAt: kot.createdAt,
      items: (kot.items || []).map((it) => ({
        name: it.name,
        quantity: it.quantity || 1,
      })),
    });
  };

  const handleVacateTable = async () => {
    if (!selectedTableId) return;
    try {
      const res = await authedFetch(`/tables/${selectedTableId}/vacant`, {
        method: "POST",
      });
      if (res.ok) {
        alert(`Table ${tableNumber} is now marked VACANT and available for new guests.`);
        if (onBackToTables) onBackToTables();
        else router.replace("/");
      }
    } catch (e) {
      console.error("Failed to vacate table", e);
    }
  };

  const addToCart = (item: MenuItem) => {
    if (!item.isStocked) {
      alert(`${item.name} is currently 86'd (Out of stock).`);
      return;
    }

    const activeUnitMinor = getChannelPriceMinor(item, priceChannel);
    const pricedItem: MenuItem = { ...item, priceMinor: activeUnitMinor };

    posAudio.playItemAdd();

    setCart((prev) => {
      const existingIndex = prev.findIndex((c) => c.item.id === item.id);
      if (existingIndex > -1) {
        const updated = [...prev];
        const nextQty = updated[existingIndex].quantity + 1;
        updated[existingIndex] = {
          ...updated[existingIndex],
          item: pricedItem,
          quantity: nextQty,
          itemTotalMinor: nextQty * activeUnitMinor,
        };
        return updated;
      }
      return [
        ...prev,
        {
          cartItemId: `item_${Date.now()}_${Math.random()}`,
          item: pricedItem,
          quantity: 1,
          itemTotalMinor: activeUnitMinor,
          checked: true,
        },
      ];
    });
  };

  const updateCartItemQty = (cartItemId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((c) => {
          if (c.cartItemId === cartItemId) {
            const nextQty = c.quantity + delta;
            if (nextQty <= 0) return null;
            return {
              ...c,
              quantity: nextQty,
              itemTotalMinor: nextQty * c.item.priceMinor,
            };
          }
          return c;
        })
        .filter(Boolean) as CartItem[]
    );
  };

  const toggleCheckItem = (cartItemId: string) => {
    setCart((prev) =>
      prev.map((c) => (c.cartItemId === cartItemId ? { ...c, checked: !c.checked } : c))
    );
  };

  // Grand Totals Calculation (Running KOT Items + Draft Cart Items - Active Discounts)
  const runningSubtotalMinor = useMemo(
    () => runningItems.reduce((sum, it) => sum + it.subtotalMinor, 0),
    [runningItems]
  );
  const cartSubtotalMinor = useMemo(
    () => cart.reduce((sum, it) => sum + it.itemTotalMinor, 0),
    [cart]
  );
  const totalSubtotalMinor = runningSubtotalMinor + cartSubtotalMinor;
  const netPayablePreTaxMinor = Math.max(0, totalSubtotalMinor - discountMinor);

  // Split items into 0% tax-exempt (e.g., Water 500 Ml) vs GST-taxed items
  const { exemptTotalMinor, taxedTotalMinor } = useMemo(() => {
    let exempt = 0;
    let taxed = 0;
    for (const r of runningItems) {
      const catItem = catalog.find((m) => m.id === r.menuItemId || m.name === r.menuItemName);
      const rate = Number((r as any).taxRate ?? catItem?.taxRate ?? 5);
      if (rate === 0) exempt += r.subtotalMinor;
      else taxed += r.subtotalMinor;
    }
    for (const c of cart) {
      const rate = Number(c.item.taxRate ?? 5);
      if (rate === 0) exempt += c.itemTotalMinor;
      else taxed += c.itemTotalMinor;
    }
    return { exemptTotalMinor: exempt, taxedTotalMinor: taxed };
  }, [runningItems, cart, catalog]);

  const discountOnTaxedMinor = Math.min(discountMinor, taxedTotalMinor);
  const discountOnExemptMinor = Math.max(0, discountMinor - discountOnTaxedMinor);
  const netTaxedMinor = Math.max(0, taxedTotalMinor - discountOnTaxedMinor);
  const netExemptMinor = Math.max(0, exemptTotalMinor - discountOnExemptMinor);

  // 5% GST split: 2.5% CGST + 2.5% SGST (only on taxed items; 0% on water/exempt)
  const isTaxInclusive = taxPricingMode === "INCLUSIVE";
  const taxedBaseMinor = isTaxInclusive
    ? Math.floor((netTaxedMinor * 100) / 105)
    : netTaxedMinor;
  const displayTaxableSubtotalMinor = netExemptMinor + taxedBaseMinor;

  const cgstMinor = useMemo(
    () =>
      isTaxInclusive
        ? Math.floor((taxedBaseMinor * 25) / 1000)
        : Math.round(taxedBaseMinor * 0.025),
    [taxedBaseMinor, isTaxInclusive]
  );
  const sgstMinor = useMemo(
    () =>
      isTaxInclusive
        ? Math.floor((taxedBaseMinor * 25) / 1000)
        : Math.round(taxedBaseMinor * 0.025),
    [taxedBaseMinor, isTaxInclusive]
  );
  const taxMinor = cgstMinor + sgstMinor;

  // Strict 50-paise mathematical rounding rule:
  // If decimal paise < 50 (e.g. 84.45) -> round down to 84.00
  // If decimal paise >= 50 (e.g. 84.55 or 84.50) -> round up to 85.00
  const rawGrandTotalMinor = isTaxInclusive
    ? netPayablePreTaxMinor
    : displayTaxableSubtotalMinor + taxMinor;

  const grandTotalMinor = Math.round(rawGrandTotalMinor / 100) * 100;
  const roundOffMinor = grandTotalMinor - (displayTaxableSubtotalMinor + taxMinor);

  const grandTotalRupees = grandTotalMinor / 100;
  const changeDueRupees = typeof cashTendered === "number" ? Math.max(0, cashTendered - grandTotalRupees) : 0;

  const handleHoldCart = () => {
    if (cart.length === 0 && runningItems.length === 0) {
      alert("Cart is empty.");
      return;
    }
    const heldOrder = {
      id: `hold_${Date.now()}`,
      tableNumber,
      orderType: orderMode,
      itemCount: cart.reduce((s, c) => s + c.quantity, 0) + runningItems.reduce((s, r) => s + r.quantity, 0),
      totalMinor: grandTotalMinor,
      heldAt: new Date().toISOString(),
      customerName: selectedCustomer?.name,
      customerPhone: selectedCustomer?.phone,
      cart,
    };
    try {
      const stored = JSON.parse(localStorage.getItem("kapmeta_held_orders") || "[]");
      stored.push(heldOrder);
      localStorage.setItem("kapmeta_held_orders", JSON.stringify(stored));
      setCart([]);
      refreshHeldCount();
      window.dispatchEvent(new Event("kapmeta_held_orders_updated"));
      posAudio.playCartHeld();
      alert(`Order for Table ${tableNumber} is held/parked.`);
    } catch (e) {
      console.error(e);
    }
  };

  const handleKotAndPrint = async () => {
    if (cart.length === 0) {
      if (runningItems.length > 0) {
        setKotFeedback({
          orderNumber: activeOrder?.orderNumber || "KOT",
          items: runningItems.map((r) => `${r.quantity}x ${r.menuItemName}`),
        });
        return;
      }
      alert("Please select items from the menu grid to create a KOT ticket.");
      return;
    }
    setProcessingOrder(true);
    try {
      const dispatchedList = cart.map((c) => `${c.quantity}x ${c.item.name}`);
      let orderNum = "KOT-NEW";
      let targetOrderId = activeOrder?.id || "";

      if (activeOrder?.id) {
        // Append items to existing order
        const res = await authedFetch(`/orders/${activeOrder.id}/items`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            lines: cart.map((c) => ({
              menuItemId: c.item.id,
              quantity: c.quantity,
              unitPriceMinor: c.item.priceMinor,
              notes: c.notes || undefined,
            })),
          }),
        });
        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          throw new Error(errJson.error || "Failed to add items to active order");
        }
        orderNum = activeOrder.orderNumber;
      } else {
        // Create new order with KOT or Advance Booking
        const isAdvance = Boolean(advanceOrderDetails);
        const resolvedOrderMode =
          orderMode === "DINE_IN" && (!tableNumber || tableNumber === "Direct" || tableNumber === "Select Table" || !selectedTableId)
            ? "PICKUP"
            : orderMode;
        const payload = {
          action: isAdvance ? "DRAFT" : "KOT",
          orderType: resolvedOrderMode,
          channel: orderMode === "DINE_IN" ? "DINE_IN" : priceChannel,
          externalOrderId: channelOrderRef.trim() || undefined,
          tableNumber,
          diningTableId: selectedTableId || undefined,
          covers: coversCount,
          waiterName,
          notes: [orderComment, advanceOrderDetails?.notes].filter(Boolean).join(" | ") || undefined,
          scheduledDate: advanceOrderDetails?.scheduledDate,
          scheduledTime: advanceOrderDetails?.scheduledTime,
          advancePaidRupees: advanceOrderDetails?.advancePaidRupees,
          isAdvance,
          customerId: selectedCustomer?.id || undefined,
          customerName: customerName || selectedCustomer?.name || undefined,
          customerPhone: customerMobile || selectedCustomer?.phone || undefined,
          customerAddress: [customerAddress, customerLocality].filter(Boolean).join(", ") || undefined,
          lines: cart.map((c) => ({
            menuItemId: c.item.id,
            quantity: c.quantity,
            unitPriceMinor: c.item.priceMinor,
            notes: c.notes || undefined,
          })),
          status: isAdvance ? "DRAFT" : "KOT_CREATED",
        };

        const res = await authedFetch("/orders", {
          method: "POST",
          body: JSON.stringify(payload),
        });

        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          throw new Error(errJson.error || (isAdvance ? "Failed to book advance order" : "Failed to send KOT"));
        }

        const resData = await res.json();
        orderNum = resData.orderNumber || "ADV-NEW";
        targetOrderId = resData.id || "";
      }

      if (advanceOrderDetails) {
        posAudio.playPaymentSettled();
        alert(`📅 Advance Order #${orderNum} successfully booked for ${advanceOrderDetails.scheduledDate} at ${advanceOrderDetails.scheduledTime}!\nAdvance Deposit: ₹${advanceOrderDetails.advancePaidRupees || 0}`);
        setAdvanceOrderDetails(null);
      } else {
        posAudio.playKotDispatched();
        if (orderMode !== "DINE_IN") {
          const kotModeLabel =
            priceChannel === "SWIGGY"
              ? "SWIGGY"
              : priceChannel === "ZOMATO"
              ? "ZOMATO"
              : orderMode === "DELIVERY"
              ? "DELIVERY"
              : "TAKE AWAY";
          printThermalKot({
            ticketNumber: orderNum,
            outletName,
            orderType: kotModeLabel,
            tableOrTag: channelOrderRef.trim() || "Direct",
            stationOrCaptainLabel: "Biller",
            stationOrCaptainValue: currentUser?.name || waiterName || "biller",
            createdAt: new Date().toISOString(),
            items: cart.map((c) => ({
              name: c.item.name,
              quantity: c.quantity,
              notes: c.notes || undefined,
            })),
            baseFontPx: receiptFontSize,
            target: "DEFAULT",
            showPrintDialog: true,
          });
        }
        setKotFeedback({
          orderNumber: orderNum,
          items: dispatchedList,
        });
      }

      setCart([]);
      setChannelOrderRef("");
      if (targetOrderId) {
        await loadOrderById(targetOrderId);
      } else {
        await refreshCurrentOrder();
      }
      await loadMenu();
    } catch (err: any) {
      alert(err.message || "Failed to create KOT");
    } finally {
      setProcessingOrder(false);
    }
  };

  const handlePrintAndEBill = async (
    overridePayments?: Array<{ method: string; amountMinor: number }> | unknown,
    options?: { autoPrintAndClose?: boolean }
  ) => {
    if (cart.length === 0 && runningItems.length === 0) {
      alert("Please select items or open a running table to print bill.");
      return;
    }
    const isBillOnlyMode =
      orderMode === "DINE_IN" &&
      !options?.autoPrintAndClose &&
      !Array.isArray(overridePayments);

    if (!isBillOnlyMode && orderMode !== "PICKUP" && isPaymentBlocked) {
      alert("⚠️ Cannot take bill amount: Order has active items in kitchen (KOT).\n\nCustomer cannot pay until all food items have been served to the table.");
      return;
    }
    const explicitPayments = Array.isArray(overridePayments) ? overridePayments : undefined;
    const computedPartial = (["CASH", "UPI", "CARD", "DUE"] as const)
      .map((m) => ({
        method: m,
        amountMinor: Math.round(Number(partialAmounts[m] || 0) * 100),
      }))
      .filter((p) => p.amountMinor > 0);
    const activePayments = explicitPayments || (paymentMethod === "PART" ? computedPartial : undefined);

    if (!isBillOnlyMode && paymentMethod === "PART" && (!activePayments || activePayments.length === 0)) {
      setShowPartialPayModal(true);
      return;
    }
    if (!isBillOnlyMode && activePayments && activePayments.length > 0) {
      const paidSum = activePayments.reduce((s, p) => s + p.amountMinor, 0);
      if (Math.abs(paidSum - grandTotalMinor) > 100) {
        alert(`Partial payment total (₹${(paidSum / 100).toFixed(2)}) must match Bill Total (₹${(grandTotalMinor / 100).toFixed(2)}).`);
        setShowPartialPayModal(true);
        return;
      }
    }
    const effectiveCustomerPhone = (customerMobile || selectedCustomer?.phone || "").trim();
    const effectiveCustomerName = (customerName || selectedCustomer?.name || "").trim();
    const hasDueInSettlement =
      !isBillOnlyMode &&
      (activePayments && activePayments.length > 0
        ? activePayments.some((p) => p.method === "DUE" && p.amountMinor > 0)
        : paymentMethod === "DUE");
    if (
      hasDueInSettlement &&
      (effectiveCustomerPhone.replace(/\D/g, "").length < 10 || effectiveCustomerPhone.startsWith("cust-"))
    ) {
      if (!activePayments || activePayments.length === 0) {
        setPartialAmounts({
          CASH: "",
          UPI: "",
          CARD: "",
          DUE: (grandTotalMinor / 100).toFixed(2),
        });
      }
      setShowPartialPayModal(true);
      return;
    }

    setProcessingOrder(true);
    try {
      const allDisplayItems = [
        ...runningItems.map((r) => {
          const catItem = catalog.find((m) => m.id === r.menuItemId || m.name === r.menuItemName);
          return {
            name: r.menuItemName,
            qty: r.quantity,
            unitPrice: r.unitPriceMinor,
            price: r.subtotalMinor,
            taxRate: Number((r as any).taxRate ?? catItem?.taxRate ?? 5),
          };
        }),
        ...cart.map((c) => ({
          name: c.item.name,
          qty: c.quantity,
          unitPrice: c.item.priceMinor,
          price: c.itemTotalMinor,
          taxRate: Number(c.item.taxRate ?? 5),
        })),
      ];

      const resolvedChannelLabel =
        orderMode === "DINE_IN"
          ? "Dine In"
          : priceChannel === "SWIGGY"
          ? "Swiggy"
          : priceChannel === "ZOMATO"
          ? "Zomato"
          : orderMode === "DELIVERY"
          ? "Delivery"
          : "Pick Up";
      const resolvedOrderTypeLabel =
        orderMode === "DINE_IN" ? "Dine In" : orderMode === "DELIVERY" ? "Delivery" : "Pick Up";

      let orderNumber = activeOrder?.orderNumber || "INV-001";
      let billOnlyOrderId = activeOrder?.id || "";

      if (activeOrder?.id) {
        // If there are staged cart items, append them first
        if (cart.length > 0) {
          const addRes = await authedFetch(`/orders/${activeOrder.id}/items`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              lines: cart.map((c) => ({
                menuItemId: c.item.id,
                quantity: c.quantity,
                unitPriceMinor: c.item.priceMinor,
                notes: c.notes || orderComment || undefined,
              })),
            }),
          });
          if (!addRes.ok) {
            const errJson = await addRes.json().catch(() => ({}));
            throw new Error(errJson.error || "Failed to append items to order");
          }
        }

        // Only settle the order if NOT in bill-only mode (Dine-In / Pick Up Print & E-Bill)
        if (!isBillOnlyMode) {
          const settleRes = await authedFetch(`/orders/${activeOrder.id}/settle`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              paymentMethod: activePayments && activePayments.length > 1 ? "SPLIT" : paymentMethod,
              amountPaidMinor: grandTotalMinor,
              payments: activePayments,
              customerId: selectedCustomer?.id || undefined,
              customerName: effectiveCustomerName || undefined,
              customerPhone: effectiveCustomerPhone || undefined,
            }),
          });

          if (!settleRes.ok) {
            const errJson = await settleRes.json().catch(() => ({}));
            throw new Error(errJson.error || "Failed to settle order");
          }
        }
      } else if (isBillOnlyMode) {
        // Dine-In Print & E-Bill without existing active order: save as KOT order (do NOT settle or clear items)
        const resolvedOrderMode =
          !tableNumber || tableNumber === "Direct" || tableNumber === "Select Table" || !selectedTableId
            ? "PICKUP"
            : "DINE_IN";
        const payload = {
          action: "KOT",
          orderType: resolvedOrderMode,
          channel: orderMode === "DINE_IN" ? "DINE_IN" : priceChannel,
          externalOrderId: channelOrderRef.trim() || undefined,
          tableNumber,
          diningTableId: orderMode === "DINE_IN" ? selectedTableId || undefined : undefined,
          covers: coversCount,
          waiterName,
          notes: orderComment || undefined,
          customerId: selectedCustomer?.id || undefined,
          customerName: customerName || selectedCustomer?.name || undefined,
          customerPhone: customerMobile || selectedCustomer?.phone || undefined,
          lines: cart.map((c) => ({
            menuItemId: c.item.id,
            quantity: c.quantity,
            unitPriceMinor: c.item.priceMinor,
            notes: c.notes || undefined,
          })),
          status: "KOT_CREATED",
        };
        const res = await authedFetch("/orders", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          throw new Error(errJson.error || "Failed to create bill order");
        }
        const resData = await res.json();
        orderNumber = resData.orderNumber || "INV-001";
        billOnlyOrderId = resData.id || "";
      } else {
        // Create and settle new order
        const resolvedOrderMode =
          orderMode === "DINE_IN" && (!tableNumber || tableNumber === "Direct" || tableNumber === "Select Table" || !selectedTableId)
            ? "PICKUP"
            : orderMode;
        const payload = {
          action: "BILL",
          orderType: resolvedOrderMode,
          channel: orderMode === "DINE_IN" ? "DINE_IN" : priceChannel,
          externalOrderId: channelOrderRef.trim() || undefined,
          tableNumber,
          diningTableId: selectedTableId || undefined,
          covers: coversCount,
          waiterName,
          notes: orderComment || undefined,
          paymentMethod: activePayments && activePayments.length > 1 ? "SPLIT" : paymentMethod,
          payments: activePayments,
          isPaid: true,
          discountMinor,
          discountReason: discountReason || undefined,
          customerId: selectedCustomer?.id || undefined,
          customerName: customerName || selectedCustomer?.name || undefined,
          customerPhone: customerMobile || selectedCustomer?.phone || undefined,
          customerAddress: [customerAddress, customerLocality].filter(Boolean).join(", ") || undefined,
          scheduledDate: advanceOrderDetails?.scheduledDate,
          scheduledTime: advanceOrderDetails?.scheduledTime,
          advancePaidRupees: advanceOrderDetails?.advancePaidRupees,
          lines: cart.map((c) => ({
            menuItemId: c.item.id,
            quantity: c.quantity,
            unitPriceMinor: c.item.priceMinor,
            notes: c.notes || undefined,
          })),
          subtotalMinor: totalSubtotalMinor,
          taxTotalMinor: taxMinor,
          grandTotalMinor,
        };

        const res = await authedFetch("/orders", {
          method: "POST",
          body: JSON.stringify(payload),
        });

        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          throw new Error(errJson.error || "Failed to generate bill");
        }

        const resData = await res.json();
        orderNumber = resData.orderNumber || "INV-001";
      }

      if (!isBillOnlyMode) {
        posAudio.playPaymentSettled();
      }

      const billPayload = {
        orderNumber,
        statusHeader: isBillOnlyMode ? "BILL" : "PAID",
        isProvisionalBill: isBillOnlyMode,
        showPrintDialog: isBillOnlyMode || orderMode === "PICKUP",
        target: (
          orderMode === "PICKUP"
            ? "PICKUP_BILL"
            : isBillOnlyMode && orderMode === "DINE_IN"
            ? "DINEIN_BILL"
            : "DEFAULT"
        ) as "DEFAULT" | "PICKUP_BILL" | "DINEIN_BILL",
        tableNumber,
        outletName,
        outletGstin,
        outletAddress,
        fssaiNumber: outletFssai || null,
        orderChannel: resolvedChannelLabel,
        orderTypeLabel: resolvedOrderTypeLabel,
        channelOrderRef: channelOrderRef.trim() || activeOrder?.externalOrderId || null,
        cashierName: currentUser?.name || "biller",
        tokenNumber: tableKots[0]?.ticketNumber || null,
        coversCount: orderMode === "DINE_IN" ? coversCount : undefined,
        deliveryOtp: activeOrder?.customerOtp || null,
        paymentMethod:
          activePayments && activePayments.length > 0
            ? activePayments.map((p) => `${p.method} ₹${(p.amountMinor / 100).toFixed(2)}`).join(" + ")
            : paymentMethod,
        totalSubtotalMinor,
        discountMinor,
        discountReason,
        taxableSubtotalMinor: displayTaxableSubtotalMinor,
        taxMinor,
        cgstMinor,
        sgstMinor,
        roundOffMinor,
        grandTotalMinor,
        cashTendered: typeof cashTendered === "number" ? cashTendered : undefined,
        changeDue: typeof cashTendered === "number" ? changeDueRupees : undefined,
        customerName: customerName || selectedCustomer?.name,
        customerPhone: customerMobile || selectedCustomer?.phone,
        customerAddress: [customerAddress, customerLocality].filter(Boolean).join(", ") || undefined,
        items: allDisplayItems,
        createdAt: new Date().toISOString(),
      };

      if (isBillOnlyMode) {
        // Dine-In Print & E-Bill: print to RP 3220 star and keep all items open until ✓ Settle is pressed
        setCart([]);
        if (orderMode === "DINE_IN") {
          printThermalBill(billPayload, receiptFontSize);
        } else {
          setReceiptModal(billPayload);
        }
        if (billOnlyOrderId) {
          await loadOrderById(billOnlyOrderId);
        } else {
          await refreshCurrentOrder();
        }
        await loadMenu();
        return;
      }

      if (orderMode === "PICKUP") {
        printThermalBill(billPayload, receiptFontSize);
      } else if (!options?.autoPrintAndClose) {
        setReceiptModal(billPayload);
      }

      setCart([]);
      setRunningItems([]);
      setActiveOrder(null);
      setDiscountMinor(0);
      setDiscountReason("");
      setOrderComment("");
      setChannelOrderRef("");
      setPartialAmounts({ CASH: "", UPI: "", CARD: "", DUE: "" });
      setShowPartialPayModal(false);
      setAdvanceOrderDetails(null);

      // Auto-clean any parked draft for this table upon successful settlement
      try {
        const stored = JSON.parse(localStorage.getItem("kapmeta_held_orders") || "[]");
        if (Array.isArray(stored) && tableNumber && tableNumber !== "Select Table") {
          const next = stored.filter((h: any) => h.tableNumber?.trim().toLowerCase() !== tableNumber.trim().toLowerCase());
          if (next.length !== stored.length) {
            localStorage.setItem("kapmeta_held_orders", JSON.stringify(next));
            window.dispatchEvent(new Event("kapmeta_held_orders_updated"));
            refreshHeldCount();
          }
        }
      } catch (e) {
        console.error("Failed to clean held order on settle:", e);
      }

      await loadMenu();
      if ((options?.autoPrintAndClose || orderMode === "PICKUP") && onBackToTables) {
        onBackToTables();
      }
    } catch (err: any) {
      alert(err.message || "Failed to generate bill");
    } finally {
      setProcessingOrder(false);
    }
  };

  const addCustomizedToCart = (item: MenuItemData, customization: CustomizedItemSelection) => {
    const customizedName = `${item.name} (${customization.portion === "HALF" ? "Half" : customization.portion === "FULL" ? "Full" : "Reg"}${customization.addons.length > 0 ? " + " + customization.addons.map((a) => a.name).join(", ") : ""})`;
    const customItem: MenuItem = {
      id: item.id,
      name: customizedName,
      category: item.category,
      priceMinor: customization.finalPriceMinor,
      isVeg: item.isVeg,
      isStocked: item.isStocked ?? true,
      stockQty: item.stockQty ?? 100,
    };

    setCart((prev) => [
      ...prev,
      {
        cartItemId: `item_${Date.now()}_${Math.random()}`,
        item: customItem,
        quantity: 1,
        itemTotalMinor: customization.finalPriceMinor,
        notes: customization.specialInstructions || undefined,
        checked: true,
      },
    ]);
  };

  const categoryItemCounts = useMemo(() => {
    const counts: Record<string, number> = { All: catalog.length };
    for (const item of catalog) {
      counts[item.category] = (counts[item.category] || 0) + 1;
    }
    return counts;
  }, [catalog]);

  const filteredCatalog = useMemo(() => {
    return catalog.filter((item) => {
      const isSearchActive = searchQuery.trim().length > 0;
      const matchCat =
        isSearchActive ||
        selectedCategory === "All" ||
        item.category === selectedCategory;

      const matchSearch =
        !isSearchActive ||
        item.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.category.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (item.shortCode ? item.shortCode.toLowerCase().includes(searchQuery.toLowerCase()) : false);

      let matchDiet = true;
      if (dietaryFilter === "VEG_ONLY") matchDiet = item.isVeg === true;
      else if (dietaryFilter === "NON_VEG_ONLY") matchDiet = item.isVeg === false;
      else if (dietaryFilter === "BESTSELLERS_ONLY") matchDiet = item.priceMinor > 8000 && item.priceMinor < 30000;

      return matchCat && matchSearch && matchDiet;
    });
  }, [catalog, selectedCategory, searchQuery, dietaryFilter]);

  return (
    <div className="pos-billing-container">
      {/* Mode Switcher Bar */}
      <div className="pos-mode-bar">
        <div className="mode-tabs">
          <button
            type="button"
            className={`mode-tab ${orderMode === "DINE_IN" ? "active" : ""}`}
            onClick={() => setOrderMode("DINE_IN")}
          >
            🍽️ Dine In
          </button>
          <button
            type="button"
            className={`mode-tab ${orderMode === "DELIVERY" ? "active" : ""}`}
            onClick={() => setOrderMode("DELIVERY")}
          >
            🛵 Delivery
          </button>
          <button
            type="button"
            className={`mode-tab ${orderMode === "PICKUP" ? "active" : ""}`}
            onClick={() => setOrderMode("PICKUP")}
          >
            🛍️ Pick Up
          </button>
        </div>

        <div className="pos-header-actions">
          {/* Customer CRM Chip */}
          <button
            type="button"
            className="btn-pos-crm-chip"
            onClick={() => setIsCrmModalOpen(true)}
            title="Link Customer & Loyalty"
          >
            <span>👤</span>
            <span>
              {selectedCustomer ? `${selectedCustomer.name}` : "+ Guest CRM"}
            </span>
            {selectedCustomer?.loyaltyPoints ? (
              <span className="crm-pts-pill">{selectedCustomer.loyaltyPoints} pts</span>
            ) : null}
          </button>

          {/* Held Orders Quick Recall Button */}
          <button
            type="button"
            className="btn-pos-held-chip"
            onClick={() => {
              refreshHeldCount();
              setIsHeldDrawerOpen(true);
            }}
            title="Parked / Held Orders (F3)"
          >
            <span>⏸ Held</span>
            {heldOrdersCount > 0 && <span className="held-badge">{heldOrdersCount}</span>}
          </button>

          {/* A2A Telemetry Status HUD */}
          <button
            type="button"
            className="btn-pos-a2a-chip"
            onClick={() => setIsA2aDrawerOpen(true)}
            title="A2A Multi-Agent Telemetry & Mesh Status"
          >
            <span className="a2a-live-dot" />
            <span>A2A (8/8)</span>
          </button>

          {/* Hotkeys Cheatsheet Button */}
          <button
            type="button"
            className="btn-pos-shortcuts-chip"
            onClick={() => setIsShortcutsModalOpen(true)}
            title="Keyboard Shortcuts Cheatsheet (?)"
          >
            <span>⌨️ Hotkeys</span>
          </button>

          {onBackToTables && (
            <button type="button" className="btn-back-tables" onClick={onBackToTables}>
              ← Floor View (Esc)
            </button>
          )}
        </div>
      </div>

      {/* Main 3-Column Layout */}
      <div className="pos-main-grid">
        {/* Column 1: Category Navigation */}
        <div className="pos-categories-sidebar">
          <CategoryNavbar
            categories={categories}
            selectedCategory={selectedCategory}
            onSelectCategory={(cat) => setSelectedCategory(cat)}
            dietaryFilter={dietaryFilter}
            onChangeDietaryFilter={(f) => setDietaryFilter(f)}
            searchQuery={searchQuery}
            onSearchChange={(q) => setSearchQuery(q)}
            categoryItemCounts={categoryItemCounts}
            layout="vertical"
          />
        </div>

        {/* Column 2: Item Grid & Search */}
        <div className="pos-item-grid-panel">
          <div className="items-matrix-scroll">
            {loading ? (
              <div style={{ textAlign: "center", padding: "40px", color: "#94a3b8" }}>
                Loading menu catalog...
              </div>
            ) : filteredCatalog.length === 0 ? (
              <div style={{ textAlign: "center", padding: "40px", color: "#94a3b8" }}>
                No items found matching the current filters.
              </div>
            ) : (
              <div className="items-card-grid">
                {filteredCatalog.map((item) => {
                  const cartItem = cart.find((c) => c.item.id === item.id);
                  const cartQuantity = cartItem ? cartItem.quantity : 0;
                  const channelPriceMinor = getChannelPriceMinor(item, priceChannel);
                  const channelAvailable =
                    priceChannel === "PARCEL"
                      ? item.parcelAvailable !== false
                      : priceChannel === "ZOMATO"
                      ? item.zomatoAvailable !== false
                      : priceChannel === "SWIGGY"
                      ? item.swiggyAvailable !== false
                      : true;

                  return (
                    <AttractiveMenuItemCard
                      key={item.id}
                      item={{
                        ...item,
                        priceMinor: channelPriceMinor,
                        isStocked: item.isStocked && channelAvailable,
                        isBestseller: channelPriceMinor > 8000 && channelPriceMinor < 30000,
                      }}
                      cartQuantity={cartQuantity}
                      onAdd={() => addToCart(item)}
                      onIncrement={() => {
                        if (cartItem) updateCartItemQty(cartItem.cartItemId, 1);
                        else addToCart(item);
                      }}
                      onDecrement={() => {
                        if (cartItem) updateCartItemQty(cartItem.cartItemId, -1);
                      }}
                      onCustomize={(it) => setCustomizingItem(it)}
                    />
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Column 3: Cart, Ticket & Settlement */}
        <div className="pos-cart-panel">
          {/* Store Offline Warning Banner if paused */}
          {!isStoreOnline && (
            <div style={{ background: "#fef2f2", color: "#b91c1c", padding: "6px 10px", fontSize: "0.72rem", fontWeight: 700, textAlign: "center", borderBottom: "1px solid #fecaca" }}>
              ⚠️ STORE IS PAUSED IN OPERATIONS CONTROL
            </div>
          )}

          {/* PetPooja Cart Mode Tabs (Dine In, Delivery, Pick Up) */}
          <div className="petpooja-cart-mode-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={orderMode === "DINE_IN"}
              disabled={!dineInActive}
              className={`petpooja-cart-tab ${orderMode === "DINE_IN" ? "active" : ""} ${!dineInActive ? "channel-paused" : ""}`}
              onClick={() => {
                if (!dineInActive) return;
                setOrderMode("DINE_IN");
                setPriceChannel("DINE_IN");
                setShowCustomerPanel(false);
              }}
              title={!dineInActive ? "Dine-In Operations are paused in Store Operations" : "Dine In"}
            >
              Dine In {!dineInActive && <span className="tab-paused-tag">(Paused)</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={orderMode === "DELIVERY"}
              disabled={!deliveryActive}
              className={`petpooja-cart-tab ${orderMode === "DELIVERY" ? "active" : ""} ${!deliveryActive ? "channel-paused" : ""}`}
              onClick={() => {
                if (!deliveryActive) return;
                setOrderMode("DELIVERY");
                setPriceChannel("PARCEL");
                setShowCustomerPanel(false);
              }}
              title={!deliveryActive ? "Delivery is paused in Store Operations" : "Delivery (Parcel Rates)"}
            >
              Delivery {!deliveryActive && <span className="tab-paused-tag">(Paused)</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={orderMode === "PICKUP"}
              disabled={!takeawayActive}
              className={`petpooja-cart-tab ${orderMode === "PICKUP" ? "active" : ""} ${!takeawayActive ? "channel-paused" : ""}`}
              onClick={() => {
                if (!takeawayActive) return;
                setOrderMode("PICKUP");
                setPriceChannel("PARCEL");
                setShowCustomerPanel(false);
              }}
              title={!takeawayActive ? "Takeaway & Direct Pickup is paused in Store Operations" : "Pick Up (Zomato / Swiggy Rates)"}
            >
              Pick Up {!takeawayActive && <span className="tab-paused-tag">(Paused)</span>}
            </button>
          </div>

          {/* PetPooja Cart Sub-Bar: Action Icons (Customer, Comments, Assign Captain) + Mode/Table Badge */}
          <div className="petpooja-cart-sub-bar">
            <div className="cart-sub-bar-left">
              {/* Customer Panel Toggle */}
              <button
                type="button"
                className={`cart-icon-btn ${showCustomerPanel ? "active" : ""}`}
                onClick={() => setShowCustomerPanel(!showCustomerPanel)}
                title="Toggle Customer Details"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/>
                </svg>
                {(customerMobile || customerName || selectedCustomer) && <span className="icon-badge-dot" />}
              </button>

              {/* Order-Wise Comments Bubble */}
              <button
                type="button"
                className={`cart-icon-btn ${orderComment ? "has-comment" : ""}`}
                onClick={() => setIsOrderCommentsModalOpen(true)}
                title={orderComment ? `Comments: ${orderComment}` : "Order Wise Comments"}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M20 2H4c-1.1 0-1.99.9-1.99 2L2 22l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm-2 12H6v-2h12v2zm0-3H6V9h12v2zm0-3H6V6h12v2z"/>
                </svg>
                {orderComment && <span className="icon-badge-dot comment-dot" />}
              </button>

              {/* Assign Captain Icon */}
              <button
                type="button"
                className="cart-icon-btn"
                onClick={() => setIsAssignCaptainModalOpen(true)}
                title={`Assigned Captain: ${waiterName} (Click to change)`}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M15 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm-9-2V7H4v3H1v2h3v3h2v-3h3v-2H6zm9 4c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/>
                </svg>
              </button>
            </div>

            <div className="cart-sub-bar-right">
              {orderMode === "DINE_IN" ? (
                <div className="table-badge-group">
                  <button
                    type="button"
                    onClick={handleOpenChangeTableModal}
                    title="Change / Switch / Transfer Table"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "5px",
                      background: "transparent",
                      border: "none",
                      padding: 0,
                      cursor: "pointer",
                    }}
                  >
                    <span className="table-tag-icon">T</span>
                    <span className="table-name-label">{tableNumber} ⇄</span>
                  </button>
                  <div className="covers-counter" title="Guest Covers">
                    <span>👤</span>
                    <input
                      type="number"
                      min="1"
                      max="30"
                      value={coversCount}
                      onChange={(e) => setCoversCount(Number(e.target.value))}
                      className="covers-input"
                    />
                  </div>
                  <button
                    type="button"
                    className="waiter-tag-btn"
                    onClick={() => setIsAssignCaptainModalOpen(true)}
                    title="Change Captain"
                  >
                    <span>🧑‍🍳 {waiterName}</span>
                  </button>
                </div>
              ) : orderMode === "PICKUP" ? (
                <div className="petpooja-mode-badge-wrap">
                  <span className="petpooja-mode-badge">Pick Up</span>
                </div>
              ) : (
                <div className="petpooja-mode-badge-wrap" style={{ flexWrap: "wrap", gap: "4px" }}>
                  {[
                    { id: "PARCEL" as PriceChannel, label: "Direct" },
                    { id: "SWIGGY" as PriceChannel, label: "Swiggy" },
                    { id: "ZOMATO" as PriceChannel, label: "Zomato" },
                  ].map((ch) => (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => setPriceChannel(ch.id)}
                      style={{
                        padding: "3px 8px",
                        borderRadius: "4px",
                        fontSize: "0.7rem",
                        fontWeight: 800,
                        cursor: "pointer",
                        border:
                          priceChannel === ch.id
                            ? "1px solid #f59e0b"
                            : "1px solid #334155",
                        background:
                          priceChannel === ch.id
                            ? ch.id === "SWIGGY"
                              ? "#fc8019"
                              : ch.id === "ZOMATO"
                              ? "#e23744"
                              : "#2563eb"
                            : "#0f172a",
                        color: "#ffffff",
                      }}
                    >
                      {ch.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="captain-sub-chip"
                    onClick={() => setIsAssignCaptainModalOpen(true)}
                    title="Change Captain / Delivery Steward"
                  >
                    🧑‍🍳 {waiterName}
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Inline Customer Details Section (Screenshot 2) */}
          {showCustomerPanel && (
            <div className="petpooja-customer-panel">
              <div className="customer-fields-col">
                <div className="cust-field-row">
                  <label>Mobile:</label>
                  <input
                    type="text"
                    value={customerMobile}
                    onChange={(e) => setCustomerMobile(e.target.value)}
                    placeholder="Customer mobile..."
                    className="cust-input"
                  />
                </div>
                <div className="cust-field-row">
                  <label>Name:</label>
                  <input
                    type="text"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="Customer name..."
                    className="cust-input"
                  />
                </div>
                <div className="cust-field-row">
                  <label>Add:</label>
                  <input
                    type="text"
                    value={customerAddress}
                    onChange={(e) => setCustomerAddress(e.target.value)}
                    placeholder="Street / Flat / Address..."
                    className="cust-input"
                  />
                </div>
                <div className="cust-field-row">
                  <label>Locality:</label>
                  <input
                    type="text"
                    value={customerLocality}
                    onChange={(e) => setCustomerLocality(e.target.value)}
                    placeholder="Locality / Landmark..."
                    className="cust-input"
                  />
                </div>
                {orderMode !== "DINE_IN" && (
                  <div className="cust-field-row">
                    <label>Order ID:</label>
                    <input
                      type="text"
                      value={channelOrderRef}
                      onChange={(e) => setChannelOrderRef(e.target.value)}
                      placeholder={`${priceChannel === "SWIGGY" ? "Swiggy" : priceChannel === "ZOMATO" ? "Zomato" : "Channel"} Ref / Order ID...`}
                      className="cust-input"
                    />
                  </div>
                )}
              </div>

              {/* Action Icons Column (Screenshot 2 right side: Copy, Calc, Tax, Discount, Trash) */}
              <div className="customer-action-icons-col">
                {/* 1. Copy Details */}
                <button
                  type="button"
                  className="cust-util-btn"
                  onClick={handleCopyCustomerDetails}
                  title={copyFeedback ? "Copied!" : "Copy Customer Details"}
                >
                  {copyFeedback ? (
                    <span style={{ color: "#16a34a", fontSize: "11px", fontWeight: 800 }}>✓</span>
                  ) : (
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
                    </svg>
                  )}
                </button>

                {/* 2. Calculator */}
                <button
                  type="button"
                  className={`cust-util-btn ${isCalculatorOpen ? "active" : ""}`}
                  onClick={() => setIsCalculatorOpen(!isCalculatorOpen)}
                  title="Quick Calculator"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <rect x="4" y="2" width="16" height="20" rx="2"/>
                    <line x1="8" y1="6" x2="16" y2="6"/>
                    <line x1="16" y1="14" x2="16" y2="18"/>
                    <path d="M16 10h.01M12 10h.01M8 10h.01M12 14h.01M8 14h.01M12 18h.01M8 18h.01"/>
                  </svg>
                </button>

                {/* 3. Tax */}
                <button
                  type="button"
                  className="cust-util-btn"
                  title="Tax: 5% GST (2.5% CGST + 2.5% SGST)"
                  onClick={() => alert(`Tax Details:\n• Subtotal: ₹${(totalSubtotalMinor / 100).toFixed(2)}\n• CGST (2.5%): ₹${((taxMinor / 2) / 100).toFixed(2)}\n• SGST (2.5%): ₹${((taxMinor / 2) / 100).toFixed(2)}\n• Total GST (5%): ₹${(taxMinor / 100).toFixed(2)}`)}
                >
                  <span style={{ fontSize: "11px", fontWeight: 800 }}>%</span>
                </button>

                {/* 4. Discount */}
                <button
                  type="button"
                  className={`cust-util-btn ${discountMinor > 0 ? "has-discount" : ""}`}
                  onClick={() => setIsDiscountModalOpen(true)}
                  title={discountMinor > 0 ? `Discount: -₹${(discountMinor / 100).toFixed(2)}` : "Apply Discount (F4)"}
                >
                  <span style={{ fontSize: "12px" }}>🏷️</span>
                </button>

                {/* 5. Clear Cart (Trash) */}
                <button
                  type="button"
                  className="cust-util-btn btn-trash-cart"
                  onClick={handleClearCart}
                  title="Clear Draft Cart"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <polyline points="3 6 5 6 21 6"/>
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                    <line x1="10" y1="11" x2="10" y2="17"/>
                    <line x1="14" y1="11" x2="14" y2="17"/>
                  </svg>
                </button>
              </div>
            </div>
          )}

          {/* Quick Floating / Dropdown Calculator Popup */}
          {isCalculatorOpen && (
            <div className="petpooja-calc-popup">
              <div className="calc-header">
                <span>🧮 Calculator</span>
                <button type="button" className="calc-close-btn" onClick={() => setIsCalculatorOpen(false)}>✕</button>
              </div>
              <div className="calc-display">{calcInput || "0"}</div>
              <div className="calc-grid">
                {["C", "/", "*", "DEL", "7", "8", "9", "-", "4", "5", "6", "+", "1", "2", "3", "=", "0", "."].map((btn) => (
                  <button
                    key={btn}
                    type="button"
                    className={`calc-btn ${btn === "=" ? "calc-btn-eq" : btn === "C" ? "calc-btn-clear" : ""}`}
                    onClick={() => {
                      if (btn === "DEL") setCalcInput((prev) => prev.slice(0, -1));
                      else handleCalcButtonClick(btn);
                    }}
                  >
                    {btn}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Order Comments Banner (if saved) */}
          {orderComment && (
            <div className="order-comment-banner">
              <div className="comment-banner-left">
                <span className="comment-icon">💬</span>
                <span className="comment-text"><strong>Comment:</strong> {orderComment}</span>
              </div>
              <button
                type="button"
                className="btn-edit-comment"
                onClick={() => setIsOrderCommentsModalOpen(true)}
              >
                Edit
              </button>
            </div>
          )}

          {/* Advance Order Banner (if scheduled) */}
          {advanceOrderDetails && (
            <div className="advance-order-banner">
              <div className="advance-banner-left">
                <span>📅 Scheduled: <strong>{advanceOrderDetails.scheduledDate} at {advanceOrderDetails.scheduledTime}</strong></span>
                {advanceOrderDetails.advancePaidRupees > 0 && (
                  <span className="advance-paid-tag">Paid: ₹{advanceOrderDetails.advancePaidRupees}</span>
                )}
              </div>
              <button
                type="button"
                className="btn-edit-comment"
                onClick={() => setIsAdvanceOrderModalOpen(true)}
              >
                Edit
              </button>
            </div>
          )}

          {/* Parked Draft Detected for this Table Alert Banner */}
          {heldForCurrentTable && (
            <div className="table-held-draft-banner">
              <div className="held-banner-left">
                <span className="held-banner-icon">⏸️</span>
                <div className="held-banner-info">
                  <div className="held-banner-title">
                    <strong>Parked Draft for Table {tableNumber}</strong>
                    <span className="held-banner-badge">
                      {(heldForCurrentTable.cart?.reduce((s: number, c: any) => s + (c.quantity || 1), 0)) || heldForCurrentTable.itemCount || 1} items
                    </span>
                  </div>
                  <div className="held-banner-meta">
                    ₹{((heldForCurrentTable.totalMinor || 0) / 100).toFixed(2)} • Parked {heldForCurrentTable.heldAt ? new Date(heldForCurrentTable.heldAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "earlier"}
                  </div>
                </div>
              </div>
              <div className="held-banner-actions">
                <button
                  type="button"
                  className="btn-held-merge"
                  onClick={handleRestoreCurrentTableHeld}
                  title="Merge items from parked draft into active cart"
                >
                  ➕ Add to Cart
                </button>
                <button
                  type="button"
                  className="btn-held-discard"
                  onClick={handleDiscardCurrentTableHeld}
                  title="Discard this parked draft"
                >
                  🗑️ Discard
                </button>
              </div>
            </div>
          )}

          {/* Cart Table Headers */}
          <div className="cart-table-headers">
            <span className="col-item">ITEMS</span>
            <span className="col-check">CHECK</span>
            <span className="col-qty">QTY</span>
            <span className="col-price">PRICE</span>
          </div>

          {/* Cart Items List */}
          <div className="cart-items-scroll">
            {runningItems.length === 0 && cart.length === 0 ? (
              <div className="empty-cart-state">
                <div style={{ fontSize: "2.5rem", color: "#cbd5e1" }}>🍽️</div>
                <div style={{ fontWeight: 700, color: "#64748b", marginTop: "8px" }}>No Item Selected</div>
                <div style={{ fontSize: "0.75rem", color: "#94a3b8" }}>
                  Please Select Item from Left Menu Item Grid
                </div>
              </div>
            ) : (
              <>
                {/* 1. Multi-KOT Status Strip (auto-hidden once KOT waves are SERVED) */}
                {(() => {
                  const activeRunningKots = tableKots.filter((k) => k.status !== "SERVED" && k.status !== "CANCELLED");
                  if (activeRunningKots.length === 0) return null;
                  return (
                  <div className="running-section-group">
                    <div className="running-section-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span>🍳 RUNNING KOTS ({activeRunningKots.length} {activeRunningKots.length === 1 ? "Wave" : "Waves"})</span>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                        {hasUnservedKots && (
                          <button
                            type="button"
                            style={{
                              background: "#10b981",
                              color: "#fff",
                              border: "none",
                              borderRadius: "4px",
                              padding: "2px 8px",
                              fontSize: "11px",
                              fontWeight: 700,
                              cursor: "pointer",
                            }}
                            onClick={handleServeAllKots}
                            title="Mark all running KOTs as served to table"
                          >
                            🍽️ Serve All
                          </button>
                        )}
                        <span>₹{(runningSubtotalMinor / 100).toFixed(2)}</span>
                      </div>
                    </div>

                    {activeRunningKots.map((kot) => (
                      <div key={kot.id} className="kot-wave-card" style={{ margin: "4px 8px", background: "var(--bg-subtle, #f8fafc)", borderRadius: "6px", padding: "5px 8px", border: "1px solid var(--border, #e2e8f0)" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "0.75rem" }}>
                          <div>
                            <strong style={{ color: "var(--text-primary, #0f172a)" }}>KOT #{kot.ticketNumber}</strong>
                            <span style={{ color: "var(--text-muted, #64748b)", marginLeft: "6px" }}>{new Date(kot.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                            <button
                              type="button"
                              style={{
                                background: "#f1f5f9",
                                color: "#334155",
                                border: "1px solid #cbd5e1",
                                borderRadius: "4px",
                                padding: "2px 6px",
                                fontSize: "11px",
                                cursor: "pointer",
                                display: "inline-flex",
                                alignItems: "center",
                              }}
                              onClick={() => handlePrintKotSlip(kot)}
                              title={`Print KOT #${kot.ticketNumber} slip`}
                            >
                              🖨️
                            </button>
                            {kot.status === "CANCELLED" && (
                              <span style={{ background: "#fef2f2", color: "#dc2626", border: "1px solid #fecaca", padding: "1px 6px", borderRadius: "4px", fontWeight: 700, fontSize: "10px" }}>
                                ❌ CANCELLED
                              </span>
                            )}
                            {kot.status === "SERVED" && (
                              <span style={{ background: "#ecfdf5", color: "#059669", border: "1px solid #a7f3d0", padding: "1px 6px", borderRadius: "4px", fontWeight: 700, fontSize: "10px" }}>
                                ✅ SERVED
                              </span>
                            )}
                            {kot.status === "READY" && (
                              <span style={{ background: "#fef3c7", color: "#d97706", border: "1px solid #fde68a", padding: "1px 6px", borderRadius: "4px", fontWeight: 800, fontSize: "10px", animation: "pulse 1.5s infinite" }}>
                                🔔 READY
                              </span>
                            )}
                            {(kot.status === "PREPARING" || (kot.status as string) === "IN_PREPARATION") && (
                              <span style={{ background: "#fef9c3", color: "#ca8a04", border: "1px solid #fef08a", padding: "1px 6px", borderRadius: "4px", fontWeight: 700, fontSize: "10px" }}>
                                👨‍🍳 COOKING
                              </span>
                            )}
                            {(kot.status === "QUEUED" || (kot.status as string) === "KOT_CREATED" || (kot.status as string) === "PENDING") && (
                              <span style={{ background: "#e0f2fe", color: "#0284c7", border: "1px solid #bae6fd", padding: "1px 6px", borderRadius: "4px", fontWeight: 700, fontSize: "10px" }}>
                                🟡 QUEUED
                              </span>
                            )}

                            {kot.status !== "SERVED" && kot.status !== "CANCELLED" && (kot.items || []).some((it) => Number(it.quantity || 0) > 0) && (
                              <button
                                type="button"
                                style={{
                                  background: kot.status === "READY" ? "#10b981" : "#4f46e5",
                                  color: "#fff",
                                  border: "none",
                                  borderRadius: "4px",
                                  padding: "2px 8px",
                                  fontSize: "10px",
                                  fontWeight: 700,
                                  cursor: "pointer",
                                }}
                                onClick={() => handleServeKot(kot.id)}
                                title={`Mark KOT #${kot.ticketNumber} served to table`}
                              >
                                🍽️ {kot.status === "READY" ? "Serve" : "Mark Served"}
                              </button>
                            )}
                          </div>
                        </div>

                        {(kot.items || []).map((kItem) => {
                          const isItemCancelled = Number(kItem.quantity || 0) === 0 || kItem.status === "CANCELLED" || kot.status === "CANCELLED";
                          const isItemReplace = !isItemCancelled && Boolean(kItem.notes?.includes("REPLACE"));
                          return (
                            <div
                              key={kItem.id}
                              style={{
                                display: "flex",
                                justifyContent: "space-between",
                                alignItems: "center",
                                fontSize: "0.8125rem",
                                padding: "2px 0",
                                marginTop: "3px",
                                borderTop: "1px dotted var(--border, #e2e8f0)",
                                opacity: isItemCancelled ? 0.6 : 1,
                              }}
                            >
                              <span style={{ textDecoration: isItemCancelled ? "line-through" : "none", color: isItemCancelled ? "#94a3b8" : "inherit" }}>
                                {Number(kItem.quantity || 0) > 0 ? `${kItem.quantity}x ` : ""}{kItem.name}{" "}
                                {isItemCancelled ? "(Void)" : isItemReplace ? <span style={{ color: "#b45309", fontWeight: 800, fontSize: "10px" }}>🔄 Replace</span> : ""}
                              </span>
                              <span
                                style={{
                                  fontSize: "10px",
                                  fontWeight: isItemCancelled ? 700 : 500,
                                  color: isItemCancelled ? "#dc2626" : kItem.status === "SERVED" ? "#059669" : "#64748b",
                                }}
                              >
                                {isItemCancelled
                                  ? (kItem.notes?.includes("REPLACED") ? "🔄 Replaced" : "❌ Cancelled")
                                  : kItem.status === "SERVED"
                                  ? "Served"
                                  : "In Kitchen"}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                  );
                })()}

                {runningItems.length > 0 && (
                  <div className="running-section-group">
                    <div className="running-section-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span style={{ fontWeight: 700 }}>
                        {tableKots.length > 0 ? "📋 ALL ORDERED ITEMS (Total Sent)" : "🍳 ORDERED ITEMS (Dispatched)"}
                      </span>
                      <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                        <span style={{ fontWeight: 700, color: "var(--text-primary, #0f172a)" }}>
                          ₹{(runningSubtotalMinor / 100).toFixed(2)}
                        </span>
                        <button
                          type="button"
                          className="btn-replace-items-header"
                          onClick={() => handleOpenReplaceModal()}
                          style={{
                            background: "#fef3c7",
                            color: "#b45309",
                            border: "1px solid #f59e0b",
                            borderRadius: "5px",
                            padding: "3px 8px",
                            fontSize: "11px",
                            fontWeight: 700,
                            cursor: "pointer",
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "3px",
                          }}
                          title="Replace served/cold items with fresh remake or swap item"
                        >
                          🔄 Replace
                        </button>
                        <button
                          type="button"
                          className="btn-cancel-items-header"
                          onClick={() => handleOpenCancelModal()}
                          style={{
                            background: "#fee2e2",
                            color: "#dc2626",
                            border: "1px solid #fca5a5",
                            borderRadius: "5px",
                            padding: "3px 8px",
                            fontSize: "11px",
                            fontWeight: 700,
                            cursor: "pointer",
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "3px",
                          }}
                          title="Cancel or void items from this order"
                        >
                          ✕ Cancel Items
                        </button>
                      </div>
                    </div>
                    {runningItems.map((rItem) => (
                      <div key={rItem.id} className="cart-row running-row">
                        <div className="cart-col-item">
                          <span className="kot-tag">KOT</span>
                          <span className="cart-item-name" title={rItem.notes ? `${rItem.menuItemName} — ${rItem.notes}` : rItem.menuItemName}>
                            {rItem.menuItemName}
                            {rItem.notes?.includes("REPLACE") && (
                              <span
                                style={{
                                  marginLeft: "5px",
                                  fontSize: "9.5px",
                                  fontWeight: 800,
                                  background: "#fef3c7",
                                  color: "#92400e",
                                  border: "1px solid #f59e0b",
                                  borderRadius: "4px",
                                  padding: "0px 4px",
                                }}
                                title={rItem.notes}
                              >
                                🔄 Replace
                              </span>
                            )}
                          </span>
                        </div>
                        <div className="cart-col-check">
                          <span style={{ color: "#16a34a", fontSize: "0.75rem", fontWeight: 600 }}>✓ Sent</span>
                        </div>
                        <div className="cart-col-qty">
                          <span className="qty-val" style={{ fontWeight: 700 }}>{rItem.quantity}</span>
                        </div>
                        <div className="cart-col-price">
                          ₹{(rItem.subtotalMinor / 100).toFixed(2)}
                        </div>
                        <div className="cart-col-actions" style={{ display: "flex", gap: "4px" }}>
                          <button
                            type="button"
                            className="btn-item-action replace"
                            onClick={() => handleOpenReplaceModal(rItem.id)}
                            title="Replace this item (e.g. cold tea -> fresh hot tea)"
                          >
                            🔄 Replace
                          </button>
                          <button
                            type="button"
                            className="btn-item-action move"
                            onClick={() => handleInitiateMoveItem(rItem)}
                            title="Move Item to another Table (Cashier Only)"
                          >
                            ⇄ Move
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* 2. Newly Added Cart Items to Send */}
                {cart.length > 0 && (
                  <div className="new-section-group">
                    {runningItems.length > 0 && (
                      <div className="new-section-header">
                        <span>➕ NEW ITEMS (To Dispatch)</span>
                        <span>₹{(cartSubtotalMinor / 100).toFixed(2)}</span>
                      </div>
                    )}
                    {cart.map((cartItem) => (
                      <div key={cartItem.cartItemId} className="cart-row new-row">
                        <div className="cart-col-item">
                          <span className={`veg-dot ${cartItem.item.isVeg ? "veg" : "non-veg"}`}>●</span>
                          <span className="cart-item-name">{cartItem.item.name}</span>
                        </div>

                        <div className="cart-col-check">
                          <input
                            type="checkbox"
                            checked={cartItem.checked}
                            onChange={() => toggleCheckItem(cartItem.cartItemId)}
                          />
                        </div>

                        <div className="cart-col-qty">
                          <button
                            type="button"
                            className="qty-btn"
                            onClick={() => updateCartItemQty(cartItem.cartItemId, -1)}
                          >
                            -
                          </button>
                          <span className="qty-val">{cartItem.quantity}</span>
                          <button
                            type="button"
                            className="qty-btn"
                            onClick={() => updateCartItemQty(cartItem.cartItemId, 1)}
                          >
                            +
                          </button>
                        </div>

                        <div className="cart-col-price">
                          ₹{(cartItem.itemTotalMinor / 100).toFixed(2)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>

          {/* Cart Summary & Rapid Settlement Footer (Sticky at Bottom) */}
          <div className="cart-settlement-footer">
            {/* Cart Billing Subtotals & Discounts */}
            <div className="cart-financial-breakdown">
              <div className="fin-row">
                <span>Subtotal:</span>
                <span>₹{(displayTaxableSubtotalMinor / 100).toFixed(2)}</span>
              </div>
              <div className="fin-row discount-row">
                <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                  <span>Discount:</span>
                  <button
                    type="button"
                    className="btn-discount-trigger"
                    onClick={() => setIsDiscountModalOpen(true)}
                    title="Apply Discount (F4)"
                  >
                    {discountMinor > 0 ? `✎ ${discountReason}` : "+ Discount (F4)"}
                  </button>
                </div>
                <span className={discountMinor > 0 ? "text-discount-applied" : ""}>
                  {discountMinor > 0 ? `-₹${(discountMinor / 100).toFixed(2)}` : "₹0.00"}
                </span>
              </div>
              <div className="fin-row">
                <span>CGST (2.5%):</span>
                <span>₹{(cgstMinor / 100).toFixed(2)}</span>
              </div>
              <div className="fin-row">
                <span>SGST (2.5%):</span>
                <span>₹{(sgstMinor / 100).toFixed(2)}</span>
              </div>
            </div>

            {/* Split & Tender Modes */}
            <div className="tender-action-bar">
              <div className="split-advance-group">
                <button
                  type="button"
                  className="btn-split"
                  onClick={() => setIsSplitModalOpen(true)}
                >
                  Split
                </button>
                <button
                  type="button"
                  className={`btn-advance-order ${advanceOrderDetails ? "active" : ""}`}
                  onClick={() => setIsAdvanceOrderModalOpen(true)}
                  title="Schedule Advance / Future Order (Date & Time)"
                >
                  {advanceOrderDetails ? "📅 Scheduled" : "Advance Order"}
                </button>
              </div>

              {/* KOT Payment Locked Notice Banner (Only shown if payment is blocked for non-cashier) */}
              {isPaymentBlocked && (
                <div
                  className="kot-locked-payment-banner"
                  style={{
                    background: "rgba(239, 68, 68, 0.1)",
                    border: "1px solid rgba(239, 68, 68, 0.35)",
                    borderRadius: "6px",
                    padding: "8px 10px",
                    margin: "4px 0",
                    width: "100%",
                    display: "flex",
                    alignItems: "flex-start",
                    gap: "8px",
                  }}
                >
                  <span style={{ fontSize: "1rem", lineHeight: 1 }}>🔒</span>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: "0.75rem", fontWeight: 800, color: "#dc2626" }}>
                      Payment Blocked — Order in KOT (Kitchen)
                    </div>
                    <div style={{ fontSize: "0.7rem", color: "#991b1b", marginTop: "2px", lineHeight: 1.3 }}>
                      Food items are still being prepared in the kitchen. Customer cannot pay amount until all items are marked as served to table.
                    </div>
                  </div>
                </div>
              )}

              <div className={`payment-pills-row ${isPaymentBlocked ? "payment-row-locked" : ""}`}>
                <label className={`payment-pill ${paymentMethod === "CASH" ? "selected" : ""} ${isPaymentBlocked ? "disabled-pill" : ""}`}>
                  <input
                    type="radio"
                    name="paymentMode"
                    value="CASH"
                    checked={paymentMethod === "CASH"}
                    disabled={isPaymentBlocked}
                    onChange={() => setPaymentMethod("CASH")}
                  />
                  <span>Cash</span>
                </label>

                <label className={`payment-pill ${paymentMethod === "CARD" ? "selected" : ""} ${isPaymentBlocked ? "disabled-pill" : ""}`}>
                  <input
                    type="radio"
                    name="paymentMode"
                    value="CARD"
                    checked={paymentMethod === "CARD"}
                    disabled={isPaymentBlocked}
                    onChange={() => setPaymentMethod("CARD")}
                  />
                  <span>Card</span>
                </label>

                <label className={`payment-pill ${paymentMethod === "DUE" ? "selected" : ""} ${isPaymentBlocked ? "disabled-pill" : ""}`}>
                  <input
                    type="radio"
                    name="paymentMode"
                    value="DUE"
                    checked={paymentMethod === "DUE"}
                    disabled={isPaymentBlocked}
                    onChange={() => setPaymentMethod("DUE")}
                  />
                  <span>Due</span>
                </label>

                <label
                  className={`payment-pill ${paymentMethod === "PART" ? "selected" : ""} ${isPaymentBlocked ? "disabled-pill" : ""}`}
                  onClick={() => {
                    if (isPaymentBlocked) return;
                    setPaymentMethod("PART");
                    setShowPartialPayModal(true);
                  }}
                >
                  <input
                    type="radio"
                    name="paymentMode"
                    value="PART"
                    checked={paymentMethod === "PART"}
                    disabled={isPaymentBlocked}
                    onChange={() => {
                      setPaymentMethod("PART");
                      setShowPartialPayModal(true);
                    }}
                  />
                  <span>Part</span>
                </label>

                <label
                  className={`payment-pill ${isOtherSelected ? "selected" : ""} ${isPaymentBlocked ? "disabled-pill" : ""}`}
                  onClick={() => {
                    if (isPaymentBlocked) return;
                    if (paymentMethod === "CASH" || paymentMethod === "CARD" || paymentMethod === "DUE") {
                      setPaymentMethod("OTHER");
                    }
                    setIsMoreModalOpen(true);
                  }}
                >
                  <input
                    type="radio"
                    name="paymentMode"
                    value="OTHER"
                    checked={isOtherSelected}
                    disabled={isPaymentBlocked}
                    onChange={() => {
                      if (paymentMethod === "CASH" || paymentMethod === "CARD" || paymentMethod === "DUE") {
                        setPaymentMethod("OTHER");
                      }
                      setIsMoreModalOpen(true);
                    }}
                  />
                  <span>{otherButtonLabel}</span>
                </label>

                <label className={`paid-checkbox-label ${isPaymentBlocked ? "disabled-pill" : ""}`}>
                  <input
                    type="checkbox"
                    checked={isPaidChecked}
                    disabled={isPaymentBlocked}
                    onChange={(e) => setIsPaidChecked(e.target.checked)}
                  />
                  <span>It&apos;s Paid</span>
                </label>
              </div>

              <div className="total-display-badge">
                <span className="total-label">Total</span>
                <span className="total-value">₹{(grandTotalMinor / 100).toFixed(2)}</span>
              </div>
            </div>

            {/* Quick Sub-Options when Other is Selected */}
            {isOtherSelected && (
              <div className="other-options-strip">
                <span className="other-strip-label">⚡ Other Modes:</span>
                <button
                  type="button"
                  className={`other-sub-pill ${paymentMethod === "UPI" ? "active" : ""}`}
                  onClick={() => {
                    setPaymentMethod("UPI");
                    setIsPaidChecked(true);
                  }}
                  title="Pay via UPI (GPay, PhonePe, Paytm, QR)"
                >
                  📱 UPI / QR
                </button>
                <button
                  type="button"
                  className={`other-sub-pill ${paymentMethod.toLowerCase().includes("room service") ? "active" : ""}`}
                  onClick={() => {
                    setIsMoreModalOpen(true);
                  }}
                  title="Charge order to Hotel Room Folio"
                >
                  🏨 Room Service
                </button>
                <button
                  type="button"
                  className="other-sub-pill more-options-btn"
                  onClick={() => setIsMoreModalOpen(true)}
                  title="Open PetPooja More Payment Modal"
                >
                  ⚙️ All Options...
                </button>
              </div>
            )}

            {/* UPI Settlement Strip */}
            {paymentMethod === "UPI" && (
              <div className="upi-tender-strip">
                <div className="upi-tender-left">
                  <span className="upi-badge-icon">📱</span>
                  <div className="upi-vpa-details">
                    <span className="upi-title">Scan & Pay via UPI</span>
                    <span className="upi-vpa-addr">hotelkapila@okaxis</span>
                  </div>
                </div>
                <div className="upi-utr-input-group">
                  <label htmlFor="pos-upi-utr">UTR / Ref (Opt):</label>
                  <input
                    id="pos-upi-utr"
                    type="text"
                    placeholder="e.g. 423985729182"
                    value={upiRefId}
                    onChange={(e) => setUpiRefId(e.target.value)}
                  />
                </div>
                <div className="upi-actions">
                  <button
                    type="button"
                    className="btn-upi-qr-view"
                    onClick={() => setIsMoreModalOpen(true)}
                  >
                    📷 View QR
                  </button>
                </div>
              </div>
            )}

            {/* Room Service Settlement Strip */}
            {paymentMethod.toLowerCase().includes("room service") && (
              <div className="room-tender-strip">
                <div className="room-tender-left">
                  <span className="room-badge-icon">🏨</span>
                  <div className="room-details">
                    <span className="room-title">Charge to Room Folio</span>
                    <span className="room-meta">
                      {roomServiceData?.roomNumber ? `Room #${roomServiceData.roomNumber}` : "Room not specified"}
                      {roomServiceData?.guestName ? ` • Guest: ${roomServiceData.guestName}` : ""}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn-room-edit"
                  onClick={() => setIsMoreModalOpen(true)}
                >
                  ✏️ Edit Room Folio
                </button>
              </div>
            )}

            {/* Bottom Primary CTAs (Sticky & Always Visible) */}
            <div className="cart-cta-buttons">
              <button
                type="button"
                className="btn-hold-cart"
                onClick={handleHoldCart}
                title="Park / Hold Order"
              >
                ⏸ Hold
              </button>

              <button
                type="button"
                className={`btn-print-ebill ${orderMode !== "DINE_IN" && orderMode !== "PICKUP" && isPaymentBlocked ? "btn-payment-blocked" : ""}`}
                onClick={() => handlePrintAndEBill()}
                disabled={processingOrder || (cart.length === 0 && runningItems.length === 0) || (orderMode !== "DINE_IN" && orderMode !== "PICKUP" && isPaymentBlocked)}
                title={
                  orderMode === "PICKUP"
                    ? "Print Pick Up Bill on RP 3220 star, settle order, and return to floor"
                    : orderMode === "DINE_IN"
                    ? "Print Guest Bill (keeps table & items open until Settle is pressed)"
                    : isPaymentBlocked
                    ? "⚠️ Cannot take bill amount: Order has items currently in kitchen (KOT). Food must be served to table first."
                    : "Print & Settle E-Bill"
                }
              >
                {processingOrder
                  ? "Printing..."
                  : orderMode !== "DINE_IN" && orderMode !== "PICKUP" && isPaymentBlocked
                  ? "🔒 In KOT (Pay Blocked)"
                  : orderMode === "PICKUP"
                  ? "Print & Settle"
                  : "Print & E-Bill"}
              </button>

              {orderMode !== "PICKUP" && (
                <button
                  type="button"
                  onClick={() => handlePrintAndEBill(undefined, { autoPrintAndClose: true })}
                  disabled={processingOrder || (cart.length === 0 && runningItems.length === 0) || isPaymentBlocked || String(activeOrder?.status || "").toUpperCase() === "COMPLETED"}
                  title={String(activeOrder?.status || "").toUpperCase() === "COMPLETED" ? "Order is already settled" : "Settle payment and close order"}
                  style={{
                    background: isPaymentBlocked || String(activeOrder?.status || "").toUpperCase() === "COMPLETED" ? "#94a3b8" : "#16a34a",
                    color: "#ffffff",
                    border: "none",
                    borderRadius: "6px",
                    padding: "10px 8px",
                    fontWeight: 800,
                    fontSize: "0.8rem",
                    cursor: (processingOrder || (cart.length === 0 && runningItems.length === 0) || isPaymentBlocked || String(activeOrder?.status || "").toUpperCase() === "COMPLETED") ? "not-allowed" : "pointer",
                    opacity: (processingOrder || (cart.length === 0 && runningItems.length === 0) || isPaymentBlocked || String(activeOrder?.status || "").toUpperCase() === "COMPLETED") ? 0.5 : 1,
                    whiteSpace: "nowrap",
                  }}
                >
                  {String(activeOrder?.status || "").toUpperCase() === "COMPLETED" ? "✓ Settled" : "✓ Settle"}
                </button>
              )}

              <button
                type="button"
                className={`btn-kot-print ${advanceOrderDetails ? "btn-advance-book" : ""}`}
                onClick={handleKotAndPrint}
                disabled={processingOrder || (cart.length === 0 && runningItems.length === 0)}
              >
                {processingOrder
                  ? "Processing..."
                  : advanceOrderDetails
                  ? "📅 Book Advance Order"
                  : orderMode === "DINE_IN"
                  ? "Send KOT (TV)"
                  : "KOT & Print"}
              </button>
            </div>
          </div>
        </div>
      </div>



      {/* Menu Customizer Modal */}
      {customizingItem && (
        <MenuCustomizerModal
          isOpen={Boolean(customizingItem)}
          item={customizingItem}
          onClose={() => setCustomizingItem(null)}
          onConfirm={addCustomizedToCart}
        />
      )}

      {/* KOT Dispatched Success Dialog */}
      {kotFeedback && (
        <div className="modal-backdrop" onClick={() => setKotFeedback(null)}>
          <div className="modal-dialog-card" onClick={(e) => e.stopPropagation()}>
            <div className="dialog-header success-header">
              <span style={{ fontSize: "1.5rem" }}>🍳</span>
              <h3 style={{ margin: 0, fontSize: "1.125rem", fontWeight: 800 }}>KOT Ticket Dispatched!</h3>
            </div>
            <div className="dialog-body">
              <p style={{ margin: "0 0 12px", color: "#334155", fontWeight: 600 }}>
                KOT #{kotFeedback.orderNumber} sent to Kitchen KDS for <strong>Table {tableNumber}</strong>:
              </p>
              <ul className="dispatched-items-list">
                {kotFeedback.items.map((it, idx) => (
                  <li key={idx} style={{ padding: "4px 0", borderBottom: "1px dashed #e2e8f0" }}>{it}</li>
                ))}
              </ul>
            </div>
            <div className="dialog-footer">
              <button
                type="button"
                className="btn-dialog-primary"
                onClick={() => setKotFeedback(null)}
              >
                Continue Ordering
              </button>
              {onBackToTables && (
                <button
                  type="button"
                  className="btn-dialog-secondary"
                  onClick={() => {
                    setKotFeedback(null);
                    onBackToTables();
                  }}
                >
                  Return to Floor View →
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* POS Thermal Receipt Modal */}
      {receiptModal && (
        <div className="modal-backdrop" onClick={() => setReceiptModal(null)}>
          <div className="modal-dialog-card receipt-card" onClick={(e) => e.stopPropagation()}>
            {/* Billing Paper Font Size Selector */}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 16px 0", gap: "8px" }}>
              <span style={{ fontSize: "0.75rem", fontWeight: 700, color: "#cbd5e1" }}>🖨️ Paper Font Size:</span>
              <div style={{ display: "flex", gap: "4px" }}>
                {[
                  { label: "S (12px)", val: 12 },
                  { label: "M (14px)", val: 14 },
                  { label: "L (16px)", val: 16 },
                  { label: "XL (18px)", val: 18 },
                ].map((opt) => (
                  <button
                    key={opt.val}
                    type="button"
                    onClick={() => handleChangeReceiptFontSize(opt.val)}
                    style={{
                      padding: "3px 8px",
                      borderRadius: "5px",
                      fontSize: "0.7rem",
                      fontWeight: 700,
                      cursor: "pointer",
                      border: receiptFontSize === opt.val ? "1px solid #3b82f6" : "1px solid #334155",
                      background: receiptFontSize === opt.val ? "#2563eb" : "#1e293b",
                      color: receiptFontSize === opt.val ? "#ffffff" : "#cbd5e1",
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {(() => {
              const { dateStr, timeStr } = formatReceiptDateParts(receiptModal.createdAt);
              const subFont = Math.max(11, receiptFontSize - 2);
              const totalFont = receiptFontSize + 4;
              const channelStr = (receiptModal.orderChannel || "").trim();
              const isSwiggy = /^swiggy$/i.test(channelStr);
              const isZomato = /^zomato$/i.test(channelStr);
              const isDineIn =
                /^dine[\s_-]?in$/i.test(channelStr) ||
                (!isSwiggy && !isZomato && !/delivery|pick\s*up/i.test(channelStr));
              const cleanTable =
                receiptModal.tableNumber &&
                receiptModal.tableNumber !== "Select Table" &&
                receiptModal.tableNumber !== "Direct"
                  ? receiptModal.tableNumber
                  : "";
              const orderTypeDisplay = isDineIn
                ? cleanTable
                  ? `Dine In: ${cleanTable}`
                  : "Dine In"
                : receiptModal.orderTypeLabel || channelStr || "Delivery";
              const channelHeading = formatOrderChannelLine(
                receiptModal.orderChannel,
                receiptModal.channelOrderRef,
                receiptModal.tableNumber
              );
              const totalQty = (receiptModal.items || []).reduce(
                (s: number, it: any) => s + Number(it.qty || 1),
                0
              );
              const roundOffVal = Number(receiptModal.roundOffMinor || 0) / 100;
              const roundOffText = roundOffVal >= 0 ? `+${roundOffVal.toFixed(2)}` : roundOffVal.toFixed(2);
              const channelBadge = receiptModal.orderChannel ? ` [${receiptModal.orderChannel}]` : "";

              return (
                <div className="receipt-paper" style={{ fontSize: `${receiptFontSize}px` }}>
                  <div className="receipt-header">
                    <div style={{ fontSize: `${subFont}px`, fontWeight: 800, letterSpacing: "0.5px" }}>
                      {receiptModal.statusHeader || "PAID"}
                    </div>
                    <h3 style={{ margin: "2px 0 0", fontWeight: 900, fontSize: `${receiptFontSize + 2}px` }}>
                      {(receiptModal.outletName || outletName || "KAPMETA POS").toUpperCase()}
                    </h3>
                    {(receiptModal.outletAddress || outletAddress) && (
                      <div style={{ fontSize: `${subFont}px`, marginTop: "2px" }}>
                        {receiptModal.outletAddress || outletAddress}
                      </div>
                    )}
                    {(receiptModal.outletGstin || outletGstin) && (
                      <div style={{ fontSize: `${subFont}px`, fontWeight: 600, marginTop: "2px" }}>
                        GSTIN : {receiptModal.outletGstin || outletGstin}
                      </div>
                    )}
                  </div>

                  <div style={{ borderTop: "1px solid #0f172a", margin: "6px 0" }} />
                  {!isDineIn && (
                    <div style={{ fontSize: `${receiptFontSize}px`, fontWeight: 800 }}>{channelHeading}</div>
                  )}
                  {receiptModal.deliveryOtp && (
                    <div style={{ textAlign: "center", fontSize: `${subFont}px`, fontWeight: 800 }}>
                      OTP: {receiptModal.deliveryOtp}
                    </div>
                  )}
                  <div style={{ fontSize: `${subFont}px`, fontWeight: 600, marginTop: "2px" }}>
                    Name: {receiptModal.customerName || ""} {receiptModal.customerPhone ? `(${receiptModal.customerPhone})` : ""}
                  </div>
                  {receiptModal.customerAddress && (
                    <div style={{ fontSize: `${subFont}px`, marginTop: "1px" }}>
                      Adr: {receiptModal.customerAddress}
                    </div>
                  )}

                  <div style={{ borderTop: "1px solid #0f172a", margin: "6px 0" }} />
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: `${subFont}px` }}>
                    <span>
                      Date: {dateStr}
                      {timeStr ? <><br />{timeStr}</> : null}
                    </span>
                    <span style={{ fontWeight: 800 }}>{orderTypeDisplay}</span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: `${subFont}px`, marginTop: "3px" }}>
                    <span>Cashier: {receiptModal.cashierName || currentUser?.name || "biller"}</span>
                    <span>Bill No.: <strong>{receiptModal.orderNumber}</strong></span>
                  </div>
                  {(receiptModal.tokenNumber || (isDineIn && receiptModal.coversCount)) && (
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: `${subFont}px`, marginTop: "2px" }}>
                      <span>
                        {receiptModal.tokenNumber ? (
                          <strong style={{ fontSize: `${receiptFontSize}px` }}>Token No.: {receiptModal.tokenNumber}</strong>
                        ) : null}
                      </span>
                      <span>{isDineIn && receiptModal.coversCount ? `Persons: ${receiptModal.coversCount}` : ""}</span>
                    </div>
                  )}

                  <div style={{ borderTop: "1px solid #0f172a", margin: "6px 0" }} />
                  <table style={{ width: "100%", borderCollapse: "collapse" }}>
                    <thead>
                      <tr style={{ borderBottom: "1px solid #0f172a", fontSize: `${subFont}px` }}>
                        <th style={{ textAlign: "left", padding: "3px 2px" }}>Item</th>
                        <th style={{ textAlign: "center", padding: "3px 2px" }}>Qty.</th>
                        <th style={{ textAlign: "right", padding: "3px 2px" }}>Price</th>
                        <th style={{ textAlign: "right", padding: "3px 2px" }}>Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(receiptModal.items || []).map((it: any, idx: number) => {
                        const qty = Math.max(1, Number(it.qty || 1));
                        const rawLine = Number(it.price || 0);
                        const rawUnit = it.unitPrice !== undefined ? Number(it.unitPrice) : Math.round(rawLine / qty);
                        const isTaxFree = Number(it.taxRate ?? 5) === 0;
                        const useInclusiveEx = receiptModal.taxableSubtotalMinor !== undefined && !isTaxFree;
                        const lineMinor = useInclusiveEx ? Math.floor((rawLine * 100) / 105) : rawLine;
                        const unitMinor = useInclusiveEx ? Math.floor((rawUnit * 100) / 105) : rawUnit;
                        return (
                          <tr key={idx}>
                            <td style={{ padding: "4px 4px 4px 0", fontSize: `${receiptFontSize}px`, fontWeight: 600, verticalAlign: "top" }}>{it.name}</td>
                            <td style={{ padding: "4px", fontSize: `${receiptFontSize}px`, fontWeight: 600, textAlign: "center", verticalAlign: "top" }}>{qty}</td>
                            <td style={{ padding: "4px", fontSize: `${receiptFontSize}px`, fontWeight: 600, textAlign: "right", whiteSpace: "nowrap", verticalAlign: "top" }}>{(unitMinor / 100).toFixed(2)}</td>
                            <td style={{ padding: "4px 0 4px 4px", fontSize: `${receiptFontSize}px`, fontWeight: 600, textAlign: "right", whiteSpace: "nowrap", verticalAlign: "top" }}>{(lineMinor / 100).toFixed(2)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>

                  <div style={{ borderTop: "1px solid #0f172a", margin: "6px 0" }} />
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: `${receiptFontSize}px`, fontWeight: 600 }}>
                    <span>Total Qty: {totalQty}</span>
                    <span>Sub Total &nbsp; {((receiptModal.taxableSubtotalMinor ?? receiptModal.totalSubtotalMinor) / 100).toFixed(2)}</span>
                  </div>
                  {receiptModal.discountMinor > 0 && (
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: `${subFont}px`, fontWeight: 600 }}>
                      <span>Discount ({receiptModal.discountReason || "Courtesy"})</span>
                      <span>-{(receiptModal.discountMinor / 100).toFixed(2)}</span>
                    </div>
                  )}
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: `${subFont}px`, marginTop: "2px" }}>
                    <span />
                    <span>
                      {isDineIn ? "CGST 2.5%" : "SGST 2.5%"} &nbsp;&nbsp;{" "}
                      {(((isDineIn ? receiptModal.cgstMinor : receiptModal.sgstMinor) ?? receiptModal.taxMinor / 2) / 100).toFixed(2)}
                    </span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: `${subFont}px` }}>
                    <span />
                    <span>
                      {isDineIn ? "SGST 2.5%" : "CGST 2.5%"} &nbsp;&nbsp;{" "}
                      {(((isDineIn ? receiptModal.sgstMinor : receiptModal.cgstMinor) ?? receiptModal.taxMinor / 2) / 100).toFixed(2)}
                    </span>
                  </div>

                  <div style={{ borderTop: "1px solid #0f172a", margin: "6px 0" }} />
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: `${subFont}px` }}>
                    <span />
                    <span>Round off &nbsp;&nbsp; {roundOffText}</span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: `${totalFont}px`, fontWeight: 900, marginTop: "2px" }}>
                    <span />
                    <span>Grand Total &nbsp; ₹{(receiptModal.grandTotalMinor / 100).toFixed(2)}</span>
                  </div>

                  {!isDineIn && !receiptModal.isProvisionalBill && (
                    <div style={{ fontSize: `${subFont}px`, fontWeight: 600, marginTop: "4px" }}>
                      Paid via {receiptModal.paymentMethod}{channelBadge}
                    </div>
                  )}
                  {receiptModal.cashTendered !== undefined && (
                    <>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: `${subFont}px`, marginTop: "2px" }}>
                        <span>Cash Tendered:</span>
                        <span>₹{receiptModal.cashTendered.toFixed(2)}</span>
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: `${subFont}px`, fontWeight: 600 }}>
                        <span>Change Returned:</span>
                        <span>₹{(receiptModal.changeDue || 0).toFixed(2)}</span>
                      </div>
                    </>
                  )}

                  {(isSwiggy || isZomato) && (
                    <>
                      <div style={{ borderTop: "1px solid #0f172a", margin: "6px 0" }} />
                      <div style={{ fontSize: `${subFont}px`, fontWeight: 700 }}>
                        Tax to be paid under section 9(5) by Eco
                      </div>
                    </>
                  )}

                  <div style={{ borderTop: "1px solid #0f172a", margin: "8px 0 6px" }} />
                  <div className="receipt-footer" style={{ textAlign: "center", fontSize: `${subFont}px`, fontWeight: 600 }}>
                    {(receiptModal.fssaiNumber || outletFssai) && (
                      <div>FSSAI Lic No. {receiptModal.fssaiNumber || outletFssai}</div>
                    )}
                    <div>Thank You. Please Visit Again.</div>
                  </div>
                </div>
              );
            })()}

            <div className="receipt-actions">
              <button
                type="button"
                className="btn-print-duplicate"
                onClick={() => {
                  const wasProvisional = Boolean(receiptModal.isProvisionalBill);
                  printThermalBill(receiptModal, receiptFontSize);
                  setReceiptModal(null);
                  if (!wasProvisional && onBackToTables) onBackToTables();
                }}
              >
                🖨️ Print Receipt
              </button>
              {!receiptModal.isProvisionalBill && (
                <button
                  type="button"
                  style={{ background: "#4f46e5", color: "#fff", border: "none", padding: "8px 14px", borderRadius: "6px", fontWeight: 700, cursor: "pointer", fontSize: "0.8125rem" }}
                  onClick={async () => {
                    await handleVacateTable();
                    setReceiptModal(null);
                  }}
                >
                  🧹 Clear &amp; Mark Vacant
                </button>
              )}
              <button
                type="button"
                className="btn-close-receipt"
                onClick={() => {
                  const wasProvisional = Boolean(receiptModal.isProvisionalBill);
                  setReceiptModal(null);
                  if (!wasProvisional && onBackToTables) onBackToTables();
                }}
              >
                {receiptModal.isProvisionalBill ? "Close (Keep Table Open)" : "Done / Back to Floor"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* "More" / Other Payment Options Modal (PetPooja UI Parity) */}
      <MorePaymentModal
        isOpen={isMoreModalOpen}
        onClose={() => setIsMoreModalOpen(false)}
        currentMethod={paymentMethod}
        isPaid={isPaidChecked}
        totalMinor={grandTotalMinor}
        onSelectMethod={(method, extraData) => {
          setPaymentMethod(method);
          if (method === "PART") {
            setShowPartialPayModal(true);
          }
          if (extraData?.isPaid !== undefined) {
            setIsPaidChecked(extraData.isPaid);
          }
          if (extraData?.upiRefId) {
            setUpiRefId(extraData.upiRefId);
          }
          if (extraData?.roomNumber) {
            setRoomServiceData({
              roomNumber: extraData.roomNumber,
              guestName: extraData.guestName,
            });
          }
        }}
        onOpenSplitModal={() => {
          setIsMoreModalOpen(false);
          setIsSplitModalOpen(true);
        }}
      />

      {/* Bill Split Tender Modal */}
      {isSplitModalOpen && (
        <BillSplitModal
          cart={cart.map((c) => ({
            cartItemId: c.cartItemId,
            item: { name: c.item.name, priceMinor: c.item.priceMinor },
            quantity: c.quantity,
            itemTotalMinor: c.quantity * c.item.priceMinor,
          }))}
          totalMinor={grandTotalMinor}
          onClose={() => setIsSplitModalOpen(false)}
          onConfirmSplit={(splitDetails) => {
            setPaymentMethod("PART");
            setIsPaidChecked(true);
            setIsSplitModalOpen(false);
            setShowPartialPayModal(true);
          }}
        />
      )}

      {/* Partial Payment & Settle Modal */}
      {showPartialPayModal && (() => {
        const billRupees = grandTotalMinor / 100;
        const enteredList = (["CASH", "UPI", "CARD", "DUE"] as const).map((m) => ({
          method: m,
          amountMinor: Math.round(Number(partialAmounts[m] || 0) * 100),
        }));
        const enteredMinor = enteredList.reduce((s, p) => s + p.amountMinor, 0);
        const remainingMinor = grandTotalMinor - enteredMinor;
        const isMatched = enteredMinor > 0 && Math.abs(remainingMinor) <= 100;
        const dueAmountMinor = enteredList.find((p) => p.method === "DUE")?.amountMinor || 0;
        const hasDue = dueAmountMinor > 0;
        const currentDuePhone = customerMobile.trim();
        const isDuePhoneValid =
          !hasDue ||
          (currentDuePhone.replace(/\D/g, "").length >= 10 && !currentDuePhone.startsWith("cust-"));
        const canSettlePartial = isMatched && isDuePhoneValid;

        return (
          <div className="modal-backdrop" onClick={() => !processingOrder && setShowPartialPayModal(false)}>
            <div
              className="modal-dialog"
              onClick={(e) => e.stopPropagation()}
              style={{
                width: "94%",
                maxWidth: "460px",
                padding: "20px",
                background: "#ffffff",
                color: "#0f172a",
                borderRadius: "14px",
                border: "1px solid #cbd5e1",
                boxShadow: "0 20px 50px rgba(0,0,0,0.35)",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: "1.05rem", fontWeight: 800 }}>💳 Partial Payment &amp; Settle</h3>
                  <div style={{ fontSize: "0.78rem", color: "#64748b", marginTop: "2px" }}>
                    Split payment across Cash, UPI, Card, or Due
                  </div>
                </div>
                <div style={{ textAlign: "right" }}>
                  <div style={{ fontSize: "0.7rem", color: "#64748b", fontWeight: 700 }}>BILL TOTAL</div>
                  <div style={{ fontSize: "1.1rem", fontWeight: 900, color: "#0f172a" }}>₹{billRupees.toFixed(2)}</div>
                </div>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                {(
                  [
                    { key: "CASH", label: "💵 Cash" },
                    { key: "UPI", label: "📱 UPI / QR" },
                    { key: "CARD", label: "💳 Card" },
                    { key: "DUE", label: "📝 Due / Credit" },
                  ] as const
                ).map((row) => (
                  <div
                    key={row.key}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                      background: "#f8fafc",
                      padding: "8px 10px",
                      borderRadius: "8px",
                      border: "1px solid #e2e8f0",
                    }}
                  >
                    <span style={{ width: "115px", fontWeight: 700, fontSize: "0.84rem" }}>{row.label}</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="0.00"
                      value={partialAmounts[row.key]}
                      onChange={(e) =>
                        setPartialAmounts((prev) => ({ ...prev, [row.key]: e.target.value }))
                      }
                      style={{
                        flex: 1,
                        padding: "7px 10px",
                        borderRadius: "6px",
                        border: "1px solid #cbd5e1",
                        background: "#ffffff",
                        fontWeight: 700,
                        fontSize: "0.9rem",
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const otherMinor = enteredList
                          .filter((x) => x.method !== row.key)
                          .reduce((s, x) => s + x.amountMinor, 0);
                        const fill = Math.max(0, grandTotalMinor - otherMinor) / 100;
                        setPartialAmounts((prev) => ({
                          ...prev,
                          [row.key]: fill > 0 ? fill.toFixed(2) : "",
                        }));
                      }}
                      style={{
                        padding: "6px 8px",
                        borderRadius: "6px",
                        border: "1px solid #cbd5e1",
                        background: "#ffffff",
                        color: "#2563eb",
                        fontWeight: 700,
                        fontSize: "0.72rem",
                        cursor: "pointer",
                        whiteSpace: "nowrap",
                      }}
                    >
                      Fill Rem
                    </button>
                  </div>
                ))}
              </div>

              <div
                style={{
                  marginTop: "12px",
                  padding: "10px 12px",
                  borderRadius: "8px",
                  background: isMatched ? "#f0fdf4" : "#fff7ed",
                  border: isMatched ? "1px solid #86efac" : "1px solid #fed7aa",
                  display: "flex",
                  justifyContent: "space-between",
                  fontSize: "0.82rem",
                  fontWeight: 700,
                }}
              >
                <span>Entered: ₹{(enteredMinor / 100).toFixed(2)}</span>
                <span style={{ color: isMatched ? "#15803d" : "#c2410c" }}>
                  {remainingMinor === 0
                    ? "Exact Match ✓"
                    : remainingMinor > 0
                    ? `Remaining: ₹${(remainingMinor / 100).toFixed(2)}`
                    : `Excess: ₹${(Math.abs(remainingMinor) / 100).toFixed(2)}`}
                </span>
              </div>

              {hasDue && (
                <div
                  style={{
                    marginTop: "12px",
                    padding: "10px 12px",
                    borderRadius: "8px",
                    border: `1px solid ${isDuePhoneValid ? "#86efac" : "#fbbf24"}`,
                    background: isDuePhoneValid ? "#f0fdf4" : "#fffbeb",
                  }}
                >
                  <div style={{ fontSize: "0.78rem", fontWeight: 700, color: "#0f172a", marginBottom: "6px" }}>
                    📞 Customer Phone Required for Due (₹{(dueAmountMinor / 100).toFixed(2)})
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                    <input
                      type="tel"
                      value={customerMobile}
                      onChange={(e) => setCustomerMobile(e.target.value)}
                      placeholder="10-digit Phone Number *"
                      autoFocus
                      style={{
                        width: "100%",
                        padding: "7px 9px",
                        borderRadius: "6px",
                        border: `1px solid ${isDuePhoneValid ? "#cbd5e1" : "#f59e0b"}`,
                        fontSize: "0.82rem",
                        fontWeight: 600,
                      }}
                    />
                    <input
                      type="text"
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="Customer Name (optional)"
                      style={{
                        width: "100%",
                        padding: "7px 9px",
                        borderRadius: "6px",
                        border: "1px solid #cbd5e1",
                        fontSize: "0.82rem",
                      }}
                    />
                  </div>
                  {!isDuePhoneValid && (
                    <div style={{ fontSize: "0.72rem", color: "#b45309", marginTop: "5px", fontWeight: 600 }}>
                      Enter at least 10 digits so you can call this customer later to collect Due.
                    </div>
                  )}
                </div>
              )}

              <div style={{ display: "flex", gap: "8px", marginTop: "14px" }}>
                <button
                  type="button"
                  onClick={() => setShowPartialPayModal(false)}
                  disabled={processingOrder}
                  style={{
                    flex: 1,
                    padding: "10px",
                    borderRadius: "8px",
                    border: "1px solid #cbd5e1",
                    background: "#f8fafc",
                    color: "#334155",
                    fontWeight: 700,
                    cursor: "pointer",
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={processingOrder || !canSettlePartial}
                  onClick={() => {
                    const validPayments = enteredList.filter((p) => p.amountMinor > 0);
                    setPaymentMethod("PART");
                    setIsPaidChecked(true);
                    handlePrintAndEBill(validPayments, { autoPrintAndClose: true });
                  }}
                  style={{
                    flex: 2,
                    padding: "10px",
                    borderRadius: "8px",
                    border: "none",
                    background: canSettlePartial ? "#16a34a" : "#94a3b8",
                    color: "#ffffff",
                    fontWeight: 800,
                    cursor: canSettlePartial ? "pointer" : "not-allowed",
                  }}
                >
                  {processingOrder ? "Settling..." : "✓ Settle & Close"}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Discount Modal */}
      <PosDiscountModal
        isOpen={isDiscountModalOpen}
        subtotalMinor={totalSubtotalMinor}
        currentDiscountMinor={discountMinor}
        onClose={() => setIsDiscountModalOpen(false)}
        onApplyDiscount={(minor, reason) => {
          setDiscountMinor(minor);
          setDiscountReason(reason);
        }}
        onRemoveDiscount={() => {
          setDiscountMinor(0);
          setDiscountReason("");
        }}
      />

      {/* Customer CRM Modal */}
      <CustomerCrmModal
        isOpen={isCrmModalOpen}
        onClose={() => setIsCrmModalOpen(false)}
        onSelectCustomer={(cust) => {
          setSelectedCustomer(cust);
          if (cust.name) setCustomerName(cust.name);
          if (cust.phone) setCustomerMobile(cust.phone);
          if (cust.address) setCustomerAddress(cust.address);
          setShowCustomerPanel(true);
        }}
      />

      {/* Held Orders Drawer */}
      <HeldOrdersDrawer
        isOpen={isHeldDrawerOpen}
        onClose={() => {
          setIsHeldDrawerOpen(false);
          refreshHeldCount();
        }}
        onRecallOrder={(held) => {
          if (held.cart && held.cart.length > 0) {
            mergeHeldIntoCart(held.cart);
          }
          if (held.tableNumber) {
            setTableNumber(held.tableNumber);
          }
          if (held.customerName) {
            setSelectedCustomer({
              id: "crm-held",
              name: held.customerName,
              phone: held.customerPhone || "",
              loyaltyPoints: 50,
            });
            setCustomerName(held.customerName);
            if (held.customerPhone) setCustomerMobile(held.customerPhone);
            setShowCustomerPanel(true);
          }
          refreshHeldCount();
        }}
      />

      {/* A2A Multi-Agent Status Drawer */}
      <A2aAgentStatusDrawer
        isOpen={isA2aDrawerOpen}
        onClose={() => setIsA2aDrawerOpen(false)}
      />

      {/* Keyboard Shortcuts Cheatsheet Modal */}
      <PosKeyboardShortcutsModal
        isOpen={isShortcutsModalOpen}
        onClose={() => setIsShortcutsModalOpen(false)}
      />

      {/* Order Wise Comments Modal (PetPooja Screenshot 4) */}
      <OrderCommentsModal
        isOpen={isOrderCommentsModalOpen}
        onClose={() => setIsOrderCommentsModalOpen(false)}
        initialComment={orderComment}
        onSave={(comment) => setOrderComment(comment)}
      />

      {/* Assign Captain Modal (PetPooja Screenshot 3) */}
      <AssignCaptainModal
        isOpen={isAssignCaptainModalOpen}
        onClose={() => setIsAssignCaptainModalOpen(false)}
        currentCaptain={waiterName}
        onSelectCaptain={(captain) => setWaiterName(captain)}
      />

      {/* Advance Order Modal */}
      <AdvanceOrderModal
        isOpen={isAdvanceOrderModalOpen}
        onClose={() => setIsAdvanceOrderModalOpen(false)}
        orderMode={orderMode}
        totalRupees={(grandTotalMinor / 100).toFixed(2)}
        onConfirmAdvance={(details) => setAdvanceOrderDetails(details)}
      />

      {/* Cashier Multi-Item Cancel / Void Modal */}
      {showCancelModal && (
        <div className="modal-backdrop" onClick={() => !cancellingItems && setShowCancelModal(false)}>
          <div
            className="modal-dialog"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "94%",
              maxWidth: "560px",
              padding: "22px",
              background: "#ffffff",
              color: "#0f172a",
              borderRadius: "14px",
              border: "1px solid #e2e8f0",
              boxShadow: "0 25px 60px rgba(15, 23, 42, 0.35)",
              maxHeight: "90vh",
              display: "flex",
              flexDirection: "column",
            }}
          >
            {/* Modal Header */}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid #e2e8f0", paddingBottom: "12px" }}>
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <span style={{ fontSize: "1.2rem", fontWeight: 800, color: "#dc2626" }}>✕</span>
                  <h3 style={{ margin: 0, fontSize: "1.1rem", fontWeight: 800, color: "#0f172a" }}>Cancel / Void Items</h3>
                </div>
                <div style={{ fontSize: "0.78rem", color: "#64748b", marginTop: "3px" }}>
                  Table: <strong style={{ color: "#0f172a" }}>{tableNumber}</strong> {activeOrder?.orderNumber ? `• Order #${activeOrder.orderNumber}` : ""} • Select items & quantities to cancel
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowCancelModal(false)}
                disabled={cancellingItems}
                style={{ background: "#f1f5f9", border: "1px solid #e2e8f0", borderRadius: "6px", width: "30px", height: "30px", color: "#475569", cursor: "pointer", fontSize: "1rem", fontWeight: 700 }}
              >
                ✕
              </button>
            </div>

            {/* Scrollable Item List */}
            <div style={{ flex: 1, overflowY: "auto", margin: "14px 0", paddingRight: "4px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px", padding: "0 4px" }}>
                <span style={{ fontSize: "0.8rem", fontWeight: 700, color: "#475569" }}>
                  DISPATCHED ITEMS ({runningItems.length})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const allSelected = runningItems.every((it) => cancelSelections[it.id]?.selected);
                    const next: Record<string, { selected: boolean; quantity: number }> = {};
                    runningItems.forEach((it) => {
                      next[it.id] = {
                        selected: !allSelected,
                        quantity: cancelSelections[it.id]?.quantity || it.quantity,
                      };
                    });
                    setCancelSelections(next);
                  }}
                  style={{ background: "none", border: "none", color: "#2563eb", fontSize: "0.75rem", fontWeight: 700, cursor: "pointer", padding: "2px 6px" }}
                >
                  {runningItems.every((it) => cancelSelections[it.id]?.selected) ? "Deselect All" : "Select All"}
                </button>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                {runningItems.map((item) => {
                  const sel = cancelSelections[item.id] || { selected: false, quantity: 1 };
                  const uPrice = item.unitPriceMinor || (item.quantity > 0 ? Math.round(item.subtotalMinor / item.quantity) : 0);
                  const isChecked = sel.selected;
                  const cancelQty = Math.min(item.quantity, Math.max(1, sel.quantity || 1));
                  const cancelAmountMinor = cancelQty * uPrice;

                  return (
                    <div
                      key={item.id}
                      style={{
                        padding: "10px 12px",
                        borderRadius: "10px",
                        border: isChecked ? "1.5px solid #ef4444" : "1px solid #e2e8f0",
                        background: isChecked ? "#fff5f5" : "#f8fafc",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "12px",
                        transition: "all 0.15s ease",
                      }}
                    >
                      {/* Left: Checkbox + Item info */}
                      <label style={{ display: "flex", alignItems: "center", gap: "10px", cursor: "pointer", flex: 1 }}>
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={(e) => {
                            setCancelSelections((prev) => ({
                              ...prev,
                              [item.id]: {
                                selected: e.target.checked,
                                quantity: prev[item.id]?.quantity || item.quantity,
                              },
                            }));
                          }}
                          style={{ width: "18px", height: "18px", accentColor: "#dc2626", cursor: "pointer" }}
                        />
                        <div>
                          <div style={{ fontWeight: 700, fontSize: "0.9rem", color: isChecked ? "#991b1b" : "#0f172a" }}>
                            {item.menuItemName}
                          </div>
                          <div style={{ fontSize: "0.75rem", color: "#64748b", marginTop: "2px" }}>
                            Ordered: <strong style={{ color: "#334155" }}>{item.quantity}</strong> • Rate: ₹{(uPrice / 100).toFixed(2)}
                            {isChecked && (
                              <span style={{ marginLeft: "8px", color: "#dc2626", fontWeight: 700 }}>
                                Void Value: ₹{(cancelAmountMinor / 100).toFixed(2)}
                              </span>
                            )}
                          </div>
                        </div>
                      </label>

                      {/* Right: Quantity Stepper (only active if checked) */}
                      {isChecked ? (
                        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                          <button
                            type="button"
                            disabled={cancelQty <= 1 || cancellingItems}
                            onClick={() => {
                              setCancelSelections((prev) => ({
                                ...prev,
                                [item.id]: { selected: true, quantity: Math.max(1, cancelQty - 1) },
                              }));
                            }}
                            style={{
                              width: "28px",
                              height: "28px",
                              borderRadius: "6px",
                              border: "1px solid #cbd5e1",
                              background: "#ffffff",
                              fontSize: "1rem",
                              fontWeight: 800,
                              cursor: cancelQty <= 1 ? "not-allowed" : "pointer",
                              color: "#334155",
                            }}
                          >
                            −
                          </button>
                          <span style={{ minWidth: "24px", textAlign: "center", fontWeight: 800, fontSize: "0.9rem", color: "#dc2626" }}>
                            {cancelQty}
                          </span>
                          <button
                            type="button"
                            disabled={cancelQty >= item.quantity || cancellingItems}
                            onClick={() => {
                              setCancelSelections((prev) => ({
                                ...prev,
                                [item.id]: { selected: true, quantity: Math.min(item.quantity, cancelQty + 1) },
                              }));
                            }}
                            style={{
                              width: "28px",
                              height: "28px",
                              borderRadius: "6px",
                              border: "1px solid #cbd5e1",
                              background: "#ffffff",
                              fontSize: "1rem",
                              fontWeight: 800,
                              cursor: cancelQty >= item.quantity ? "not-allowed" : "pointer",
                              color: "#334155",
                            }}
                          >
                            +
                          </button>
                          {item.quantity > 1 && (
                            <button
                              type="button"
                              onClick={() => {
                                setCancelSelections((prev) => ({
                                  ...prev,
                                  [item.id]: { selected: true, quantity: item.quantity },
                                }));
                              }}
                              style={{
                                padding: "3px 7px",
                                borderRadius: "4px",
                                border: "1px solid #fca5a5",
                                background: cancelQty === item.quantity ? "#fee2e2" : "#ffffff",
                                color: "#b91c1c",
                                fontSize: "10px",
                                fontWeight: 700,
                                cursor: "pointer",
                              }}
                            >
                              All ({item.quantity})
                            </button>
                          )}
                        </div>
                      ) : (
                        <span style={{ fontSize: "0.75rem", color: "#94a3b8", fontStyle: "italic" }}>Not selected</span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Reason for Cancellation Section */}
            <div style={{ borderTop: "1px solid #e2e8f0", paddingTop: "12px", marginTop: "4px" }}>
              <label style={{ fontSize: "0.8125rem", fontWeight: 700, color: "#334155", display: "block", marginBottom: "5px" }}>
                Reason for Cancellation <span style={{ color: "#dc2626" }}>*</span>
              </label>
              <select
                value={cancelReasonPreset}
                onChange={(e) => setCancelReasonPreset(e.target.value)}
                style={{
                  width: "100%",
                  padding: "9px 12px",
                  borderRadius: "8px",
                  background: "#f8fafc",
                  color: "#0f172a",
                  border: "1px solid #cbd5e1",
                  fontSize: "0.85rem",
                  fontWeight: 600,
                  outline: "none",
                }}
              >
                <option value="Wrong Item Punched">Wrong Item Punched by Steward</option>
                <option value="Customer Changed Mind">Customer Changed Mind</option>
                <option value="Food Quality / Taste Complaint">Food Quality / Disliked Taste</option>
                <option value="Kitchen Delay / Late Preparation">Kitchen Delay / Late Preparation</option>
                <option value="Burnt / Defective Food">Burnt / Defective / Cold Food</option>
                <option value="Item Out of Stock">Item Out of Stock / Kitchen Shortage</option>
                <option value="Guest Left Table">Guest Left Table</option>
                <option value="Other">Other (Specify in notes below)</option>
              </select>

              <div style={{ marginTop: "8px" }}>
                <input
                  type="text"
                  placeholder="Additional notes / kitchen feedback (optional)..."
                  value={cancelCustomReason}
                  onChange={(e) => setCancelCustomReason(e.target.value)}
                  style={{
                    width: "100%",
                    padding: "8px 12px",
                    borderRadius: "8px",
                    background: "#f8fafc",
                    color: "#0f172a",
                    border: "1px solid #cbd5e1",
                    fontSize: "0.82rem",
                    outline: "none",
                    boxSizing: "border-box",
                  }}
                  required={cancelReasonPreset === "Other"}
                />
              </div>
            </div>

            {/* Bottom Actions & Summary */}
            {(() => {
              const selectedItems = runningItems.filter((it) => cancelSelections[it.id]?.selected);
              const totalCancelQty = selectedItems.reduce((sum, it) => sum + (cancelSelections[it.id]?.quantity || 1), 0);
              const totalCancelMinor = selectedItems.reduce((sum, it) => {
                const uPrice = it.unitPriceMinor || (it.quantity > 0 ? Math.round(it.subtotalMinor / it.quantity) : 0);
                return sum + (cancelSelections[it.id]?.quantity || 1) * uPrice;
              }, 0);

              return (
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "16px", borderTop: "1px solid #e2e8f0", paddingTop: "12px" }}>
                  <div>
                    {selectedItems.length > 0 ? (
                      <span style={{ fontSize: "0.82rem", fontWeight: 700, color: "#b91c1c" }}>
                        Selected: {selectedItems.length} item{selectedItems.length > 1 ? "s" : ""} ({totalCancelQty} qty) • ₹{(totalCancelMinor / 100).toFixed(2)}
                      </span>
                    ) : (
                      <span style={{ fontSize: "0.78rem", color: "#64748b" }}>
                        Select items to cancel from above
                      </span>
                    )}
                  </div>
                  <div style={{ display: "flex", gap: "8px" }}>
                    <button
                      type="button"
                      onClick={() => setShowCancelModal(false)}
                      disabled={cancellingItems}
                      style={{ padding: "8px 14px", borderRadius: "8px", background: "#f1f5f9", color: "#334155", border: "1px solid #cbd5e1", cursor: "pointer", fontWeight: 700, fontSize: "0.8125rem" }}
                    >
                      Keep Items
                    </button>
                    <button
                      type="button"
                      onClick={handleConfirmCancelItems}
                      disabled={cancellingItems || selectedItems.length === 0}
                      style={{
                        padding: "8px 16px",
                        borderRadius: "8px",
                        background: selectedItems.length === 0 ? "#fca5a5" : "#dc2626",
                        color: "#ffffff",
                        border: "none",
                        cursor: selectedItems.length === 0 ? "not-allowed" : "pointer",
                        fontWeight: 700,
                        fontSize: "0.8125rem",
                        boxShadow: selectedItems.length > 0 ? "0 2px 4px rgba(220, 38, 38, 0.3)" : "none",
                      }}
                    >
                      {cancellingItems ? "Cancelling..." : `Confirm Cancellation (${totalCancelQty})`}
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Cashier Multi-Item Replace Order Modal (Cold/Defective Remake or Swap) */}
      {showReplaceModal && (
        <div className="modal-backdrop" onClick={() => !replacingItems && setShowReplaceModal(false)}>
          <div
            className="modal-dialog"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "94%",
              maxWidth: "600px",
              padding: "22px",
              background: "#ffffff",
              color: "#0f172a",
              borderRadius: "14px",
              border: "1px solid #fde68a",
              boxShadow: "0 25px 60px rgba(15, 23, 42, 0.35)",
              maxHeight: "90vh",
              display: "flex",
              flexDirection: "column",
            }}
          >
            {/* Modal Header */}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid #e2e8f0", paddingBottom: "12px" }}>
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <span style={{ fontSize: "1.2rem" }}>🔄</span>
                  <h3 style={{ margin: 0, fontSize: "1.1rem", fontWeight: 800, color: "#0f172a" }}>Replace Order / Remake Items</h3>
                </div>
                <div style={{ fontSize: "0.78rem", color: "#64748b", marginTop: "3px" }}>
                  Table: <strong style={{ color: "#0f172a" }}>{tableNumber}</strong> {activeOrder?.orderNumber ? `• Order #${activeOrder.orderNumber}` : ""} • Select items & quantities to replace and fire a fresh KOT
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowReplaceModal(false)}
                disabled={replacingItems}
                style={{ background: "#f1f5f9", border: "1px solid #e2e8f0", borderRadius: "6px", width: "30px", height: "30px", color: "#475569", cursor: "pointer", fontSize: "1rem", fontWeight: 700 }}
              >
                ✕
              </button>
            </div>

            {/* Scrollable Item List */}
            <div style={{ flex: 1, overflowY: "auto", margin: "14px 0", paddingRight: "4px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px", padding: "0 4px" }}>
                <span style={{ fontSize: "0.8rem", fontWeight: 700, color: "#475569" }}>
                  DISPATCHED ITEMS ({runningItems.length})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const allSelected = runningItems.every((it) => replaceSelections[it.id]?.selected);
                    const next: Record<string, { selected: boolean; quantity: number; replacementMenuItemId: string }> = {};
                    runningItems.forEach((it) => {
                      next[it.id] = {
                        selected: !allSelected,
                        quantity: replaceSelections[it.id]?.quantity || it.quantity,
                        replacementMenuItemId: replaceSelections[it.id]?.replacementMenuItemId || "",
                      };
                    });
                    setReplaceSelections(next);
                  }}
                  style={{ background: "none", border: "none", color: "#d97706", fontSize: "0.75rem", fontWeight: 700, cursor: "pointer", padding: "2px 6px" }}
                >
                  {runningItems.every((it) => replaceSelections[it.id]?.selected) ? "Deselect All" : "Select All"}
                </button>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                {runningItems.map((item) => {
                  const sel = replaceSelections[item.id] || { selected: false, quantity: 1, replacementMenuItemId: "" };
                  const uPrice = item.unitPriceMinor || (item.quantity > 0 ? Math.round(item.subtotalMinor / item.quantity) : 0);
                  const isChecked = sel.selected;
                  const replaceQty = Math.min(item.quantity, Math.max(1, sel.quantity || 1));
                  const swapItem = sel.replacementMenuItemId ? catalog.find((c) => c.id === sel.replacementMenuItemId) : null;
                  const newUnitPrice = swapItem ? swapItem.priceMinor : uPrice;
                  const diffMinor = (newUnitPrice - uPrice) * replaceQty;

                  return (
                    <div
                      key={item.id}
                      style={{
                        padding: "10px 12px",
                        borderRadius: "10px",
                        border: isChecked ? "1.5px solid #f59e0b" : "1px solid #e2e8f0",
                        background: isChecked ? "#fffbeb" : "#f8fafc",
                        display: "flex",
                        flexDirection: "column",
                        gap: "8px",
                        transition: "all 0.15s ease",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" }}>
                        <label style={{ display: "flex", alignItems: "center", gap: "10px", cursor: "pointer", flex: 1 }}>
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={(e) => {
                              setReplaceSelections((prev) => ({
                                ...prev,
                                [item.id]: {
                                  selected: e.target.checked,
                                  quantity: prev[item.id]?.quantity || item.quantity,
                                  replacementMenuItemId: prev[item.id]?.replacementMenuItemId || "",
                                },
                              }));
                            }}
                            style={{ width: "18px", height: "18px", accentColor: "#d97706", cursor: "pointer" }}
                          />
                          <div>
                            <div style={{ fontWeight: 700, fontSize: "0.9rem", color: isChecked ? "#92400e" : "#0f172a" }}>
                              {item.menuItemName}
                            </div>
                            <div style={{ fontSize: "0.75rem", color: "#64748b", marginTop: "2px" }}>
                              Ordered: <strong style={{ color: "#334155" }}>{item.quantity}</strong> • Rate: ₹{(uPrice / 100).toFixed(2)}
                              {isChecked && (
                                <span style={{ marginLeft: "8px", color: diffMinor === 0 ? "#059669" : "#b45309", fontWeight: 700 }}>
                                  {diffMinor === 0
                                    ? "Extra Charge: ₹0.00 (Same Bill)"
                                    : `Price Diff: ${diffMinor > 0 ? "+" : "-"}₹${(Math.abs(diffMinor) / 100).toFixed(2)}`}
                                </span>
                              )}
                            </div>
                          </div>
                        </label>

                        {isChecked ? (
                          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                            <button
                              type="button"
                              disabled={replaceQty <= 1 || replacingItems}
                              onClick={() => {
                                setReplaceSelections((prev) => ({
                                  ...prev,
                                  [item.id]: { ...sel, selected: true, quantity: Math.max(1, replaceQty - 1) },
                                }));
                              }}
                              style={{
                                width: "28px",
                                height: "28px",
                                borderRadius: "6px",
                                border: "1px solid #cbd5e1",
                                background: "#ffffff",
                                fontSize: "1rem",
                                fontWeight: 800,
                                cursor: replaceQty <= 1 ? "not-allowed" : "pointer",
                                color: "#334155",
                              }}
                            >
                              −
                            </button>
                            <span style={{ minWidth: "24px", textAlign: "center", fontWeight: 800, fontSize: "0.9rem", color: "#b45309" }}>
                              {replaceQty}
                            </span>
                            <button
                              type="button"
                              disabled={replaceQty >= item.quantity || replacingItems}
                              onClick={() => {
                                setReplaceSelections((prev) => ({
                                  ...prev,
                                  [item.id]: { ...sel, selected: true, quantity: Math.min(item.quantity, replaceQty + 1) },
                                }));
                              }}
                              style={{
                                width: "28px",
                                height: "28px",
                                borderRadius: "6px",
                                border: "1px solid #cbd5e1",
                                background: "#ffffff",
                                fontSize: "1rem",
                                fontWeight: 800,
                                cursor: replaceQty >= item.quantity ? "not-allowed" : "pointer",
                                color: "#334155",
                              }}
                            >
                              +
                            </button>
                            {item.quantity > 1 && (
                              <button
                                type="button"
                                onClick={() => {
                                  setReplaceSelections((prev) => ({
                                    ...prev,
                                    [item.id]: { ...sel, selected: true, quantity: item.quantity },
                                  }));
                                }}
                                style={{
                                  padding: "3px 7px",
                                  borderRadius: "4px",
                                  border: "1px solid #fcd34d",
                                  background: replaceQty === item.quantity ? "#fef3c7" : "#ffffff",
                                  color: "#92400e",
                                  fontSize: "10px",
                                  fontWeight: 700,
                                  cursor: "pointer",
                                }}
                              >
                                All ({item.quantity})
                              </button>
                            )}
                          </div>
                        ) : (
                          <span style={{ fontSize: "0.75rem", color: "#94a3b8", fontStyle: "italic" }}>Not selected</span>
                        )}
                      </div>

                      {isChecked && (
                        <div style={{ paddingLeft: "28px" }}>
                          <label style={{ fontSize: "0.72rem", fontWeight: 700, color: "#78350f", display: "block", marginBottom: "3px" }}>
                            Replacement Item (Keep Same for Fresh Hot Remake, or Swap Dish):
                          </label>
                          <select
                            value={sel.replacementMenuItemId}
                            onChange={(e) => {
                              setReplaceSelections((prev) => ({
                                ...prev,
                                [item.id]: { ...sel, replacementMenuItemId: e.target.value },
                              }));
                            }}
                            style={{
                              width: "100%",
                              padding: "6px 10px",
                              borderRadius: "7px",
                              background: "#ffffff",
                              color: "#0f172a",
                              border: "1px solid #fcd34d",
                              fontSize: "0.8rem",
                              fontWeight: 600,
                              outline: "none",
                            }}
                          >
                            <option value="">
                              🔄 Fresh Remake — Same Item ({item.menuItemName}) [₹0.00 extra]
                            </option>
                            {catalog
                              .filter((c) => c.id !== item.menuItemId)
                              .map((c) => {
                                const d = c.priceMinor - uPrice;
                                const diffLabel = d === 0 ? "Same Price" : `${d > 0 ? "+" : "-"}₹${(Math.abs(d) / 100).toFixed(2)}`;
                                return (
                                  <option key={c.id} value={c.id}>
                                    Swap → {c.name} (₹{(c.priceMinor / 100).toFixed(2)} | {diffLabel})
                                  </option>
                                );
                              })}
                          </select>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Reason for Replacement Section */}
            <div style={{ borderTop: "1px solid #e2e8f0", paddingTop: "12px", marginTop: "4px" }}>
              <label style={{ fontSize: "0.8125rem", fontWeight: 700, color: "#334155", display: "block", marginBottom: "5px" }}>
                Reason for Replacement <span style={{ color: "#d97706" }}>*</span>
              </label>
              <select
                value={replaceReasonPreset}
                onChange={(e) => setReplaceReasonPreset(e.target.value)}
                style={{
                  width: "100%",
                  padding: "9px 12px",
                  borderRadius: "8px",
                  background: "#f8fafc",
                  color: "#0f172a",
                  border: "1px solid #cbd5e1",
                  fontSize: "0.85rem",
                  fontWeight: 600,
                  outline: "none",
                }}
              >
                <option value="Item Became Cold / Needs Hot Remake">Item Became Cold / Needs Fresh Hot Remake</option>
                <option value="Spilled / Dropped on Table">Spilled / Dropped in Transit or on Table</option>
                <option value="Food Quality / Taste Complaint">Taste / Salt / Spice Level Issue (Remake)</option>
                <option value="Overcooked / Undercooked / Burnt">Overcooked / Undercooked / Burnt</option>
                <option value="Wrong Item Served / Kitchen Mixup">Wrong Item Served / Kitchen Mixup</option>
                <option value="Customer Requested Swap">Customer Requested Item Swap</option>
                <option value="Other">Other (Specify in notes below)</option>
              </select>

              <div style={{ marginTop: "8px" }}>
                <input
                  type="text"
                  placeholder="Chef instructions (e.g. Make piping hot, serve immediately)..."
                  value={replaceCustomReason}
                  onChange={(e) => setReplaceCustomReason(e.target.value)}
                  style={{
                    width: "100%",
                    padding: "8px 12px",
                    borderRadius: "8px",
                    background: "#f8fafc",
                    color: "#0f172a",
                    border: "1px solid #cbd5e1",
                    fontSize: "0.82rem",
                    outline: "none",
                    boxSizing: "border-box",
                  }}
                  required={replaceReasonPreset === "Other"}
                />
              </div>
            </div>

            {/* Bottom Actions & Summary */}
            {(() => {
              const selectedItems = runningItems.filter((it) => replaceSelections[it.id]?.selected);
              const totalReplaceQty = selectedItems.reduce((sum, it) => sum + (replaceSelections[it.id]?.quantity || 1), 0);
              const totalDiffMinor = selectedItems.reduce((sum, it) => {
                const sel = replaceSelections[it.id];
                const uPrice = it.unitPriceMinor || (it.quantity > 0 ? Math.round(it.subtotalMinor / it.quantity) : 0);
                const swapItem = sel?.replacementMenuItemId ? catalog.find((c) => c.id === sel.replacementMenuItemId) : null;
                const newPrice = swapItem ? swapItem.priceMinor : uPrice;
                return sum + (newPrice - uPrice) * (sel?.quantity || 1);
              }, 0);

              return (
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "16px", borderTop: "1px solid #e2e8f0", paddingTop: "12px", gap: "8px", flexWrap: "wrap" }}>
                  <div>
                    {selectedItems.length > 0 ? (
                      <span style={{ fontSize: "0.82rem", fontWeight: 700, color: "#92400e" }}>
                        Selected: {selectedItems.length} item{selectedItems.length > 1 ? "s" : ""} ({totalReplaceQty} qty) •{" "}
                        {totalDiffMinor === 0
                          ? "₹0.00 Extra (No Double Bill)"
                          : `Bill Diff: ${totalDiffMinor > 0 ? "+" : "-"}₹${(Math.abs(totalDiffMinor) / 100).toFixed(2)}`}
                      </span>
                    ) : (
                      <span style={{ fontSize: "0.78rem", color: "#64748b" }}>
                        Select items to replace from above
                      </span>
                    )}
                  </div>
                  <div style={{ display: "flex", gap: "8px" }}>
                    <button
                      type="button"
                      onClick={() => setShowReplaceModal(false)}
                      disabled={replacingItems}
                      style={{ padding: "8px 14px", borderRadius: "8px", background: "#f1f5f9", color: "#334155", border: "1px solid #cbd5e1", cursor: "pointer", fontWeight: 700, fontSize: "0.8125rem" }}
                    >
                      Keep As-Is
                    </button>
                    <button
                      type="button"
                      onClick={handleConfirmReplaceItems}
                      disabled={replacingItems || selectedItems.length === 0}
                      style={{
                        padding: "8px 16px",
                        borderRadius: "8px",
                        background: selectedItems.length === 0 ? "#fcd34d" : "#d97706",
                        color: "#ffffff",
                        border: "none",
                        cursor: selectedItems.length === 0 ? "not-allowed" : "pointer",
                        fontWeight: 700,
                        fontSize: "0.8125rem",
                        boxShadow: selectedItems.length > 0 ? "0 2px 4px rgba(217, 119, 6, 0.35)" : "none",
                      }}
                    >
                      {replacingItems ? "Dispatching..." : `🔄 Replace & Fire KOT (${totalReplaceQty})`}
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Cashier Move Item Modal with Destination Table & Mandatory Reason */}
      {moveTargetItem && (
        <div className="modal-backdrop" onClick={() => !movingItem && setMoveTargetItem(null)}>
          <div
            className="modal-dialog"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "92%",
              maxWidth: "440px",
              padding: "22px",
              background: "#ffffff",
              color: "#0f172a",
              borderRadius: "14px",
              border: "1px solid #e2e8f0",
              boxShadow: "0 20px 50px rgba(15, 23, 42, 0.35)",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid #e2e8f0", paddingBottom: "12px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span style={{ fontSize: "1.15rem", fontWeight: 800, color: "#2563eb" }}>⇄</span>
                <h3 style={{ margin: 0, fontSize: "1.05rem", fontWeight: 800, color: "#0f172a" }}>Move Item to Another Table</h3>
              </div>
              <button
                type="button"
                onClick={() => setMoveTargetItem(null)}
                disabled={movingItem}
                style={{ background: "#f1f5f9", border: "1px solid #e2e8f0", borderRadius: "6px", width: "28px", height: "28px", color: "#475569", cursor: "pointer", fontSize: "0.95rem", fontWeight: 700 }}
              >
                ✕
              </button>
            </div>

            <div style={{ marginTop: "14px", padding: "12px", background: "#eff6ff", border: "1px solid #bfdbfe", borderRadius: "8px" }}>
              <div style={{ fontWeight: 800, fontSize: "0.9375rem", color: "#1e40af" }}>
                {moveTargetItem.menuItemName} (Qty: {moveTargetItem.quantity})
              </div>
              <div style={{ fontSize: "0.78rem", color: "#475569", marginTop: "3px", fontWeight: 600 }}>
                From Table: {tableNumber} • Amount: ₹{(moveTargetItem.subtotalMinor / 100).toFixed(2)}
              </div>
              <div style={{ fontSize: "0.72rem", color: "#0369a1", marginTop: "5px", fontWeight: 600 }}>
                🛡️ Cashier permission verified • Audit record will be logged
              </div>
            </div>

            <div style={{ marginTop: "16px" }}>
              <label style={{ fontSize: "0.8125rem", fontWeight: 700, color: "#334155", display: "block", marginBottom: "6px" }}>
                Destination Table (To) <span style={{ color: "#dc2626" }}>*</span>
              </label>
              <select
                value={moveTargetTableId}
                onChange={(e) => setMoveTargetTableId(e.target.value)}
                style={{
                  width: "100%",
                  padding: "10px 12px",
                  borderRadius: "8px",
                  background: "#f8fafc",
                  color: "#0f172a",
                  border: "1px solid #cbd5e1",
                  fontSize: "0.875rem",
                  fontWeight: 600,
                  outline: "none",
                }}
                required
              >
                <option value="" style={{ color: "#64748b", background: "#ffffff" }}>Select destination table...</option>
                {allFloorTables.map((t) => (
                  <option key={t.id} value={t.id} style={{ color: "#0f172a", background: "#ffffff" }}>
                    Table {t.tableNumber} ({t.section || "General"}) - {t.status}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ marginTop: "14px" }}>
              <label style={{ fontSize: "0.8125rem", fontWeight: 700, color: "#334155", display: "block", marginBottom: "6px" }}>
                Reason for Move <span style={{ color: "#dc2626" }}>*</span>
              </label>
              <select
                value={moveReasonPreset}
                onChange={(e) => setMoveReasonPreset(e.target.value)}
                style={{
                  width: "100%",
                  padding: "10px 12px",
                  borderRadius: "8px",
                  background: "#f8fafc",
                  color: "#0f172a",
                  border: "1px solid #cbd5e1",
                  fontSize: "0.875rem",
                  fontWeight: 600,
                  outline: "none",
                }}
              >
                <option value="Customer Shifted Table" style={{ color: "#0f172a", background: "#ffffff" }}>Customer Shifted Table</option>
                <option value="Merged with Another Table" style={{ color: "#0f172a", background: "#ffffff" }}>Merged with Another Table</option>
                <option value="Order Punched on Wrong Table" style={{ color: "#0f172a", background: "#ffffff" }}>Order Punched on Wrong Table</option>
                <option value="Guest Seating / AC Preference" style={{ color: "#0f172a", background: "#ffffff" }}>Guest Seating / AC Preference</option>
                <option value="Other" style={{ color: "#0f172a", background: "#ffffff" }}>Other (Specify Below)</option>
              </select>

              {moveReasonPreset === "Other" && (
                <textarea
                  placeholder="Enter detailed reason for moving item (Mandatory)..."
                  value={moveCustomReason}
                  onChange={(e) => setMoveCustomReason(e.target.value)}
                  style={{
                    width: "100%",
                    marginTop: "8px",
                    padding: "10px 12px",
                    borderRadius: "8px",
                    background: "#f8fafc",
                    color: "#0f172a",
                    border: "1px solid #cbd5e1",
                    minHeight: "72px",
                    boxSizing: "border-box",
                    fontSize: "0.84rem",
                    outline: "none",
                  }}
                  required
                />
              )}
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px", marginTop: "20px" }}>
              <button
                type="button"
                onClick={() => setMoveTargetItem(null)}
                disabled={movingItem}
                style={{ padding: "9px 16px", borderRadius: "8px", background: "#f1f5f9", color: "#334155", border: "1px solid #cbd5e1", cursor: "pointer", fontWeight: 700, fontSize: "0.8125rem" }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmMoveItem}
                disabled={movingItem}
                style={{ padding: "9px 16px", borderRadius: "8px", background: "#2563eb", color: "#ffffff", border: "none", cursor: "pointer", fontWeight: 700, fontSize: "0.8125rem" }}
              >
                {movingItem ? "Moving..." : "Confirm Move"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cashier Change / Switch / Transfer Table Modal */}
      {showChangeTableModal && (
        <div className="modal-backdrop" onClick={() => !changingTable && setShowChangeTableModal(false)}>
          <div
            className="modal-dialog"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "94%",
              maxWidth: "560px",
              padding: "20px",
              background: "#ffffff",
              color: "#0f172a",
              borderRadius: "14px",
              border: "1px solid #cbd5e1",
              boxShadow: "0 20px 50px rgba(0,0,0,0.35)",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
              <div>
                <h3 style={{ margin: 0, fontSize: "1.05rem", fontWeight: 800 }}>
                  🪑 Change Table (Current: {tableNumber})
                </h3>
                <div style={{ fontSize: "0.78rem", color: "#64748b", marginTop: "2px" }}>
                  {activeOrder?.id
                    ? "Transfer active running order to another table or switch your billing view."
                    : "Select a table from the floor to bill or open."}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowChangeTableModal(false)}
                style={{ border: "1px solid #cbd5e1", background: "#f8fafc", borderRadius: "6px", padding: "4px 10px", fontWeight: 700, cursor: "pointer" }}
              >
                ✕
              </button>
            </div>

            {activeOrder?.id && selectedTableId && (
              <div style={{ display: "flex", gap: "8px", marginBottom: "12px" }}>
                <button
                  type="button"
                  onClick={() => setChangeTableAction("TRANSFER")}
                  style={{
                    flex: 1,
                    padding: "8px 10px",
                    borderRadius: "8px",
                    border: changeTableAction === "TRANSFER" ? "2px solid #2563eb" : "1px solid #cbd5e1",
                    background: changeTableAction === "TRANSFER" ? "#eff6ff" : "#f8fafc",
                    color: changeTableAction === "TRANSFER" ? "#1d4ed8" : "#334155",
                    fontWeight: 700,
                    fontSize: "0.78rem",
                    cursor: "pointer",
                  }}
                >
                  ⇄ Transfer Running Order
                </button>
                <button
                  type="button"
                  onClick={() => setChangeTableAction("SWITCH")}
                  style={{
                    flex: 1,
                    padding: "8px 10px",
                    borderRadius: "8px",
                    border: changeTableAction === "SWITCH" ? "2px solid #2563eb" : "1px solid #cbd5e1",
                    background: changeTableAction === "SWITCH" ? "#eff6ff" : "#f8fafc",
                    color: changeTableAction === "SWITCH" ? "#1d4ed8" : "#334155",
                    fontWeight: 700,
                    fontSize: "0.78rem",
                    cursor: "pointer",
                  }}
                >
                  👁️ Switch POS Table View
                </button>
              </div>
            )}

            {changeTableAction === "TRANSFER" && activeOrder?.id && selectedTableId && (
              <div style={{ marginBottom: "12px" }}>
                <label style={{ fontSize: "0.76rem", fontWeight: 700, color: "#334155", display: "block", marginBottom: "4px" }}>
                  Transfer Reason:
                </label>
                <select
                  value={changeTableReason}
                  onChange={(e) => setChangeTableReason(e.target.value)}
                  style={{ width: "100%", padding: "8px 10px", borderRadius: "8px", border: "1px solid #cbd5e1", background: "#f8fafc", fontSize: "0.82rem", fontWeight: 600 }}
                >
                  <option value="Customer Shifted Table">Customer Shifted Table</option>
                  <option value="Merged with Another Table">Merged with Another Table</option>
                  <option value="Order Punched on Wrong Table">Order Punched on Wrong Table</option>
                  <option value="Guest Seating / AC Preference">Guest Seating / AC Preference</option>
                </select>
              </div>
            )}

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(110px, 1fr))", gap: "8px", maxHeight: "300px", overflowY: "auto" }}>
              {allFloorTables.map((t) => {
                const isCurrent = t.id === selectedTableId;
                const isOccupied = String(t.status || "").toUpperCase() !== "VACANT";
                return (
                  <button
                    key={t.id}
                    type="button"
                    disabled={changingTable || isCurrent}
                    onClick={() => handleSelectFloorTable(t)}
                    style={{
                      padding: "10px 8px",
                      borderRadius: "8px",
                      border: isCurrent
                        ? "2px solid #2563eb"
                        : isOccupied
                        ? "1px solid #f59e0b"
                        : "1px solid #16a34a",
                      background: isCurrent ? "#eff6ff" : isOccupied ? "#fffbeb" : "#f0fdf4",
                      color: "#0f172a",
                      cursor: isCurrent ? "default" : "pointer",
                      textAlign: "center",
                    }}
                  >
                    <div style={{ fontWeight: 800, fontSize: "0.88rem" }}>Table {t.tableNumber}</div>
                    <div style={{ fontSize: "0.68rem", color: "#64748b", marginTop: "2px" }}>
                      {isCurrent ? "Current" : t.status || "VACANT"}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      <style jsx>{`
        .pos-billing-container {
          display: flex;
          flex-direction: column;
          height: calc(100vh - 56px);
          max-height: calc(100vh - 56px);
          background: var(--bg-base, #0b132b);
          overflow: hidden;
        }

        .pos-mode-bar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 6px 14px;
          background: var(--bg-card, #111c38);
          border-bottom: 1px solid var(--border, #1e293b);
          flex-shrink: 0;
        }
        .mode-tabs {
          display: flex;
          gap: 6px;
        }
        .mode-tab {
          background: transparent;
          border: none;
          padding: 6px 14px;
          border-radius: 4px;
          font-size: 0.75rem;
          font-weight: 700;
          color: var(--text-secondary, #94a3b8);
          cursor: pointer;
          transition: all 0.15s;
        }
        .mode-tab.active {
          background: var(--bg-elevated, #1e293b);
          color: #f87171;
          box-shadow: inset 0 -2px 0 #dc2626;
        }

        .pos-header-actions {
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .btn-pos-crm-chip {
          background: rgba(16, 185, 129, 0.15);
          color: #34d399;
          border: 1px solid rgba(16, 185, 129, 0.3);
          padding: 4px 10px;
          border-radius: 6px;
          font-size: 0.72rem;
          font-weight: 700;
          display: flex;
          align-items: center;
          gap: 6px;
          cursor: pointer;
          transition: all 0.12s;
        }
        .btn-pos-crm-chip:hover {
          background: rgba(16, 185, 129, 0.25);
        }
        .crm-pts-pill {
          background: #10b981;
          color: #ffffff;
          padding: 1px 5px;
          border-radius: 999px;
          font-size: 0.65rem;
        }
        .btn-pos-held-chip {
          background: rgba(245, 158, 11, 0.15);
          color: #fbbf24;
          border: 1px solid rgba(245, 158, 11, 0.3);
          padding: 4px 10px;
          border-radius: 6px;
          font-size: 0.72rem;
          font-weight: 700;
          display: flex;
          align-items: center;
          gap: 6px;
          cursor: pointer;
          transition: all 0.12s;
        }
        .btn-pos-held-chip:hover {
          background: rgba(245, 158, 11, 0.25);
        }
        .held-badge {
          background: #d97706;
          color: #ffffff;
          padding: 1px 6px;
          border-radius: 999px;
          font-size: 0.65rem;
          font-weight: 800;
        }
        .btn-pos-a2a-chip {
          background: var(--bg-elevated, #1e293b);
          color: var(--text-primary, #f8fafc);
          border: 1px solid var(--border-strong, #334155);
          padding: 4px 10px;
          border-radius: 6px;
          font-size: 0.72rem;
          font-weight: 700;
          display: flex;
          align-items: center;
          gap: 6px;
          cursor: pointer;
          transition: background 0.12s;
        }
        .btn-pos-a2a-chip:hover {
          background: var(--bg-card, #111c38);
        }
        .a2a-live-dot {
          width: 7px;
          height: 7px;
          border-radius: 50%;
          background: #10b981;
          box-shadow: 0 0 5px #10b981;
        }
        .btn-pos-shortcuts-chip {
          background: var(--btn-normal-bg, #1e293b);
          color: var(--btn-normal-text, #94a3b8);
          border: 1px solid var(--btn-normal-border, #334155);
          padding: 4px 8px;
          border-radius: 6px;
          font-size: 0.72rem;
          font-weight: 700;
          cursor: pointer;
          transition: all 0.12s;
        }
        .btn-pos-shortcuts-chip:hover {
          background: var(--btn-normal-hover, #334155);
          color: #f8fafc;
        }

        .btn-back-tables {
          background: var(--btn-secondary-bg, #334155);
          border: 1px solid var(--btn-secondary-border, #475569);
          padding: 4px 12px;
          border-radius: 4px;
          font-size: 0.75rem;
          font-weight: 700;
          color: var(--btn-secondary-text, #f8fafc);
          cursor: pointer;
          transition: all 0.12s;
        }
        .btn-back-tables:hover {
          background: var(--btn-secondary-hover, #475569);
          color: #ffffff;
        }

        .pos-main-grid {
          display: grid;
          grid-template-columns: 180px 1fr 390px;
          flex: 1;
          min-height: 0;
          overflow: hidden;
        }

        /* Column 1: Categories */
        .pos-categories-sidebar {
          background: var(--bg-card, #111c38);
          border-right: 1px solid var(--border, #1e293b);
          display: flex;
          flex-direction: column;
          height: 100%;
          min-height: 0;
          overflow: hidden;
        }

        /* Column 2: Item Grid */
        .pos-item-grid-panel {
          display: flex;
          flex-direction: column;
          background: var(--bg-base, #0b132b);
          border-right: 1px solid var(--border, #1e293b);
          height: 100%;
          min-height: 0;
          overflow: hidden;
        }
        .items-matrix-scroll {
          flex: 1;
          min-height: 0;
          overflow-y: auto;
          padding: 12px;
        }
        .items-card-grid {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(155px, 1fr));
          gap: 12px;
        }

        /* Column 3: Cart & Settlement (Strict Vertical Flex Layout) */
        .pos-cart-panel {
          position: relative;
          display: flex;
          flex-direction: column;
          background: var(--bg-card, #ffffff);
          height: 100%;
          min-height: 0;
          overflow-y: auto;
        }

        /* PetPooja Cart Mode Tabs */
        .petpooja-cart-mode-tabs {
          display: flex;
          background: var(--bg-subtle, #f8fafc);
          border-bottom: 1px solid var(--border, #e2e8f0);
          flex-shrink: 0;
        }
        .petpooja-cart-tab {
          flex: 1;
          padding: 8px 4px;
          background: var(--bg-elevated, #f1f5f9);
          border: none;
          border-right: 1px solid var(--border, #e2e8f0);
          font-size: 0.75rem;
          font-weight: 700;
          color: var(--text-secondary, #475569);
          cursor: pointer;
          text-align: center;
          transition: all 0.15s ease;
        }
        .petpooja-cart-tab:last-child {
          border-right: none;
        }
        .petpooja-cart-tab:hover:not(:disabled) {
          background: var(--bg-card, #ffffff);
          color: var(--text-primary, #0f172a);
        }
        .petpooja-cart-tab.active {
          background: var(--bg-card, #ffffff);
          color: var(--text-primary, #0f172a);
          box-shadow: inset 0 -2px 0 #dc2626;
        }
        .petpooja-cart-tab.channel-paused {
          opacity: 0.5;
          cursor: not-allowed !important;
          background: var(--bg-subtle, #f8fafc) !important;
          color: var(--text-muted, #94a3b8) !important;
        }
        .tab-paused-tag {
          font-size: 0.65rem;
          color: #dc2626;
          font-weight: 700;
          margin-left: 2px;
        }

        /* PetPooja Cart Sub-Bar */
        .petpooja-cart-sub-bar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 6px 10px;
          background: var(--bg-card, #111c38);
          border-bottom: 1px solid var(--border, #1e293b);
          flex-shrink: 0;
        }
        .cart-sub-bar-left {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .cart-icon-btn {
          position: relative;
          width: 32px;
          height: 32px;
          border-radius: 6px;
          border: 1px solid var(--border, #1e293b);
          background: var(--bg-elevated, #1e293b);
          color: var(--text-secondary, #94a3b8);
          display: flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          transition: all 0.15s ease;
        }
        .cart-icon-btn:hover {
          background: var(--bg-card, #111c38);
          color: var(--text-primary, #f8fafc);
          border-color: var(--border-strong, #334155);
        }
        .cart-icon-btn.active {
          background: rgba(37, 99, 235, 0.2);
          color: #60a5fa;
          border-color: #3b82f6;
        }
        .cart-icon-btn.has-comment {
          background: rgba(220, 38, 38, 0.2);
          color: #f87171;
          border-color: #dc2626;
        }
        .icon-badge-dot {
          position: absolute;
          top: 3px;
          right: 3px;
          width: 7px;
          height: 7px;
          border-radius: 50%;
          background: #10b981;
          border: 1px solid var(--bg-card, #111c38);
        }
        .icon-badge-dot.comment-dot {
          background: #dc2626;
        }

        .cart-sub-bar-right {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .waiter-tag-btn {
          background: var(--bg-elevated, #1e293b);
          border: 1px solid var(--border, #1e293b);
          color: var(--text-secondary, #94a3b8);
          padding: 2px 8px;
          border-radius: 4px;
          font-size: 0.72rem;
          font-weight: 700;
          cursor: pointer;
          transition: all 0.12s;
        }
        .waiter-tag-btn:hover {
          background: var(--bg-card, #111c38);
          color: var(--text-primary, #f8fafc);
        }
        .petpooja-mode-badge-wrap {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .petpooja-mode-badge {
          background: rgba(245, 158, 11, 0.2);
          color: #fbbf24;
          font-size: 0.75rem;
          font-weight: 800;
          padding: 3px 8px;
          border-radius: 4px;
          border: 1px solid rgba(245, 158, 11, 0.4);
        }
        .captain-sub-chip {
          background: var(--bg-elevated, #1e293b);
          border: 1px solid var(--border, #1e293b);
          color: var(--text-secondary, #94a3b8);
          padding: 2px 6px;
          border-radius: 4px;
          font-size: 0.7rem;
          font-weight: 700;
          cursor: pointer;
          transition: all 0.12s;
        }
        .captain-sub-chip:hover {
          background: var(--bg-card, #111c38);
          color: var(--text-primary, #f8fafc);
        }

        /* Inline Customer Details Section (Screenshot 2) */
        .petpooja-customer-panel {
          display: flex;
          padding: 8px 10px;
          background: var(--bg-subtle, #070d1e);
          border-bottom: 1px solid var(--border, #1e293b);
          gap: 8px;
          flex-shrink: 0;
        }
        .customer-fields-col {
          flex: 1;
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .cust-field-row {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .cust-field-row label {
          width: 52px;
          font-size: 0.7rem;
          font-weight: 700;
          color: var(--text-secondary, #94a3b8);
          text-align: right;
          flex-shrink: 0;
        }
        .cust-input {
          flex: 1;
          background: var(--bg-elevated, #1e293b);
          border: 1px solid var(--border-strong, #334155);
          border-radius: 4px;
          padding: 3px 7px;
          font-size: 0.75rem;
          color: var(--text-primary, #f8fafc);
          outline: none;
          transition: border-color 0.12s;
        }
        .cust-input:focus {
          border-color: #3b82f6;
          box-shadow: 0 0 0 1px #3b82f6;
        }

        .customer-action-icons-col {
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          align-items: center;
          gap: 4px;
          padding-left: 4px;
          border-left: 1px solid var(--border, #1e293b);
        }
        .cust-util-btn {
          width: 26px;
          height: 24px;
          display: flex;
          align-items: center;
          justify-content: center;
          background: var(--bg-elevated, #1e293b);
          border: 1px solid var(--border-strong, #334155);
          border-radius: 4px;
          color: var(--text-secondary, #94a3b8);
          cursor: pointer;
          transition: all 0.12s;
          padding: 0;
        }
        .cust-util-btn:hover {
          background: var(--bg-card, #111c38);
          color: var(--text-primary, #f8fafc);
          border-color: #64748b;
        }
        .cust-util-btn.active {
          background: rgba(37, 99, 235, 0.2);
          color: #60a5fa;
          border-color: #3b82f6;
        }
        .cust-util-btn.has-discount {
          background: rgba(16, 185, 129, 0.2);
          color: #34d399;
          border-color: #10b981;
        }
        .btn-trash-cart {
          color: #f87171;
        }
        .btn-trash-cart:hover {
          background: rgba(220, 38, 38, 0.2);
          border-color: #dc2626;
        }

        /* Order Comments & Advance Banners */
        .order-comment-banner {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 5px 10px;
          background: #fef3c7;
          border-bottom: 1px solid #fde68a;
          font-size: 0.72rem;
          color: #92400e;
          flex-shrink: 0;
        }
        .comment-banner-left {
          display: flex;
          align-items: center;
          gap: 6px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .comment-icon {
          font-size: 0.85rem;
        }
        .comment-text {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .btn-edit-comment {
          background: transparent;
          border: 1px solid #b45309;
          color: #92400e;
          padding: 1px 6px;
          border-radius: 3px;
          font-size: 0.65rem;
          font-weight: 700;
          cursor: pointer;
          margin-left: 6px;
          flex-shrink: 0;
        }
        .btn-edit-comment:hover {
          background: #fde68a;
        }

        .advance-order-banner {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 5px 10px;
          background: #eff6ff;
          border-bottom: 1px solid #bfdbfe;
          font-size: 0.72rem;
          color: #1e40af;
          flex-shrink: 0;
        }
        .advance-banner-left {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .advance-paid-tag {
          background: #dbeafe;
          color: #1d4ed8;
          font-weight: 800;
          padding: 1px 6px;
          border-radius: 3px;
          font-size: 0.65rem;
        }

        /* Parked Draft on Table Alert Banner */
        .table-held-draft-banner {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 7px 10px;
          background: linear-gradient(135deg, #fffbeb 0%, #fef3c7 100%);
          border-top: 1px solid #fde68a;
          border-bottom: 2px solid #f59e0b;
          font-size: 0.75rem;
          color: #92400e;
          flex-shrink: 0;
          box-shadow: 0 1px 3px rgba(245, 158, 11, 0.1);
        }
        .held-banner-left {
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .held-banner-icon {
          font-size: 1.1rem;
          line-height: 1;
        }
        .held-banner-info {
          display: flex;
          flex-direction: column;
          gap: 1px;
        }
        .held-banner-title {
          display: flex;
          align-items: center;
          gap: 6px;
          font-size: 0.76rem;
          color: #78350f;
        }
        .held-banner-badge {
          background: #f59e0b;
          color: #ffffff;
          font-size: 0.65rem;
          font-weight: 800;
          padding: 1px 5px;
          border-radius: 4px;
        }
        .held-banner-meta {
          font-size: 0.68rem;
          color: #b45309;
          font-weight: 600;
        }
        .held-banner-actions {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .btn-held-merge {
          background: #f59e0b;
          color: #ffffff;
          border: none;
          border-radius: 4px;
          padding: 4px 9px;
          font-size: 0.72rem;
          font-weight: 700;
          cursor: pointer;
          display: flex;
          align-items: center;
          gap: 4px;
          transition: background 0.15s;
          box-shadow: 0 1px 2px rgba(0,0,0,0.1);
        }
        .btn-held-merge:hover {
          background: #d97706;
        }
        .btn-held-discard {
          background: #ffffff;
          color: #b91c1c;
          border: 1px solid #fca5a5;
          border-radius: 4px;
          padding: 3px 7px;
          font-size: 0.7rem;
          font-weight: 600;
          cursor: pointer;
          display: flex;
          align-items: center;
          gap: 3px;
          transition: all 0.15s;
        }
        .btn-held-discard:hover {
          background: #fee2e2;
          border-color: #ef4444;
        }

        /* Calculator Popup */
        .petpooja-calc-popup {
          position: absolute;
          top: 100px;
          right: 20px;
          width: 220px;
          background: #1e293b;
          border-radius: 8px;
          box-shadow: 0 10px 25px rgba(0,0,0,0.3);
          border: 1px solid #334155;
          padding: 10px;
          z-index: 1000;
        }
        .calc-header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          color: #94a3b8;
          font-size: 0.72rem;
          font-weight: 700;
          margin-bottom: 6px;
        }
        .calc-close-btn {
          background: transparent;
          border: none;
          color: #cbd5e1;
          cursor: pointer;
          font-size: 0.8rem;
        }
        .calc-close-btn:hover {
          color: #ffffff;
        }
        .calc-display {
          background: #0f172a;
          color: #22c55e;
          font-family: monospace;
          font-size: 1.1rem;
          font-weight: 700;
          text-align: right;
          padding: 8px 10px;
          border-radius: 4px;
          margin-bottom: 8px;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .calc-grid {
          display: grid;
          grid-template-columns: repeat(4, 1fr);
          gap: 4px;
        }
        .calc-btn {
          background: #334155;
          border: 1px solid #475569;
          color: #f8fafc;
          border-radius: 4px;
          padding: 8px 4px;
          font-size: 0.8rem;
          font-weight: 700;
          cursor: pointer;
          transition: background 0.1s;
        }
        .calc-btn:hover {
          background: #475569;
        }
        .calc-btn-eq {
          background: #2563eb;
          border-color: #3b82f6;
          color: #ffffff;
        }
        .calc-btn-eq:hover {
          background: #1d4ed8;
        }
        .calc-btn-clear {
          background: #dc2626;
          border-color: #ef4444;
          color: #ffffff;
        }
        .calc-btn-clear:hover {
          background: #b91c1c;
        }

        .btn-item-action {
          padding: 2px 7px;
          font-size: 10px;
          border-radius: 4px;
          cursor: pointer;
          font-weight: 700;
          transition: all 0.15s ease;
          border: 1px solid transparent;
        }
        .btn-item-action.move {
          background: rgba(59, 130, 246, 0.15);
          color: #60a5fa;
          border-color: rgba(59, 130, 246, 0.35);
        }
        .btn-item-action.move:hover {
          background: rgba(59, 130, 246, 0.25);
          color: #93c5fd;
        }
        .btn-item-action.void {
          background: rgba(239, 68, 68, 0.15);
          color: #f87171;
          border-color: rgba(239, 68, 68, 0.35);
        }
        .btn-item-action.void:hover {
          background: rgba(239, 68, 68, 0.25);
          color: #fca5a5;
        }
        .btn-item-action.replace {
          background: rgba(245, 158, 11, 0.16);
          color: #d97706;
          border-color: rgba(245, 158, 11, 0.45);
        }
        .btn-item-action.replace:hover {
          background: rgba(245, 158, 11, 0.28);
          color: #b45309;
        }

        /* Split and Advance Order Group */
        .split-advance-group {
          display: flex;
          align-items: center;
          gap: 4px;
        }
        .btn-advance-order {
          background: #f1f5f9;
          border: 1px solid #cbd5e1;
          padding: 4px 8px;
          border-radius: 4px;
          font-size: 0.6875rem;
          font-weight: 700;
          color: #475569;
          cursor: pointer;
          transition: all 0.12s ease;
        }
        .btn-advance-order:hover {
          background: #e2e8f0;
          color: #0f172a;
        }
        .btn-advance-order.active {
          background: #eff6ff;
          border-color: #3b82f6;
          color: #1d4ed8;
          font-weight: 800;
        }

        .cart-table-meta-bar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 8px 12px;
          border-bottom: 1px solid var(--border, #1e293b);
          background: var(--bg-card, #111c38);
          flex-shrink: 0;
        }
        .table-badge-group {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .table-tag-icon {
          background: #dc2626;
          color: #ffffff;
          font-weight: 900;
          padding: 1px 6px;
          border-radius: 3px;
          font-size: 0.75rem;
        }
        .table-name-label {
          font-weight: 800;
          font-size: 0.9rem;
          color: var(--text-primary, #f8fafc);
        }
        .section-badge {
          font-size: 0.6875rem;
          background: var(--bg-elevated, #1e293b);
          color: var(--text-secondary, #94a3b8);
          padding: 1px 6px;
          border-radius: 3px;
        }
        .live-running-badge {
          font-size: 0.6875rem;
          background: rgba(245, 158, 11, 0.2);
          color: #fbbf24;
          font-weight: 800;
          padding: 1px 6px;
          border-radius: 3px;
          border: 1px solid rgba(245, 158, 11, 0.4);
        }
        .covers-waiter-group {
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .covers-counter {
          display: flex;
          align-items: center;
          gap: 4px;
          font-size: 0.75rem;
          color: var(--text-secondary, #94a3b8);
        }
        .covers-input {
          width: 32px;
          padding: 2px;
          text-align: center;
          border: 1px solid var(--border-strong, #334155);
          border-radius: 3px;
          font-size: 0.75rem;
          background: var(--bg-subtle, #070d1e);
          color: var(--text-primary, #f8fafc);
        }
        .waiter-tag {
          font-size: 0.75rem;
          color: var(--text-muted, #64748b);
          display: flex;
          align-items: center;
          gap: 3px;
        }

        .cart-table-headers {
          display: grid;
          grid-template-columns: 1.5fr 60px 65px 70px;
          padding: 6px 12px;
          background: var(--bg-subtle, #070d1e);
          font-size: 0.6875rem;
          font-weight: 800;
          color: var(--text-secondary, #94a3b8);
          border-bottom: 1px solid var(--border, #1e293b);
          flex-shrink: 0;
        }
        .col-price { text-align: right; }
        .col-qty, .col-check { text-align: center; }

        .cart-items-scroll {
          flex: 1 1 180px;
          min-height: 150px;
          overflow-y: auto;
          display: flex;
          flex-direction: column;
        }
        .empty-cart-state {
          flex: 1;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          padding: 32px;
          text-align: center;
        }

        .running-section-group {
          background: rgba(245, 158, 11, 0.08);
          border-bottom: 2px solid rgba(245, 158, 11, 0.25);
        }
        .running-section-header {
          display: flex;
          justify-content: space-between;
          padding: 4px 12px;
          font-size: 0.6875rem;
          font-weight: 800;
          color: #b45309;
          background: rgba(245, 158, 11, 0.16);
        }
        .new-section-group {
          background: var(--bg-card, #111c38);
        }
        .new-section-header {
          display: flex;
          justify-content: space-between;
          padding: 4px 12px;
          font-size: 0.6875rem;
          font-weight: 800;
          color: #60a5fa;
          background: rgba(37, 99, 235, 0.18);
        }

        .cart-row {
          display: grid;
          grid-template-columns: 1.5fr 60px 65px 70px;
          align-items: center;
          padding: 8px 12px;
          border-bottom: 1px solid var(--border, #1e293b);
          font-size: 0.8125rem;
          color: var(--text-primary, #f8fafc);
        }
        .running-row {
          background: rgba(245, 158, 11, 0.04);
        }
        .kot-tag {
          font-size: 0.625rem;
          font-weight: 900;
          background: #f59e0b;
          color: #ffffff;
          padding: 1px 4px;
          border-radius: 2px;
        }
        .cart-col-item {
          display: flex;
          align-items: center;
          gap: 6px;
          overflow: hidden;
        }
        .veg-dot {
          font-size: 0.75rem;
        }
        .veg-dot.veg { color: #16a34a; }
        .veg-dot.non-veg { color: #dc2626; }
        .cart-item-name {
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          font-weight: 600;
          color: var(--text-primary, #f8fafc);
        }
        .cart-col-check {
          text-align: center;
        }
        .cart-col-qty {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 4px;
        }
        .qty-btn {
          width: 20px;
          height: 20px;
          border: 1px solid var(--border-strong, #334155);
          background: var(--bg-elevated, #1e293b);
          color: var(--text-primary, #f8fafc);
          border-radius: 3px;
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: center;
          font-weight: 700;
        }
        .qty-val {
          font-weight: 700;
          min-width: 14px;
          text-align: center;
          color: var(--text-primary, #f8fafc);
        }
        .cart-col-price {
          text-align: right;
          font-weight: 700;
          color: #16a34a;
        }
        .cart-col-actions {
          grid-column: 1 / -1;
          display: flex;
          gap: 6px;
          align-items: center;
          justify-content: flex-end;
          margin-top: 4px;
        }

        /* Settlement Footer (Strictly Pinned at Bottom) */
        .cart-settlement-footer {
          flex-shrink: 0;
          border-top: 1px solid var(--border, #e2e8f0);
          background: var(--bg-card, #ffffff);
          padding: 8px 12px;
          display: flex;
          flex-direction: column;
          gap: 6px;
          box-shadow: 0 -2px 6px rgba(0, 0, 0, 0.06);
        }

        .cart-financial-breakdown {
          display: flex;
          flex-direction: column;
          gap: 3px;
          padding: 6px 8px;
          background: var(--bg-subtle, #f8fafc);
          border-radius: 6px;
          border: 1px solid var(--border, #e2e8f0);
          font-size: 0.75rem;
        }
        .fin-row {
          display: flex;
          justify-content: space-between;
          align-items: center;
          color: var(--text-secondary, #475569);
        }
        .fin-row.discount-row {
          color: var(--text-primary, #0f172a);
          font-weight: 600;
        }
        .btn-discount-trigger {
          background: rgba(37, 99, 235, 0.1);
          color: #2563eb;
          border: 1px dashed #3b82f6;
          padding: 1px 6px;
          border-radius: 4px;
          font-size: 0.68rem;
          font-weight: 700;
          cursor: pointer;
          transition: background 0.15s;
        }
        .btn-discount-trigger:hover {
          background: rgba(37, 99, 235, 0.2);
        }
        .text-discount-applied {
          color: #16a34a;
          font-weight: 700;
        }

        .tender-action-bar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 6px;
        }
        .btn-split {
          background: var(--btn-normal-bg, #f8fafc);
          border: 1px solid var(--btn-normal-border, #cbd5e1);
          color: var(--btn-normal-text, #334155);
          padding: 4px 8px;
          border-radius: 4px;
          font-size: 0.6875rem;
          font-weight: 700;
          cursor: pointer;
          transition: all 0.15s;
        }
        .btn-split:hover {
          background: var(--btn-normal-hover, #e2e8f0);
          color: var(--text-primary, #0f172a);
        }
        .btn-advance-order.active {
          background: rgba(37, 99, 235, 0.12);
          border-color: #3b82f6;
          color: #2563eb;
        }
        .payment-pills-row {
          display: flex;
          align-items: center;
          gap: 6px;
          flex-wrap: wrap;
        }
        .payment-pill {
          display: flex;
          align-items: center;
          gap: 4px;
          font-size: 0.6875rem;
          font-weight: 600;
          cursor: pointer;
          padding: 2px 6px;
          border-radius: 4px;
          border: 1px solid transparent;
          color: var(--text-secondary, #475569);
          transition: background-color 0.15s, border-color 0.15s, color 0.15s;
        }
        .payment-pill.selected {
          background: rgba(37, 99, 235, 0.12);
          border-color: #3b82f6;
          color: #2563eb;
          font-weight: 700;
        }
        .payment-pill input {
          margin: 0;
        }
        .paid-checkbox-label {
          display: flex;
          align-items: center;
          gap: 4px;
          font-size: 0.6875rem;
          font-weight: 700;
          color: #2563eb;
          cursor: pointer;
        }
        .total-display-badge {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .total-label {
          font-size: 0.75rem;
          color: var(--text-muted, #64748b);
        }
        .total-value {
          font-size: 1.125rem;
          font-weight: 900;
          color: var(--text-primary, #0f172a);
        }

        .cash-tender-strip {
          display: flex;
          flex-direction: column;
          gap: 6px;
          padding: 8px 10px;
          background: rgba(16, 185, 129, 0.12);
          border: 1px solid rgba(16, 185, 129, 0.3);
          border-radius: 6px;
        }
        .cash-tender-inputs {
          display: flex;
          align-items: center;
          gap: 6px;
          flex-wrap: wrap;
        }
        .cash-tender-label {
          font-size: 0.72rem;
          font-weight: 700;
          color: #15803d;
        }
        .cash-input-wrap {
          display: flex;
          align-items: center;
          background: var(--bg-subtle, #ffffff);
          border: 1.5px solid #16a34a;
          border-radius: 4px;
          padding: 2px 6px;
          font-size: 0.75rem;
          font-weight: 700;
        }
        .cash-input-wrap input {
          width: 60px;
          border: none;
          outline: none;
          font-size: 0.8rem;
          font-weight: 700;
          background: transparent;
          color: var(--text-primary, #0f172a);
        }
        .cash-chips {
          display: flex;
          gap: 4px;
          flex-wrap: wrap;
        }
        .cash-chip {
          background: var(--bg-elevated, #ffffff);
          border: 1px solid #16a34a;
          color: #15803d;
          border-radius: 4px;
          padding: 2px 6px;
          font-size: 0.68rem;
          font-weight: 700;
          cursor: pointer;
          transition: background 0.12s;
        }
        .cash-chip:hover {
          background: rgba(22, 163, 74, 0.25);
        }
        .cash-chip.exact {
          background: #16a34a;
          color: #ffffff;
          border-color: #16a34a;
        }
        .change-due-box {
          display: flex;
          justify-content: space-between;
          align-items: center;
          font-size: 0.78rem;
          color: #34d399;
          padding-top: 4px;
          border-top: 1px dashed rgba(16, 185, 129, 0.3);
        }
        .due-positive {
          color: #34d399;
          font-size: 0.95rem;
          font-weight: 900;
        }
        .due-exact {
          color: var(--text-muted, #64748b);
          font-weight: 700;
        }

        /* Other Modes Quick Strip */
        .other-options-strip {
          display: flex;
          align-items: center;
          gap: 6px;
          padding: 4px 8px;
          background: var(--bg-subtle, #070d1e);
          border: 1px dashed var(--border-strong, #334155);
          border-radius: 6px;
          margin-top: 4px;
        }
        .other-strip-label {
          font-size: 0.6875rem;
          font-weight: 700;
          color: var(--text-muted, #64748b);
        }
        .other-sub-pill {
          background: var(--bg-card, #111c38);
          border: 1px solid var(--border, #1e293b);
          color: var(--text-secondary, #94a3b8);
          border-radius: 4px;
          padding: 2px 8px;
          font-size: 0.6875rem;
          font-weight: 600;
          cursor: pointer;
          transition: all 0.12s ease;
        }
        .other-sub-pill:hover {
          border-color: #3b82f6;
          background: rgba(37, 99, 235, 0.15);
          color: #60a5fa;
        }
        .other-sub-pill.active {
          background: rgba(16, 185, 129, 0.2);
          border-color: #10b981;
          color: #34d399;
          font-weight: 700;
        }
        .other-sub-pill.more-options-btn {
          margin-left: auto;
          background: rgba(139, 92, 246, 0.15);
          border-color: rgba(139, 92, 246, 0.4);
          color: #a78bfa;
          font-weight: 700;
        }
        .other-sub-pill.more-options-btn:hover {
          background: rgba(139, 92, 246, 0.25);
        }

        /* UPI Tender Strip */
        .upi-tender-strip {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 6px 10px;
          background: rgba(16, 185, 129, 0.12);
          border: 1px solid rgba(16, 185, 129, 0.3);
          border-radius: 6px;
          margin-top: 4px;
          gap: 8px;
        }
        .upi-tender-left {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .upi-badge-icon {
          font-size: 1rem;
        }
        .upi-vpa-details {
          display: flex;
          flex-direction: column;
        }
        .upi-title {
          font-size: 0.6875rem;
          font-weight: 700;
          color: #34d399;
        }
        .upi-vpa-addr {
          font-size: 0.625rem;
          font-weight: 600;
          color: #10b981;
        }
        .upi-utr-input-group {
          display: flex;
          align-items: center;
          gap: 4px;
          font-size: 0.6875rem;
          color: var(--text-secondary, #94a3b8);
        }
        .upi-utr-input-group label {
          font-size: 0.625rem;
          font-weight: 600;
          color: var(--text-muted, #64748b);
        }
        .upi-utr-input-group input {
          border: 1px solid rgba(16, 185, 129, 0.4);
          border-radius: 4px;
          padding: 2px 6px;
          font-size: 0.6875rem;
          width: 130px;
          outline: none;
          background: var(--bg-subtle, #070d1e);
          color: var(--text-primary, #f8fafc);
        }
        .upi-utr-input-group input:focus {
          border-color: #16a34a;
        }
        .upi-actions {
          display: flex;
          gap: 4px;
        }
        .btn-upi-qr-view {
          background: var(--btn-success-bg, #10b981);
          color: #ffffff;
          border: none;
          border-radius: 4px;
          padding: 3px 8px;
          font-size: 0.6875rem;
          font-weight: 700;
          cursor: pointer;
          transition: background 0.15s;
        }
        .btn-upi-qr-view:hover {
          background: var(--btn-success-hover, #059669);
        }

        /* Room Service Strip */
        .room-tender-strip {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 6px 10px;
          background: rgba(245, 158, 11, 0.12);
          border: 1px solid rgba(245, 158, 11, 0.3);
          border-radius: 6px;
          margin-top: 4px;
          gap: 8px;
        }
        .room-tender-left {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .room-badge-icon {
          font-size: 1rem;
        }
        .room-details {
          display: flex;
          flex-direction: column;
        }
        .room-title {
          font-size: 0.6875rem;
          font-weight: 700;
          color: #fbbf24;
        }
        .room-meta {
          font-size: 0.625rem;
          font-weight: 600;
          color: #f59e0b;
        }
        .btn-room-edit {
          background: #d97706;
          color: #ffffff;
          border: none;
          border-radius: 4px;
          padding: 3px 8px;
          font-size: 0.6875rem;
          font-weight: 700;
          cursor: pointer;
          transition: background 0.15s;
        }
        .btn-room-edit:hover {
          background: #b45309;
        }

        .cart-cta-buttons {
          display: grid;
          grid-template-columns: 68px 1fr 1fr 1fr;
          gap: 6px;
        }
        .btn-hold-cart {
          background: rgba(245, 158, 11, 0.15);
          color: #b45309;
          border: 1px solid rgba(245, 158, 11, 0.35);
          padding: 10px 6px;
          border-radius: 6px;
          font-size: 0.8125rem;
          font-weight: 700;
          cursor: pointer;
          transition: background 0.15s;
        }
        .btn-hold-cart:hover {
          background: rgba(245, 158, 11, 0.25);
        }
        .btn-print-ebill {
          background: var(--btn-alert-bg, #dc2626);
          color: var(--btn-alert-text, #ffffff);
          border: 1px solid var(--btn-alert-border, #ef4444);
          padding: 10px 12px;
          border-radius: 6px;
          font-size: 0.875rem;
          font-weight: 800;
          cursor: pointer;
          transition: background 0.15s;
        }
        .btn-print-ebill:hover:not(:disabled) {
          background: var(--btn-alert-hover, #b91c1c);
        }
        .btn-print-ebill:disabled {
          opacity: 0.5;
          cursor: not-allowed;
        }
        .btn-print-ebill.btn-payment-blocked {
          background: #475569 !important;
          color: #94a3b8 !important;
          border: 1px solid #64748b !important;
          cursor: not-allowed !important;
          opacity: 0.65 !important;
        }
        .payment-pill.disabled-pill {
          opacity: 0.45 !important;
          cursor: not-allowed !important;
          pointer-events: none !important;
        }
        .paid-checkbox-label.disabled-pill {
          opacity: 0.45 !important;
          cursor: not-allowed !important;
          pointer-events: none !important;
        }
        .payment-row-locked {
          opacity: 0.6;
        }
        .btn-kot-print {
          background: var(--btn-primary-bg, #2563eb);
          color: var(--btn-primary-text, #ffffff);
          border: 1px solid var(--btn-primary-border, #3b82f6);
          padding: 10px 12px;
          border-radius: 6px;
          font-size: 0.875rem;
          font-weight: 800;
          cursor: pointer;
          transition: background 0.15s;
        }
        .btn-kot-print:hover:not(:disabled) {
          background: var(--btn-primary-hover, #1d4ed8);
        }
        .btn-kot-print:disabled {
          opacity: 0.5;
          cursor: not-allowed;
        }

        /* Modal Dialogs */
        .modal-backdrop {
          position: fixed;
          top: 0;
          left: 0;
          width: 100vw;
          height: 100vh;
          background: rgba(11, 19, 43, 0.8);
          backdrop-filter: blur(4px);
          z-index: 200;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .modal-dialog-card {
          background: var(--bg-card, #111c38);
          border: 1px solid var(--border-strong, #334155);
          color: var(--text-primary, #f8fafc);
          border-radius: 10px;
          width: 90%;
          max-width: 440px;
          box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.5);
          overflow: hidden;
          display: flex;
          flex-direction: column;
        }
        .dialog-header {
          padding: 16px 20px;
          display: flex;
          align-items: center;
          gap: 10px;
          color: #ffffff;
        }
        .success-header {
          background: #16a34a;
        }
        .dialog-body {
          padding: 20px;
          max-height: 350px;
          overflow-y: auto;
          color: var(--text-primary, #f8fafc);
        }
        .dispatched-items-list {
          list-style: none;
          padding: 0;
          margin: 0;
          font-size: 0.875rem;
          color: var(--text-primary, #f8fafc);
        }
        .dialog-footer {
          padding: 12px 20px;
          background: var(--bg-subtle, #070d1e);
          border-top: 1px solid var(--border, #1e293b);
          display: flex;
          justify-content: flex-end;
          gap: 8px;
        }
        .btn-dialog-primary {
          background: var(--btn-success-bg, #10b981);
          color: #ffffff;
          border: 1px solid #059669;
          padding: 8px 16px;
          border-radius: 6px;
          font-weight: 700;
          font-size: 0.875rem;
          cursor: pointer;
          transition: background 0.15s;
        }
        .btn-dialog-primary:hover {
          background: var(--btn-success-hover, #059669);
        }
        .btn-dialog-secondary {
          background: var(--btn-cancel-bg, #334155);
          color: var(--btn-cancel-text, #cbd5e1);
          border: 1px solid var(--btn-cancel-border, #475569);
          padding: 8px 16px;
          border-radius: 6px;
          font-weight: 700;
          font-size: 0.875rem;
          cursor: pointer;
          transition: background 0.15s;
        }
        .btn-dialog-secondary:hover {
          background: var(--btn-cancel-hover, #475569);
        }

        /* Thermal Receipt Dialog */
        .receipt-card {
          max-width: 440px;
          background: var(--bg-card, #111c38);
          border: 1px solid var(--border-strong, #334155);
        }
        .receipt-paper {
          background: #ffffff;
          color: #0f172a;
          padding: 18px;
          margin: 14px;
          border: 1px dashed #64748b;
          box-shadow: 0 4px 12px rgba(0,0,0,0.3);
          font-family: Verdana, Geneva, 'Segoe UI', Arial, sans-serif;
          font-variant-numeric: tabular-nums;
        }
        .receipt-header {
          text-align: center;
        }
        .receipt-divider {
          color: #64748b;
          font-size: 0.75rem;
          margin: 4px 0;
          text-align: center;
        }
        .receipt-actions {
          padding: 12px 16px;
          background: var(--bg-subtle, #070d1e);
          border-top: 1px solid var(--border, #1e293b);
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 8px;
        }
        .btn-print-duplicate {
          background: var(--btn-primary-bg, #2563eb);
          color: #ffffff;
          border: 1px solid var(--btn-primary-border, #3b82f6);
          padding: 8px;
          border-radius: 6px;
          font-weight: 700;
          font-size: 0.8125rem;
          cursor: pointer;
          transition: background 0.15s;
        }
        .btn-print-duplicate:hover {
          background: var(--btn-primary-hover, #1d4ed8);
        }
        .btn-close-receipt {
          background: var(--btn-alert-bg, #dc2626);
          color: var(--btn-alert-text, #ffffff);
          border: 1px solid var(--btn-alert-border, #ef4444);
          padding: 8px;
          border-radius: 6px;
          font-weight: 700;
          font-size: 0.8125rem;
          cursor: pointer;
          transition: background 0.15s;
        }
        .btn-close-receipt:hover {
          background: var(--btn-alert-hover, #b91c1c);
        }
        @media print {
          body {
            background: #ffffff !important;
            color: #000000 !important;
          }
          .modal-backdrop {
            position: static !important;
            background: #ffffff !important;
          }
          .receipt-card {
            max-width: 100% !important;
            background: #ffffff !important;
            border: none !important;
            box-shadow: none !important;
          }
          .receipt-paper {
            background: #ffffff !important;
            color: #000000 !important;
            border: none !important;
            box-shadow: none !important;
            margin: 0 !important;
            padding: 4mm !important;
          }
          .receipt-paper * {
            color: #000000 !important;
          }
          .receipt-actions {
            display: none !important;
          }
        }
      `}</style>
    </div>
  );
}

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
  initialMode?: "DINE_IN" | "DELIVERY" | "PICKUP";
  onTableChanged?: (newTableId: string, newTableNumber: string) => void;
  onBackToTables?: () => void;
}

export default function PosBillingView({
  initialTable = "",
  initialTableId = "",
  initialMode = "DINE_IN",
  onTableChanged,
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
    initialMode === "DINE_IN" ? "DINE_IN" : initialMode === "DELIVERY" ? "PARCEL" : "ZOMATO"
  );

  // Sync price tier with order mode:
  // Dine In  -> Dine-In rates
  // Delivery -> Parcel rates
  // Pick Up  -> Zomato / Swiggy rates
  useEffect(() => {
    if (orderMode === "DINE_IN") {
      setPriceChannel("DINE_IN");
    } else if (orderMode === "DELIVERY") {
      setPriceChannel("PARCEL");
    } else if (orderMode === "PICKUP") {
      setPriceChannel("ZOMATO");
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
        setShowCustomerPanel(true);
      }
    } else if (!deliveryActive && orderMode === "DELIVERY") {
      if (dineInActive) {
        setOrderMode("DINE_IN");
        setShowCustomerPanel(false);
      } else if (takeawayActive) {
        setOrderMode("PICKUP");
        setShowCustomerPanel(true);
      }
    } else if (!dineInActive && orderMode === "DINE_IN") {
      if (takeawayActive) {
        setOrderMode("PICKUP");
        setShowCustomerPanel(true);
      } else if (deliveryActive) {
        setOrderMode("DELIVERY");
        setShowCustomerPanel(true);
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

  // Cart & Table Metadata
  const [currentTableId, setCurrentTableId] = useState(initialTableId);
  const [tableNumber, setTableNumber] = useState(initialTable || "Select Table");
  const [tableSection, setTableSection] = useState("Main Dining");

  useEffect(() => {
    setCurrentTableId(initialTableId);
  }, [initialTableId]);

  useEffect(() => {
    if (initialTable) setTableNumber(initialTable);
  }, [initialTable]);
  const [coversCount, setCoversCount] = useState(2);
  const [waiterName, setWaiterName] = useState("Captain 1");
  const [cart, setCart] = useState<CartItem[]>([]);

  // Active Running Order from Table & Multi-KOT Waves
  const [activeOrder, setActiveOrder] = useState<any | null>(null);
  const [runningItems, setRunningItems] = useState<RunningOrderItem[]>([]);
  const [tableKots, setTableKots] = useState<Array<{
    id: string;
    ticketNumber: string;
    status: string;
    createdAt: string;
    items: Array<{ id: string; name: string; quantity: number; status: string }>;
  }>>([]);
  const [tableKitchenStage, setTableKitchenStage] = useState<string | null>(null);

  const activeRunningKots = useMemo(() => {
    return tableKots.filter((kot) => {
      if (kot.status === "SERVED" || kot.status === "CANCELLED") return false;
      const items = kot.items || [];
      if (items.length === 0) return true;
      return items.some(
        (it) => Number(it.quantity || 0) > 0 && it.status !== "SERVED" && it.status !== "CANCELLED"
      );
    });
  }, [tableKots]);

  // Strict restaurant rule: Customer cannot pay and cashier cannot collect bill amount while order is in KOT (unserved in kitchen)
  const hasUnservedKots = useMemo(() => {
    // 1. If we have KOT tickets for this table/order, check if ANY are unserved (ignoring cancelled KOTs or fully voided items)
    if (tableKots.length > 0) {
      return activeRunningKots.some((kot) =>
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
  }, [tableKots, activeRunningKots, tableKitchenStage, runningItems, activeOrder]);

  // Payment & Settlement
  const [taxPricingMode, setTaxPricingMode] = useState<"EXCLUSIVE" | "INCLUSIVE">("EXCLUSIVE");
  const [paymentMethod, setPaymentMethod] = useState<string>("CASH");
  const [isPaidChecked, setIsPaidChecked] = useState(false);
  const [isSplitModalOpen, setIsSplitModalOpen] = useState(false);
  const [isMoreModalOpen, setIsMoreModalOpen] = useState(false);
  const [upiRefId, setUpiRefId] = useState("");
  const [roomServiceData, setRoomServiceData] = useState<{ roomNumber?: string; guestName?: string } | null>(null);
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
  const [kotFeedback, setKotFeedback] = useState<{ orderNumber: string; items: string[] } | null>(null);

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
  const [showCustomerPanel, setShowCustomerPanel] = useState(initialMode !== "DINE_IN");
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

  // Item move modal state (Cashier Only + Mandatory Reason)
  const [moveTargetItem, setMoveTargetItem] = useState<RunningOrderItem | null>(null);
  const [moveTargetTableId, setMoveTargetTableId] = useState("");
  const [moveReasonPreset, setMoveReasonPreset] = useState("Customer Shifted Table");
  const [moveCustomReason, setMoveCustomReason] = useState("");
  const [allFloorTables, setAllFloorTables] = useState<any[]>([]);
  const [movingItem, setMovingItem] = useState(false);

  // Full table change / shift modal state (Cashier Only + Reason)
  const [showChangeTableModal, setShowChangeTableModal] = useState(false);
  const [changeTargetTableId, setChangeTargetTableId] = useState("");
  const [changeTableReasonPreset, setChangeTableReasonPreset] = useState("Guest Uncomfortable / Seating Preference");
  const [changeTableCustomReason, setChangeTableCustomReason] = useState("");
  const [changingTable, setChangingTable] = useState(false);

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
        setAllFloorTables(Array.isArray(data) ? data.filter((t: any) => t.id !== currentTableId) : []);
      }
    } catch (_) {}
  };

  const handleConfirmMoveItem = async () => {
    if (!moveTargetItem || !currentTableId || !moveTargetTableId) {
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
          sourceTableId: currentTableId,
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
    if (!isCashier && currentUser) {
      alert("⚠️ Cashier Authorization Required: Only Cashiers or Managers can change table numbers.");
      return;
    }
    setChangeTargetTableId("");
    setChangeTableReasonPreset("Guest Uncomfortable / Seating Preference");
    setChangeTableCustomReason("");
    setShowChangeTableModal(true);

    try {
      const res = await authedFetch("/tables");
      if (res.ok) {
        const data = await res.json();
        const others = (Array.isArray(data) ? data : []).filter(
          (t: any) => t.id !== currentTableId
        );
        // Sort VACANT tables first, then numerically/alphabetically
        others.sort((a: any, b: any) => {
          const aVac = a.status === "VACANT" ? 0 : 1;
          const bVac = b.status === "VACANT" ? 0 : 1;
          if (aVac !== bVac) return aVac - bVac;
          return String(a.tableNumber).localeCompare(String(b.tableNumber), undefined, { numeric: true });
        });
        setAllFloorTables(others);
      }
    } catch (_) {}
  };

  const handleConfirmChangeTable = async () => {
    if (!changeTargetTableId) {
      alert("Please select a new table number.");
      return;
    }
    const finalReason =
      changeTableReasonPreset === "Other"
        ? changeTableCustomReason.trim()
        : changeTableReasonPreset;
    if (!finalReason) {
      alert("Please enter a reason for changing the table (Cashier Requirement).");
      return;
    }

    const targetTbl = allFloorTables.find((t: any) => t.id === changeTargetTableId);
    if (!targetTbl) {
      alert("Selected destination table not found.");
      return;
    }

    const oldTableLabel = tableNumber;
    const hasLiveOrder = Boolean(activeOrder?.id || runningItems.length > 0 || tableKots.length > 0);

    if (hasLiveOrder && currentTableId && targetTbl.status === "OCCUPIED") {
      const confirmed = window.confirm(
        `Table ${targetTbl.tableNumber} already has an active running order.\n\nDo you want to shift & merge Table ${oldTableLabel}'s items and KOTs into Table ${targetTbl.tableNumber}?`
      );
      if (!confirmed) return;
    }

    setChangingTable(true);
    try {
      if (hasLiveOrder && currentTableId) {
        const res = await authedFetch("/tables/transfer", {
          method: "POST",
          body: JSON.stringify({
            sourceTableId: currentTableId,
            targetTableId: changeTargetTableId,
            transferMode: "FULL_TABLE",
            reason: finalReason,
          }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error || err.message || "Failed to change table");
        }
      }

      setCurrentTableId(targetTbl.id);
      setTableNumber(targetTbl.tableNumber);
      setTableSection(targetTbl.section || "Main Dining");
      setOrderMode("DINE_IN");
      onTableChanged?.(targetTbl.id, targetTbl.tableNumber);
      setShowChangeTableModal(false);

      await loadActiveTableOrder(targetTbl.id, targetTbl.tableNumber);
      alert(`✓ Table changed from Table ${oldTableLabel} to Table ${targetTbl.tableNumber}.\nReason: ${finalReason}`);
    } catch (err: any) {
      alert(err.message || "Failed to change table");
    } finally {
      setChangingTable(false);
    }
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
    });
    loadMenu();
    loadActiveTableOrder();
    syncHeldOrders();
  }, [initialTableId, initialTable, syncHeldOrders]);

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

  useKapmetaSocket(
    (payload) => {
      loadActiveTableOrder();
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

  const loadActiveTableOrder = async (overrideTableId?: string, overrideTableNumber?: string) => {
    const targetId = overrideTableId ?? currentTableId;
    const targetNum = overrideTableNumber ?? tableNumber ?? initialTable;
    if (!targetId && (!targetNum || targetNum === "Select Table" || targetNum === "Direct")) return;
    try {
      const res = await authedFetch("/tables");
      if (res.ok) {
        const allTables = await res.json();
        const matched = allTables.find((t: any) => (targetId ? t.id === targetId : t.tableNumber === targetNum));
        if (matched) {
          setCurrentTableId(matched.id);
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
      const unserved = activeRunningKots;
      for (const kot of unserved) {
        await authedFetch(`/kitchen/kot/${kot.id}/status`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ toStatus: "SERVED" }),
        });
      }
      if (currentTableId) {
        await authedFetch(`/tables/${currentTableId}/serve`, { method: "POST" }).catch(() => {});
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

    const printWindow = window.open("", "_blank", "width=380,height=550");
    if (!printWindow) {
      alert("Please allow popups to print KOT slips.");
      return;
    }

    const itemsHtml = (kot.items || [])
      .map(
        (it) => `
        <tr>
          <td style="width: 32px; font-size: 14px; font-weight: 900; vertical-align: top; padding: 4px 0;">${it.quantity}x</td>
          <td style="font-size: 13px; font-weight: 700; vertical-align: top; padding: 4px 0;">
            ${it.name}
          </td>
        </tr>`
      )
      .join("");

    const totalQty = (kot.items || []).reduce((sum, it) => sum + (it.quantity || 1), 0);
    const orderTimeStr = kot.createdAt
      ? new Date(kot.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: true })
      : new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: true });
    const orderDateStr = kot.createdAt
      ? new Date(kot.createdAt).toLocaleDateString()
      : new Date().toLocaleDateString();

    const slipHtml = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <title>KOT #${kot.ticketNumber}</title>
        <style>
          @page { size: 80mm auto; margin: 0; }
          body {
            width: 76mm;
            margin: 2mm auto;
            font-family: 'Courier New', Courier, monospace;
            font-size: 13px;
            line-height: 1.35;
            color: #000;
            background: #fff;
          }
          .center { text-align: center; }
          .divider { border-top: 1px dashed #000; margin: 6px 0; }
          .header-title { font-size: 16px; font-weight: 900; }
          .kot-title { font-size: 14px; font-weight: 900; margin: 3px 0; }
          .meta-row { display: flex; justify-content: space-between; font-size: 12px; margin: 2px 0; }
          .item-table { width: 100%; border-collapse: collapse; margin-top: 4px; }
          .item-table th { border-bottom: 1px dashed #000; padding: 4px 0; font-size: 12px; text-align: left; }
          .footer-summary { display: flex; justify-content: space-between; font-size: 12px; font-weight: bold; margin-top: 6px; }
        </style>
      </head>
      <body>
        <div class="center">
          <div class="header-title">HOTEL KAPILA</div>
          <div class="kot-title">*** KITCHEN ORDER TICKET ***</div>
        </div>
        <div class="divider"></div>
        <div class="meta-row">
          <span>KOT #: <strong>${kot.ticketNumber}</strong></span>
          <span><strong>${orderMode || "DINE IN"}</strong></span>
        </div>
        <div class="meta-row">
          <span>Table/Tag: <strong>${tableNumber ? `Table ${tableNumber}` : "Direct"}</strong></span>
          <span>Captain: <strong>${waiterName || "Staff"}</strong></span>
        </div>
        <div class="meta-row">
          <span>Time: ${orderTimeStr}</span>
          <span>Date: ${orderDateStr}</span>
        </div>
        <div class="divider"></div>
        <table class="item-table">
          <thead>
            <tr>
              <th style="width: 32px;">QTY</th>
              <th>ITEM DESCRIPTION</th>
            </tr>
          </thead>
          <tbody>
            ${itemsHtml}
          </tbody>
        </table>
        <div class="divider"></div>
        <div class="footer-summary">
          <span>TOTAL ITEMS:</span>
          <span>${totalQty}</span>
        </div>
        <div class="center" style="margin-top: 8px; font-size: 10px; color: #555;">
          Kitchen Work Order • KapMeta POS
        </div>
        <script>
          window.onload = function() {
            window.print();
            setTimeout(function() { window.close(); }, 800);
          };
        </script>
      </body>
      </html>
    `;

    printWindow.document.open();
    printWindow.document.write(slipHtml);
    printWindow.document.close();
  };

  const handleVacateTable = async () => {
    if (!currentTableId) return;
    try {
      const res = await authedFetch(`/tables/${currentTableId}/vacant`, {
        method: "POST",
      });
      if (res.ok) {
        alert(`Table ${tableNumber} is now marked VACANT and available for new guests.`);
        if (onBackToTables) onBackToTables();
        else router.push("/");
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

  // 5% GST split: 2.5% CGST + 2.5% SGST
  // 1) Tax Exclusive: Item prices do not include GST. 5% GST added on taxable base.
  // 2) Tax Inclusive: Item prices are MRP (inclusive of 5% GST). Base = Price / 1.05.
  const isTaxInclusive = taxPricingMode === "INCLUSIVE";
  const displayTaxableSubtotalMinor = isTaxInclusive
    ? Math.round(netPayablePreTaxMinor / 1.05)
    : netPayablePreTaxMinor;

  const cgstMinor = useMemo(
    () => Math.round(displayTaxableSubtotalMinor * 0.025),
    [displayTaxableSubtotalMinor]
  );
  const sgstMinor = useMemo(
    () => Math.round(displayTaxableSubtotalMinor * 0.025),
    [displayTaxableSubtotalMinor]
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
          orderMode === "DINE_IN" && (!tableNumber || tableNumber === "Direct" || tableNumber === "Select Table" || !currentTableId)
            ? "PICKUP"
            : orderMode;
        const payload = {
          action: isAdvance ? "DRAFT" : "KOT",
          orderType: resolvedOrderMode,
          tableNumber,
          diningTableId: currentTableId || undefined,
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
      }

      if (advanceOrderDetails) {
        posAudio.playPaymentSettled();
        alert(`📅 Advance Order #${orderNum} successfully booked for ${advanceOrderDetails.scheduledDate} at ${advanceOrderDetails.scheduledTime}!\nAdvance Deposit: ₹${advanceOrderDetails.advancePaidRupees || 0}`);
        setAdvanceOrderDetails(null);
      } else {
        posAudio.playKotDispatched();
        setKotFeedback({
          orderNumber: orderNum,
          items: dispatchedList,
        });
      }

      setCart([]);
      await loadActiveTableOrder();
      await loadMenu();
    } catch (err: any) {
      alert(err.message || "Failed to create KOT");
    } finally {
      setProcessingOrder(false);
    }
  };

  const handlePrintAndEBill = async () => {
    if (cart.length === 0 && runningItems.length === 0) {
      alert("Please select items or open a running table to print bill.");
      return;
    }
    if (isPaymentBlocked) {
      alert("⚠️ Cannot take bill amount: Order has active items in kitchen (KOT).\n\nCustomer cannot pay until all food items have been served to the table.");
      return;
    }
    setProcessingOrder(true);
    try {
      const allDisplayItems = [
        ...runningItems.map((r) => ({ name: r.menuItemName, qty: r.quantity, price: r.subtotalMinor })),
        ...cart.map((c) => ({ name: c.item.name, qty: c.quantity, price: c.itemTotalMinor })),
      ];

      let orderNumber = activeOrder?.orderNumber || "INV-001";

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

        // Settle active order
        const settleRes = await authedFetch(`/orders/${activeOrder.id}/settle`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            paymentMethod,
            amountPaidMinor: grandTotalMinor,
          }),
        });

        if (!settleRes.ok) {
          const errJson = await settleRes.json().catch(() => ({}));
          throw new Error(errJson.error || "Failed to settle order");
        }
      } else {
        // Create and settle new order
        const resolvedOrderMode =
          orderMode === "DINE_IN" && (!tableNumber || tableNumber === "Direct" || tableNumber === "Select Table" || !currentTableId)
            ? "PICKUP"
            : orderMode;
        const payload = {
          action: "BILL",
          orderType: resolvedOrderMode,
          tableNumber,
          diningTableId: currentTableId || undefined,
          covers: coversCount,
          waiterName,
          notes: orderComment || undefined,
          paymentMethod,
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

      posAudio.playPaymentSettled();

      setReceiptModal({
        orderNumber,
        tableNumber,
        paymentMethod,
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
        items: allDisplayItems,
        createdAt: new Date().toISOString(),
      });

      setCart([]);
      setRunningItems([]);
      setActiveOrder(null);
      setDiscountMinor(0);
      setDiscountReason("");
      setOrderComment("");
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
                setShowCustomerPanel(true);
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
                setPriceChannel("ZOMATO");
                setShowCustomerPanel(true);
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
                    title="Change / Shift Table Number (e.g. Guest moving from Table 6 to Table 10)"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "5px",
                      background: "rgba(37, 99, 235, 0.12)",
                      border: "1px solid rgba(59, 130, 246, 0.4)",
                      borderRadius: "6px",
                      padding: "2px 8px",
                      cursor: "pointer",
                      color: "inherit",
                    }}
                  >
                    <span className="table-tag-icon">T</span>
                    <span className="table-name-label">{tableNumber}</span>
                    <span style={{ fontSize: "0.7rem", fontWeight: 700, color: "#3b82f6" }}>⇄ Change</span>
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
              ) : (
                <div className="petpooja-mode-badge-wrap">
                  <span className="petpooja-mode-badge">
                    {orderMode === "PICKUP" ? "Pick Up" : "Delivery"}
                  </span>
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
                {/* 1. Multi-KOT Status Strip + Running / Dispatched Ordered Items (Only Unserved/Active KOTs; served/cancelled are hidden so item list stays visible) */}
                {activeRunningKots.length > 0 && (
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
                                {Number(kItem.quantity || 0) > 0 ? `${kItem.quantity}x ` : ""}{kItem.name} {isItemCancelled ? "(Void)" : ""}
                              </span>
                              <span
                                style={{
                                  fontSize: "10px",
                                  fontWeight: isItemCancelled ? 700 : 500,
                                  color: isItemCancelled ? "#dc2626" : kItem.status === "SERVED" ? "#059669" : "#64748b",
                                }}
                              >
                                {isItemCancelled ? "❌ Cancelled" : kItem.status === "SERVED" ? "Served" : "In Kitchen"}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                )}

                {runningItems.length > 0 && (
                  <div className="running-section-group">
                    <div className="running-section-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span style={{ fontWeight: 700 }}>
                        {tableKots.length > 0 ? "📋 ALL ORDERED ITEMS (Total Sent)" : "🍳 ORDERED ITEMS (Dispatched)"}
                      </span>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                        <span style={{ fontWeight: 700, color: "var(--text-primary, #0f172a)" }}>
                          ₹{(runningSubtotalMinor / 100).toFixed(2)}
                        </span>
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
                          <span className="cart-item-name" title={rItem.menuItemName}>{rItem.menuItemName}</span>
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
                        <div className="cart-col-actions">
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

                <label className={`payment-pill ${isOtherSelected ? "selected" : ""} ${isPaymentBlocked ? "disabled-pill" : ""}`}>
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

            {/* Cash Tender & Change Due Strip */}
            {paymentMethod === "CASH" && (
              <div className="cash-tender-strip">
                <div className="cash-tender-inputs">
                  <span className="cash-tender-label">💵 Tendered:</span>
                  <div className="cash-input-wrap">
                    <span>₹</span>
                    <input
                      type="number"
                      placeholder={(grandTotalMinor / 100).toFixed(0)}
                      value={cashTendered}
                      disabled={isPaymentBlocked}
                      onChange={(e) => setCashTendered(e.target.value === "" ? "" : Number(e.target.value))}
                    />
                  </div>
                  <div className="cash-chips">
                    <button
                      type="button"
                      className="cash-chip exact"
                      disabled={isPaymentBlocked}
                      onClick={() => setCashTendered(Math.ceil(grandTotalMinor / 100))}
                    >
                      Exact (₹{Math.ceil(grandTotalMinor / 100)})
                    </button>
                    {[100, 200, 500, 2000].map((denom) => {
                      if (denom >= Math.ceil(grandTotalMinor / 100) || denom === 500) {
                        return (
                          <button
                            key={denom}
                            type="button"
                            className="cash-chip"
                            disabled={isPaymentBlocked}
                            onClick={() => setCashTendered(denom)}
                          >
                            ₹{denom}
                          </button>
                        );
                      }
                      return null;
                    })}
                  </div>
                </div>

                {typeof cashTendered === "number" && (
                  <div className="change-due-box">
                    <span>Change Due:</span>
                    <strong className={changeDueRupees > 0 ? "due-positive" : "due-exact"}>
                      ₹{changeDueRupees.toFixed(2)}
                    </strong>
                  </div>
                )}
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
                className={`btn-print-ebill ${isPaymentBlocked ? "btn-payment-blocked" : ""}`}
                onClick={handlePrintAndEBill}
                disabled={processingOrder || (cart.length === 0 && runningItems.length === 0) || isPaymentBlocked}
                title={
                  isPaymentBlocked
                    ? "⚠️ Cannot take bill amount: Order has items currently in kitchen (KOT). Food must be served to table first."
                    : "Print & Settle E-Bill"
                }
              >
                {processingOrder
                  ? "Printing..."
                  : isPaymentBlocked
                  ? "🔒 In KOT (Pay Blocked)"
                  : "Print & E-Bill"}
              </button>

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
            <div className="receipt-paper">
              <div className="receipt-header">
                <h3 style={{ margin: 0, fontWeight: 900 }}>{outletName.toUpperCase()}</h3>
                <div style={{ fontSize: "0.75rem", color: "#64748b" }}>GSTIN: {outletGstin}</div>
                <div style={{ fontSize: "0.75rem", color: "#64748b" }}>{outletAddress}</div>
                <div className="receipt-divider">================================</div>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8125rem", fontWeight: 700 }}>
                  <span>Table: {receiptModal.tableNumber}</span>
                  <span>Inv #{receiptModal.orderNumber}</span>
                </div>
                {receiptModal.customerName && (
                  <div style={{ fontSize: "0.75rem", color: "#1e293b", textAlign: "left", marginTop: "2px" }}>
                    Guest: <strong>{receiptModal.customerName}</strong> {receiptModal.customerPhone ? `(${receiptModal.customerPhone})` : ""}
                  </div>
                )}
                <div style={{ fontSize: "0.75rem", color: "#64748b", textAlign: "left", marginTop: "2px" }}>
                  Date: {new Date(receiptModal.createdAt).toLocaleString()}
                </div>
                <div className="receipt-divider">--------------------------------</div>
              </div>

              <div className="receipt-items-list">
                {receiptModal.items.map((it: any, idx: number) => (
                  <div key={idx} style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8125rem", padding: "3px 0" }}>
                    <span>{it.qty}x {it.name}</span>
                    <span style={{ fontWeight: 700 }}>₹{(it.price / 100).toFixed(2)}</span>
                  </div>
                ))}
              </div>

              <div className="receipt-divider">--------------------------------</div>

              <div className="receipt-totals">
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8125rem" }}>
                  <span>Subtotal:</span>
                  <span>₹{(receiptModal.totalSubtotalMinor / 100).toFixed(2)}</span>
                </div>
                {receiptModal.discountMinor > 0 && (
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8125rem", color: "#059669", fontWeight: 700 }}>
                    <span>Discount ({receiptModal.discountReason || "Courtesy"}):</span>
                    <span>-₹{(receiptModal.discountMinor / 100).toFixed(2)}</span>
                  </div>
                )}
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.75rem", color: "#64748b" }}>
                  <span>CGST (2.5%):</span>
                  <span>₹{((receiptModal.cgstMinor ?? receiptModal.taxMinor / 2) / 100).toFixed(2)}</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.75rem", color: "#64748b" }}>
                  <span>SGST (2.5%):</span>
                  <span>₹{((receiptModal.sgstMinor ?? receiptModal.taxMinor / 2) / 100).toFixed(2)}</span>
                </div>
                <div className="receipt-divider">================================</div>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "1.125rem", fontWeight: 900 }}>
                  <span>GRAND TOTAL:</span>
                  <span>₹{(receiptModal.grandTotalMinor / 100).toFixed(2)}</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8125rem", color: "#16a34a", fontWeight: 700, marginTop: "4px" }}>
                  <span>Paid via {receiptModal.paymentMethod}:</span>
                  <span>₹{(receiptModal.grandTotalMinor / 100).toFixed(2)}</span>
                </div>
                {receiptModal.cashTendered !== undefined && (
                  <>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8125rem", marginTop: "2px" }}>
                      <span>Cash Tendered:</span>
                      <span>₹{receiptModal.cashTendered.toFixed(2)}</span>
                    </div>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8125rem", color: "#059669", fontWeight: 700 }}>
                      <span>Change Returned:</span>
                      <span>₹{(receiptModal.changeDue || 0).toFixed(2)}</span>
                    </div>
                  </>
                )}
              </div>

              <div className="receipt-footer" style={{ textAlign: "center", marginTop: "16px", fontSize: "0.75rem", color: "#64748b" }}>
                <div>*** THANK YOU FOR DINING WITH US ***</div>
                <div>Visit Again Soon!</div>
              </div>
            </div>

            <div className="receipt-actions">
              <button
                type="button"
                className="btn-print-duplicate"
                onClick={() => {
                  window.print();
                }}
              >
                🖨️ Print Receipt
              </button>
              <button
                type="button"
                style={{ background: "#4f46e5", color: "#fff", border: "none", padding: "8px 14px", borderRadius: "6px", fontWeight: 700, cursor: "pointer", fontSize: "0.8125rem" }}
                onClick={async () => {
                  await handleVacateTable();
                  setReceiptModal(null);
                }}
              >
                🧹 Clear & Mark Vacant
              </button>
              <button
                type="button"
                className="btn-close-receipt"
                onClick={() => {
                  setReceiptModal(null);
                  if (onBackToTables) onBackToTables();
                }}
              >
                Done / Back to Floor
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
          }}
        />
      )}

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

      {/* Cashier Change / Shift Full Table Modal */}
      {showChangeTableModal && (
        <div
          className="modal-overlay"
          onClick={() => !changingTable && setShowChangeTableModal(false)}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(15, 23, 42, 0.55)",
            backdropFilter: "blur(3px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 10000,
          }}
        >
          <div
            className="modal-card"
            style={{
              maxWidth: "460px",
              width: "92%",
              background: "#ffffff",
              color: "#0f172a",
              borderRadius: "14px",
              padding: "22px 24px",
              boxShadow: "0 20px 45px rgba(15, 23, 42, 0.25)",
              border: "1px solid #e2e8f0",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid #e2e8f0", paddingBottom: "12px" }}>
              <h3 style={{ margin: 0, fontSize: "1.0625rem", fontWeight: 800, color: "#0f172a" }}>
                🔄 Change / Shift Table
              </h3>
              <button
                type="button"
                onClick={() => setShowChangeTableModal(false)}
                disabled={changingTable}
                style={{ background: "#f1f5f9", border: "1px solid #e2e8f0", borderRadius: "6px", width: "28px", height: "28px", color: "#475569", cursor: "pointer", fontSize: "0.95rem", fontWeight: 700 }}
              >
                ✕
              </button>
            </div>

            <div style={{ marginTop: "14px", padding: "12px", background: "#eff6ff", border: "1px solid #bfdbfe", borderRadius: "8px" }}>
              <div style={{ fontWeight: 800, fontSize: "0.9375rem", color: "#1e40af" }}>
                Current Table: {tableNumber} {tableSection ? `(${tableSection})` : ""}
              </div>
              <div style={{ fontSize: "0.78rem", color: "#475569", marginTop: "3px", fontWeight: 600 }}>
                {activeOrder?.id || runningItems.length > 0
                  ? `Active Order ${activeOrder?.orderNumber ? `#${activeOrder.orderNumber}` : ""} • ${runningItems.length} ordered item(s) & KOTs will move together`
                  : cart.length > 0
                  ? `${cart.length} staged item(s) in cart will stay ready on the new table`
                  : "No active order yet — switches your billing view to the new table"}
              </div>
            </div>

            <div style={{ marginTop: "16px" }}>
              <label style={{ fontSize: "0.8125rem", fontWeight: 700, color: "#334155", display: "block", marginBottom: "6px" }}>
                Move Guest To Table <span style={{ color: "#dc2626" }}>*</span>
              </label>
              <select
                value={changeTargetTableId}
                onChange={(e) => setChangeTargetTableId(e.target.value)}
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
                <option value="" style={{ color: "#64748b", background: "#ffffff" }}>Select new table...</option>
                {allFloorTables.map((t) => (
                  <option key={t.id} value={t.id} style={{ color: "#0f172a", background: "#ffffff" }}>
                    Table {t.tableNumber} ({t.section || "General"}) — {t.status === "VACANT" ? "VACANT (Free)" : `${t.status} (Merge)`}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ marginTop: "14px" }}>
              <label style={{ fontSize: "0.8125rem", fontWeight: 700, color: "#334155", display: "block", marginBottom: "6px" }}>
                Reason for Table Change <span style={{ color: "#dc2626" }}>*</span>
              </label>
              <select
                value={changeTableReasonPreset}
                onChange={(e) => setChangeTableReasonPreset(e.target.value)}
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
                <option value="Guest Uncomfortable / Seating Preference" style={{ color: "#0f172a", background: "#ffffff" }}>Guest Uncomfortable / Seating Preference</option>
                <option value="AC / Fan / Noise Preference" style={{ color: "#0f172a", background: "#ffffff" }}>AC / Fan / Noise Preference</option>
                <option value="Need Larger / Smaller Table" style={{ color: "#0f172a", background: "#ffffff" }}>Need Larger / Smaller Table</option>
                <option value="Order Punched on Wrong Table" style={{ color: "#0f172a", background: "#ffffff" }}>Order Punched on Wrong Table</option>
                <option value="Merged with Another Group" style={{ color: "#0f172a", background: "#ffffff" }}>Merged with Another Group</option>
                <option value="Other" style={{ color: "#0f172a", background: "#ffffff" }}>Other (Specify Below)</option>
              </select>

              {changeTableReasonPreset === "Other" && (
                <textarea
                  placeholder="Enter reason for shifting table (Mandatory)..."
                  value={changeTableCustomReason}
                  onChange={(e) => setChangeTableCustomReason(e.target.value)}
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
                onClick={() => setShowChangeTableModal(false)}
                disabled={changingTable}
                style={{ padding: "9px 16px", borderRadius: "8px", background: "#f1f5f9", color: "#334155", border: "1px solid #cbd5e1", cursor: "pointer", fontWeight: 700, fontSize: "0.8125rem" }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmChangeTable}
                disabled={changingTable || !changeTargetTableId}
                style={{
                  padding: "9px 16px",
                  borderRadius: "8px",
                  background: !changeTargetTableId ? "#93c5fd" : "#2563eb",
                  color: "#ffffff",
                  border: "none",
                  cursor: changingTable || !changeTargetTableId ? "not-allowed" : "pointer",
                  fontWeight: 700,
                  fontSize: "0.8125rem",
                }}
              >
                {changingTable ? "Shifting Table..." : "Confirm Table Change"}
              </button>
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
          grid-template-columns: 80px 1fr 1fr;
          gap: 8px;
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
          max-width: 380px;
          background: var(--bg-card, #111c38);
          border: 1px solid var(--border-strong, #334155);
        }
        .receipt-paper {
          background: #070d1e;
          color: #f8fafc;
          padding: 20px;
          margin: 16px;
          border: 1px dashed var(--border-strong, #334155);
          box-shadow: 0 4px 12px rgba(0,0,0,0.3);
          font-family: 'Courier New', Courier, monospace;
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
      `}</style>
    </div>
  );
}

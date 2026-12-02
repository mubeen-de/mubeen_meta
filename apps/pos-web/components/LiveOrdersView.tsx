import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/router";
import { authedFetch } from "../lib/auth";
import { useKapmetaSocket } from "../lib/useKapmetaSocket";
import { printThermalReceipt, getSavedReceiptFontSize } from "../lib/posPrint";
import { formatCurrency, minorToMajor } from "./orders-shared";

export interface LiveOrdersViewProps {
  onOpenOrder?: (orderId: string) => void;
}

type ChannelTab = "ALL" | "DINE_IN" | "DELIVERY" | "PICKUP" | "ONLINE" | "SWIGGY" | "ZOMATO";
type ViewStyle = "OLD" | "NEW";

interface LiveKotTicket {
  id: string;
  ticketNumber: string;
  status: string;
}

interface LiveOrderItem {
  id: string;
  name: string;
  quantity: number;
  unitPriceMinor: string;
  subtotalMinor: string;
  notes?: string | null;
}

interface LiveOrderCard {
  id: string;
  orderNumber: string;
  orderType: string;
  channel: string | null;
  externalOrderId: string | null;
  status: string;
  isPaid: boolean;
  subtotalMinor: string;
  taxTotalMinor: string;
  grandTotalMinor: string;
  tableNumber: string | null;
  covers: number | null;
  riderName: string | null;
  riderPhone: string | null;
  customerOtp: string | null;
  customerName: string | null;
  customerPhone: string | null;
  customerAddress: string | null;
  outletName: string | null;
  createdAt: string;
  updatedAt: string;
  kotTickets: LiveKotTicket[];
  items: LiveOrderItem[];
}

function resolveOrderChannelBucket(ord: LiveOrderCard): "DINE_IN" | "DELIVERY" | "PICKUP" | "SWIGGY" | "ZOMATO" {
  const ch = (ord.channel || "").toUpperCase();
  const ordNo = (ord.orderNumber || "").toUpperCase();
  if (ch === "SWIGGY" || ordNo.startsWith("SWIGGY-")) return "SWIGGY";
  if (ch === "ZOMATO" || ordNo.startsWith("ZOMATO-")) return "ZOMATO";
  const ot = (ord.orderType || "").toUpperCase();
  if (ot === "DELIVERY" || ot === "AGGREGATOR") return "DELIVERY";
  if (ot === "PICKUP" || ot === "TAKEAWAY") return "PICKUP";
  return "DINE_IN";
}

function formatElapsedMmSs(createdAt: string, nowMs: number): string {
  const start = new Date(createdAt).getTime();
  if (Number.isNaN(start)) return "00:00";
  const totalSec = Math.max(0, Math.floor((nowMs - start) / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function getStageLabel(ord: LiveOrderCard): string {
  const kotStatuses = ord.kotTickets.map((k) => k.status.toUpperCase());
  const st = (ord.status || "").toUpperCase();
  if (st === "OUT_FOR_DELIVERY") return "PickedUp";
  if (st === "HANDED_OVER") return "Handed Over";
  if (st === "SERVED") return "Served";
  if (st === "READY" || kotStatuses.includes("READY")) return "Ready";
  if (kotStatuses.includes("PREPARING") || st === "IN_PREPARATION") return "Preparing";
  if (kotStatuses.some((s) => ["QUEUED", "KOT_CREATED", "PENDING"].includes(s))) return "In Kitchen";
  return st || "Active";
}

export default function LiveOrdersView({ onOpenOrder }: LiveOrdersViewProps) {
  const router = useRouter();
  const [orders, setOrders] = useState<LiveOrderCard[]>([]);
  const [channelTab, setChannelTab] = useState<ChannelTab>("ALL");
  const [viewStyle, setViewStyle] = useState<ViewStyle>("OLD");
  const [viewDetails, setViewDetails] = useState(true);
  const [orderSearch, setOrderSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const loadOrders = useCallback(async (isManual: boolean) => {
    if (isManual) setRefreshing(true);
    try {
      const res = await authedFetch("/orders/live");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setOrders(Array.isArray(data) ? data : []);
      setError(null);
    } catch (err) {
      console.error("Failed to fetch live orders:", err);
      setError("Could not reach the live order feed.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadOrders(false);
    const pollId = setInterval(() => loadOrders(false), 10000);
    const clockId = setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      clearInterval(pollId);
      clearInterval(clockId);
    };
  }, [loadOrders]);

  useKapmetaSocket(
    (payload) => {
      if (
        payload?.topic === "order.created" ||
        payload?.topic === "order.updated" ||
        payload?.topic === "kot.created" ||
        payload?.topic === "kot.updated" ||
        payload?.topic === "kot.replaced" ||
        payload?.topic === "order.settled"
      ) {
        loadOrders(false);
      }
    },
    true,
    "cashier"
  );

  const counts = useMemo(() => {
    const c = {
      ALL: orders.length,
      DINE_IN: 0,
      DELIVERY: 0,
      PICKUP: 0,
      ONLINE: 0,
      SWIGGY: 0,
      ZOMATO: 0,
    };
    orders.forEach((o) => {
      const b = resolveOrderChannelBucket(o);
      if (b === "DINE_IN") c.DINE_IN += 1;
      else if (b === "DELIVERY") c.DELIVERY += 1;
      else if (b === "PICKUP") c.PICKUP += 1;
      else if (b === "SWIGGY") {
        c.SWIGGY += 1;
        c.ONLINE += 1;
      } else if (b === "ZOMATO") {
        c.ZOMATO += 1;
        c.ONLINE += 1;
      }
    });
    return c;
  }, [orders]);

  const filteredOrders = useMemo(() => {
    const q = orderSearch.trim().toLowerCase();
    return orders.filter((o) => {
      const b = resolveOrderChannelBucket(o);
      const matchesTab =
        channelTab === "ALL" ||
        (channelTab === "DINE_IN" && b === "DINE_IN") ||
        (channelTab === "DELIVERY" && b === "DELIVERY") ||
        (channelTab === "PICKUP" && b === "PICKUP") ||
        (channelTab === "ONLINE" && (b === "SWIGGY" || b === "ZOMATO")) ||
        (channelTab === "SWIGGY" && b === "SWIGGY") ||
        (channelTab === "ZOMATO" && b === "ZOMATO");

      if (!matchesTab) return false;
      if (!q) return true;

      const kotNos = o.kotTickets.map((k) => k.ticketNumber).join(" ").toLowerCase();
      return (
        String(o.orderNumber || "").toLowerCase().includes(q) ||
        String(o.externalOrderId || "").toLowerCase().includes(q) ||
        String(o.customerName || "").toLowerCase().includes(q) ||
        String(o.tableNumber || "").toLowerCase().includes(q) ||
        kotNos.includes(q)
      );
    });
  }, [orders, channelTab, orderSearch]);

  const markOrderKotsStatus = async (ord: LiveOrderCard, toStatus: "READY" | "SERVED") => {
    setBusyOrderId(ord.id);
    try {
      const activeKots = ord.kotTickets.filter((k) => k.status !== "SERVED" && k.status !== "CANCELLED");
      for (const k of activeKots) {
        await authedFetch(`/kitchen/kot/${k.id}/status`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ toStatus }),
        });
      }
      if (toStatus === "SERVED" && !["COMPLETED", "CANCELLED"].includes(ord.status)) {
        await authedFetch(`/orders/${ord.id}/status`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            toStatus: resolveOrderChannelBucket(ord) === "DINE_IN" ? "SERVED" : "HANDED_OVER",
          }),
        }).catch(() => {});
      }
      setToast(
        toStatus === "READY"
          ? `Food marked Ready for #${ord.externalOrderId || ord.orderNumber}`
          : `Order #${ord.externalOrderId || ord.orderNumber} marked Handed Over / Served`
      );
      setTimeout(() => setToast(null), 3500);
      await loadOrders(false);
    } catch (err) {
      console.error("Status update failed:", err);
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleQuickMfr = async () => {
    const q = orderSearch.trim().toLowerCase();
    if (!q) {
      alert("Please enter an Order No. or KOT No. to Mark Food Ready (MFR).");
      return;
    }
    const target = orders.find(
      (o) =>
        String(o.orderNumber || "").toLowerCase().includes(q) ||
        String(o.externalOrderId || "").toLowerCase().includes(q) ||
        o.kotTickets.some((k) => String(k.ticketNumber).toLowerCase().includes(q))
    );
    if (!target) {
      alert(`No live order found matching "${orderSearch}".`);
      return;
    }
    await markOrderKotsStatus(target, "READY");
    setOrderSearch("");
  };

  const handlePrintOrderBill = (ord: LiveOrderCard) => {
    const bucket = resolveOrderChannelBucket(ord);
    const channelLabel =
      bucket === "SWIGGY"
        ? "Swiggy"
        : bucket === "ZOMATO"
        ? "Zomato"
        : bucket === "DELIVERY"
        ? "Delivery"
        : bucket === "PICKUP"
        ? "Pick Up"
        : "Dine In";
    const sub = Number(ord.subtotalMinor || 0);
    const tax = Number(ord.taxTotalMinor || 0);
    const grand = Number(ord.grandTotalMinor || 0);
    printThermalReceipt({
      orderNumber: ord.orderNumber,
      statusHeader: ord.isPaid ? "PAID" : "UNPAID",
      outletName: ord.outletName || "KAPMETA POS",
      tableNumber: ord.tableNumber,
      orderType: bucket === "DINE_IN" ? "Dine In" : bucket === "PICKUP" ? "Pick Up" : "Delivery",
      orderChannel: channelLabel,
      channelOrderRef: ord.externalOrderId,
      tokenNumber: ord.kotTickets[0]?.ticketNumber || null,
      coversCount: ord.covers,
      deliveryOtp: ord.customerOtp,
      customerName: ord.customerName,
      customerPhone: ord.customerPhone,
      customerAddress: ord.customerAddress,
      createdAt: ord.createdAt,
      items: ord.items.map((it) => ({
        name: it.name,
        qty: it.quantity,
        unitPriceMinor: Number(it.unitPriceMinor || 0),
        priceMinor: Number(it.subtotalMinor || 0),
      })),
      totalSubtotalMinor: sub,
      cgstMinor: Math.floor(tax / 2),
      sgstMinor: Math.ceil(tax / 2),
      roundOffMinor: grand - (sub + tax),
      grandTotalMinor: grand,
      paymentMethod: ord.isPaid ? "Online" : "Pending",
      baseFontPx: getSavedReceiptFontSize(16),
    });
  };

  return (
    <div className="lv-shell">
      {/* Row 1: Order View / Kot View + Controls */}
      <div className="lv-topbar">
        <div className="lv-topbar-left">
          <button type="button" className="lv-mode-tab is-active">
            Order View
          </button>
          <button
            type="button"
            className="lv-mode-tab"
            onClick={() => router.push("/kitchen")}
          >
            Kot View
          </button>
        </div>

        <div className="lv-topbar-right">
          <div className="lv-segmented">
            <button
              type="button"
              className={viewStyle === "NEW" ? "is-selected" : ""}
              onClick={() => setViewStyle("NEW")}
            >
              New View
            </button>
            <button
              type="button"
              className={viewStyle === "OLD" ? "is-selected" : ""}
              onClick={() => setViewStyle("OLD")}
            >
              Old View
            </button>
          </div>

          <label className="lv-details-toggle">
            <span>View Details</span>
            <input
              type="checkbox"
              checked={viewDetails}
              onChange={(e) => setViewDetails(e.target.checked)}
            />
            <span className={`lv-switch ${viewDetails ? "on" : ""}`} />
          </label>

          <span className="lv-all-pill">
            All <span className="lv-red-badge">{counts.ALL}</span>
          </span>

          <button
            type="button"
            className="lv-icon-btn"
            onClick={() => loadOrders(true)}
            title="Refresh Live Orders"
          >
            {refreshing ? "…" : "↻"}
          </button>

          <button
            type="button"
            className="lv-back-btn"
            onClick={() => router.push("/")}
          >
            &lt; Back
          </button>
        </div>
      </div>

      {/* Row 2: Channel Tabs + Quick MFR */}
      <div className="lv-channelbar">
        <div className="lv-channel-tabs">
          {(
            [
              { id: "ALL", label: "All", icon: "⊞", count: counts.ALL, dot: false },
              { id: "DINE_IN", label: "Dine In", icon: "🍴", count: counts.DINE_IN, dot: false },
              { id: "DELIVERY", label: "Delivery", icon: "🛵", count: counts.DELIVERY, dot: false },
              { id: "PICKUP", label: "TAKE AWAY", icon: "🛍️", count: counts.PICKUP, dot: false },
              { id: "ONLINE", label: "Online", icon: "📶", count: counts.ONLINE, dot: false },
              { id: "SWIGGY", label: "Swiggy", icon: "🟠", count: counts.SWIGGY, dot: counts.SWIGGY > 0 },
              { id: "ZOMATO", label: "Zomato", icon: "🟥", count: counts.ZOMATO, dot: counts.ZOMATO > 0 },
            ] as Array<{ id: ChannelTab; label: string; icon: string; count: number; dot: boolean }>
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              className={`lv-ch-tab ${channelTab === t.id ? "is-active" : ""}`}
              onClick={() => setChannelTab(t.id)}
            >
              <span className="lv-ch-icon">{t.icon}</span>
              <span className="lv-ch-label">{t.label}</span>
              {t.count > 0 && <span className="lv-ch-count">{t.count}</span>}
              {t.dot && <span className="lv-green-dot" />}
            </button>
          ))}
        </div>

        <div className="lv-mfr-box">
          <input
            type="text"
            className="lv-mfr-input"
            placeholder="Enter order no."
            value={orderSearch}
            onChange={(e) => setOrderSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleQuickMfr();
            }}
          />
          <button type="button" className="lv-mfr-btn" onClick={handleQuickMfr} title="Mark Food Ready">
            MFR
          </button>
        </div>
      </div>

      {/* Row 3: Total Orders + OOS Banner */}
      <div className="lv-subbar">
        <div className="lv-total-orders">Total Orders | {filteredOrders.length}</div>
        <div className="lv-oos-banner">
          <span className="lv-oos-tag">OOS</span>
          <span>Mark the unavailable item out of stock immediately. Please call the customer to suggest alternate items and avoid order cancellation.</span>
        </div>
      </div>

      {toast && <div className="lv-toast">{toast}</div>}
      {error && <div className="lv-error">{error}</div>}

      {/* Cards Grid */}
      <div className="lv-grid-wrap">
        {loading && orders.length === 0 ? (
          <div className="lv-empty">Loading live orders…</div>
        ) : filteredOrders.length === 0 ? (
          <div className="lv-empty">
            No live orders in <strong>{channelTab === "ALL" ? "All Channels" : channelTab}</strong> right now.
          </div>
        ) : (
          <div className={`lv-cards-grid ${viewStyle === "NEW" ? "compact-grid" : ""}`}>
            {filteredOrders.map((ord) => {
              const bucket = resolveOrderChannelBucket(ord);
              const kotLabel = ord.kotTickets.map((k) => k.ticketNumber).join(", ") || "—";
              const stageLabel = getStageLabel(ord);
              const isReady = stageLabel === "Ready";
              const totalRupees = formatCurrency(minorToMajor(ord.grandTotalMinor));
              const hasNotes = ord.items.some((it) => Boolean(it.notes));
              const notesText = ord.items.map((it) => it.notes).filter(Boolean).join(" • ");

              return (
                <div
                  key={ord.id}
                  className={`lv-card theme-${bucket.toLowerCase()}`}
                  style={!ord.isPaid ? { cursor: "pointer" } : undefined}
                  onClick={() => {
                    if (!ord.isPaid) {
                      router.push(`/?orderId=${encodeURIComponent(ord.id)}`);
                    }
                  }}
                  title={!ord.isPaid ? "Click to open in Cashier POS & Settle Payment" : undefined}
                >
                  {/* Card Colored Header */}
                  <div className={`lv-card-head head-${bucket.toLowerCase()}`}>
                    <div className="lv-head-left">
                      <div className="lv-outlet-name">{(ord.outletName || "KAPMETA POS").toUpperCase()}</div>
                      <div className="lv-kot-bill">
                        KOT: {kotLabel} | BILL: {ord.orderNumber}
                      </div>
                    </div>

                    <div className="lv-head-center">
                      <span className={`lv-ch-pill pill-${bucket.toLowerCase()}`}>
                        {bucket === "ZOMATO"
                          ? "zomato"
                          : bucket === "SWIGGY"
                          ? "Swiggy"
                          : bucket === "DINE_IN"
                          ? ord.tableNumber
                            ? `Dine In • Table ${ord.tableNumber}`
                            : "Dine In"
                          : bucket === "DELIVERY"
                          ? "Delivery"
                          : "Take Away"}
                      </span>
                      <span className="lv-timer-pill">{formatElapsedMmSs(ord.createdAt, nowMs)}</span>
                    </div>

                    <div className="lv-head-right">
                      <div className="lv-paid-otp">
                        <span className={ord.isPaid ? "paid-txt" : "unpaid-txt"}>
                          {ord.isPaid ? "Paid" : "Pending"}
                        </span>
                        {ord.customerOtp && <span> OTP: {ord.customerOtp}</span>}
                      </div>
                      <div className="lv-ext-id">
                        {ord.externalOrderId || (ord.tableNumber ? `Table ${ord.tableNumber}` : ord.orderNumber)}
                      </div>
                    </div>
                  </div>

                  {/* Rider / Table Status Row */}
                  <div className="lv-rider-row">
                    <span>
                      {bucket === "DINE_IN" ? "🍽️" : bucket === "PICKUP" ? "🥡" : "🛵"}{" "}
                      {ord.riderName || (ord.tableNumber ? `Table ${ord.tableNumber}` : bucket === "PICKUP" ? "Take Away Counter" : "Counter Dispatch")}
                    </span>
                    <span>{ord.riderPhone ? `📞 ${ord.riderPhone}` : ord.covers ? `👤 ${ord.covers} Persons` : ""}</span>
                    <span className={`lv-stage-chip ${isReady ? "is-ready" : ""}`}>{stageLabel}</span>
                  </div>

                  {/* Customer Row */}
                  <div className="lv-cust-row">
                    <div className="lv-cust-top">
                      <strong>{ord.customerName || "Walk-In Guest"}</strong>
                      {ord.customerPhone && (
                        <a href={`tel:${ord.customerPhone}`} className="lv-call-link">
                          📞 Call Customer
                        </a>
                      )}
                    </div>
                    {ord.customerAddress && <div className="lv-cust-addr">{ord.customerAddress}</div>}
                  </div>

                  {/* Items List */}
                  {viewDetails && (
                    <div className="lv-items-body">
                      <div className="lv-items-inline">
                        {ord.items.map((it) => (
                          <span key={it.id} className="lv-item-chip">
                            <strong>{it.quantity} x</strong> {it.name}
                          </span>
                        ))}
                      </div>
                      {hasNotes && (
                        <div className="lv-notes-bar">
                          <span>{notesText}</span>
                          <button
                            type="button"
                            className="lv-check-details"
                            onClick={() => onOpenOrder?.(ord.id)}
                          >
                            Check Details
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Footer Actions */}
                  <div className="lv-card-foot" onClick={(e) => e.stopPropagation()}>
                    <div className="lv-foot-left">
                      <span className="lv-amount-pill">{totalRupees}</span>
                      <button
                        type="button"
                        className="lv-foot-icon"
                        onClick={() => handlePrintOrderBill(ord)}
                        title="Print Thermal Bill"
                      >
                        🖨️
                      </button>
                    </div>

                    <div className="lv-foot-actions">
                      {!ord.isPaid && (
                        <button
                          type="button"
                          className="lv-btn-action"
                          style={{ background: "#16a34a" }}
                          onClick={() => router.push(`/?orderId=${encodeURIComponent(ord.id)}`)}
                          title="Open in Cashier POS to Settle Amount"
                        >
                          💳 Settle
                        </button>
                      )}
                      <button
                        type="button"
                        className="lv-btn-info"
                        onClick={() => onOpenOrder?.(ord.id)}
                      >
                        Info
                      </button>
                      <button
                        type="button"
                        className={`lv-btn-action ${isReady ? "is-handover" : "is-mfr"}`}
                        disabled={busyOrderId === ord.id}
                        onClick={() => markOrderKotsStatus(ord, isReady ? "SERVED" : "READY")}
                      >
                        {busyOrderId === ord.id
                          ? "…"
                          : isReady
                          ? bucket === "DINE_IN"
                            ? "Served"
                            : "Handover"
                          : "MFR"}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <style jsx>{`
        .lv-shell {
          display: flex;
          flex-direction: column;
          height: 100%;
          width: 100%;
          background: #f8fafc;
          color: #0f172a;
          font-family: "Segoe UI", Arial, sans-serif;
          overflow: hidden;
        }
        .lv-topbar {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 8px 16px;
          background: #ffffff;
          border-bottom: 1px solid #e2e8f0;
          gap: 12px;
          flex-wrap: wrap;
        }
        .lv-topbar-left {
          display: flex;
          gap: 8px;
        }
        .lv-mode-tab {
          padding: 6px 14px;
          border-radius: 6px;
          border: 1px solid #e2e8f0;
          background: #f8fafc;
          color: #475569;
          font-size: 0.85rem;
          font-weight: 700;
          cursor: pointer;
        }
        .lv-mode-tab.is-active {
          background: #fff1f2;
          color: #dc2626;
          border-color: #fecaca;
        }
        .lv-topbar-right {
          display: flex;
          align-items: center;
          gap: 10px;
          flex-wrap: wrap;
        }
        .lv-segmented {
          display: inline-flex;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          overflow: hidden;
        }
        .lv-segmented button {
          border: none;
          background: #ffffff;
          padding: 5px 10px;
          font-size: 0.78rem;
          font-weight: 600;
          color: #475569;
          cursor: pointer;
        }
        .lv-segmented button.is-selected {
          background: #eff6ff;
          color: #2563eb;
          font-weight: 700;
        }
        .lv-details-toggle {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          font-size: 0.8rem;
          font-weight: 600;
          color: #334155;
          cursor: pointer;
        }
        .lv-details-toggle input {
          display: none;
        }
        .lv-switch {
          width: 34px;
          height: 18px;
          border-radius: 999px;
          background: #cbd5e1;
          position: relative;
          transition: background 0.15s;
        }
        .lv-switch.on {
          background: #16a34a;
        }
        .lv-switch::after {
          content: "";
          position: absolute;
          top: 2px;
          left: 2px;
          width: 14px;
          height: 14px;
          border-radius: 50%;
          background: #ffffff;
          transition: transform 0.15s;
        }
        .lv-switch.on::after {
          transform: translateX(16px);
        }
        .lv-all-pill {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 4px 10px;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          font-size: 0.8rem;
          font-weight: 700;
          background: #ffffff;
        }
        .lv-red-badge {
          background: #dc2626;
          color: #ffffff;
          border-radius: 999px;
          padding: 1px 7px;
          font-size: 0.72rem;
          font-weight: 800;
        }
        .lv-icon-btn,
        .lv-back-btn {
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #334155;
          border-radius: 6px;
          padding: 5px 10px;
          font-size: 0.8rem;
          font-weight: 700;
          cursor: pointer;
        }
        .lv-channelbar {
          display: flex;
          justify-content: space-between;
          align-items: center;
          background: #ffffff;
          border-bottom: 1px solid #e2e8f0;
          padding: 0 16px;
          gap: 12px;
          overflow-x: auto;
        }
        .lv-channel-tabs {
          display: flex;
          align-items: stretch;
          gap: 4px;
        }
        .lv-ch-tab {
          position: relative;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          min-width: 78px;
          padding: 8px 12px;
          border: none;
          border-bottom: 3px solid transparent;
          background: transparent;
          color: #475569;
          cursor: pointer;
          font-size: 0.78rem;
          font-weight: 700;
        }
        .lv-ch-tab.is-active {
          background: #fff1f2;
          color: #b91c1c;
          border-bottom-color: #dc2626;
        }
        .lv-ch-icon {
          font-size: 1rem;
          margin-bottom: 2px;
        }
        .lv-ch-count {
          font-size: 0.68rem;
          color: #64748b;
        }
        .lv-green-dot {
          position: absolute;
          top: 6px;
          right: 10px;
          width: 7px;
          height: 7px;
          border-radius: 50%;
          background: #16a34a;
        }
        .lv-mfr-box {
          display: flex;
          align-items: center;
          gap: 6px;
          padding: 6px 0;
        }
        .lv-mfr-input {
          width: 145px;
          padding: 6px 10px;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          font-size: 0.8rem;
        }
        .lv-mfr-btn {
          background: #b91c1c;
          color: #ffffff;
          border: none;
          border-radius: 6px;
          padding: 7px 14px;
          font-size: 0.8rem;
          font-weight: 800;
          cursor: pointer;
        }
        .lv-subbar {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 8px 16px;
          gap: 12px;
          flex-wrap: wrap;
        }
        .lv-total-orders {
          font-size: 0.9rem;
          font-weight: 800;
          color: #dc2626;
        }
        .lv-oos-banner {
          display: flex;
          align-items: center;
          gap: 8px;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          padding: 5px 10px;
          font-size: 0.75rem;
          color: #334155;
        }
        .lv-oos-tag {
          border: 1px solid #64748b;
          border-radius: 4px;
          padding: 1px 5px;
          font-weight: 800;
          font-size: 0.7rem;
        }
        .lv-toast {
          margin: 0 16px 8px;
          padding: 8px 12px;
          border-radius: 6px;
          background: #dcfce7;
          color: #166534;
          font-size: 0.82rem;
          font-weight: 700;
        }
        .lv-error {
          margin: 0 16px 8px;
          padding: 8px 12px;
          border-radius: 6px;
          background: #fee2e2;
          color: #991b1b;
          font-size: 0.82rem;
          font-weight: 700;
        }
        .lv-grid-wrap {
          flex: 1;
          overflow-y: auto;
          padding: 8px 16px 20px;
        }
        .lv-empty {
          padding: 48px 20px;
          text-align: center;
          background: #ffffff;
          border: 1px dashed #cbd5e1;
          border-radius: 10px;
          color: #64748b;
          font-size: 0.95rem;
        }
        .lv-cards-grid {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(360px, 1fr));
          gap: 14px;
          align-items: start;
        }
        .lv-cards-grid.compact-grid {
          grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
        }
        .lv-card {
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 8px;
          overflow: hidden;
          box-shadow: 0 2px 6px rgba(15, 23, 42, 0.06);
          display: flex;
          flex-direction: column;
        }
        .lv-card-head {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 10px 12px;
          gap: 8px;
          background: #eef2ff;
        }
        .lv-card-head.head-zomato {
          background: #fce7f3;
        }
        .lv-card-head.head-swiggy {
          background: #ffedd5;
        }
        .lv-card-head.head-dine_in {
          background: #e0f2fe;
        }
        .lv-outlet-name {
          font-size: 0.78rem;
          font-weight: 800;
          color: #0f172a;
        }
        .lv-kot-bill {
          font-size: 0.76rem;
          font-weight: 700;
          color: #1e293b;
          margin-top: 2px;
        }
        .lv-head-center {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 4px;
        }
        .lv-ch-pill {
          padding: 2px 8px;
          border-radius: 4px;
          font-size: 0.72rem;
          font-weight: 800;
          color: #ffffff;
          background: #334155;
        }
        .lv-ch-pill.pill-zomato {
          background: #e23744;
        }
        .lv-ch-pill.pill-swiggy {
          background: #fc8019;
        }
        .lv-ch-pill.pill-dine_in {
          background: #0284c7;
        }
        .lv-timer-pill {
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 999px;
          padding: 1px 8px;
          font-size: 0.7rem;
          font-weight: 700;
          color: #0f172a;
        }
        .lv-head-right {
          text-align: right;
        }
        .lv-paid-otp {
          font-size: 0.75rem;
          font-weight: 800;
        }
        .paid-txt {
          color: #15803d;
        }
        .unpaid-txt {
          color: #b45309;
        }
        .lv-ext-id {
          font-size: 0.76rem;
          font-weight: 800;
          color: #0f172a;
          margin-top: 2px;
        }
        .lv-rider-row {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 6px 12px;
          background: #f8fafc;
          border-bottom: 1px solid #e2e8f0;
          font-size: 0.75rem;
          color: #334155;
          gap: 6px;
        }
        .lv-stage-chip {
          font-weight: 700;
          color: #475569;
        }
        .lv-stage-chip.is-ready {
          color: #15803d;
        }
        .lv-cust-row {
          padding: 8px 12px;
          border-bottom: 1px solid #e2e8f0;
          font-size: 0.8rem;
        }
        .lv-cust-top {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-wrap: wrap;
        }
        .lv-call-link {
          color: #2563eb;
          font-weight: 700;
          text-decoration: none;
          font-size: 0.76rem;
        }
        .lv-cust-addr {
          color: #64748b;
          font-size: 0.74rem;
          margin-top: 2px;
        }
        .lv-items-body {
          padding: 8px 12px;
          border-bottom: 1px solid #e2e8f0;
        }
        .lv-items-inline {
          display: flex;
          flex-wrap: wrap;
          gap: 8px 14px;
          font-size: 0.82rem;
          color: #0f172a;
        }
        .lv-notes-bar {
          margin-top: 8px;
          background: #334155;
          color: #ffffff;
          border-radius: 6px;
          padding: 6px 10px;
          font-size: 0.76rem;
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 8px;
        }
        .lv-check-details {
          border: none;
          background: transparent;
          color: #93c5fd;
          text-decoration: underline;
          font-weight: 700;
          cursor: pointer;
          font-size: 0.75rem;
        }
        .lv-card-foot {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 8px 12px;
          background: #ffffff;
          gap: 8px;
        }
        .lv-foot-left {
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .lv-amount-pill {
          background: #f1f5f9;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          padding: 4px 10px;
          font-weight: 800;
          font-size: 0.85rem;
        }
        .lv-foot-icon {
          border: 1px solid #cbd5e1;
          background: #ffffff;
          border-radius: 6px;
          padding: 4px 8px;
          cursor: pointer;
          font-size: 0.85rem;
        }
        .lv-foot-actions {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .lv-btn-info {
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #334155;
          border-radius: 6px;
          padding: 5px 12px;
          font-size: 0.78rem;
          font-weight: 700;
          cursor: pointer;
        }
        .lv-btn-action {
          border: none;
          border-radius: 6px;
          padding: 6px 14px;
          font-size: 0.78rem;
          font-weight: 800;
          cursor: pointer;
          color: #ffffff;
        }
        .lv-btn-action.is-mfr {
          background: #dc2626;
        }
        .lv-btn-action.is-handover {
          background: #16a34a;
        }
      `}</style>
    </div>
  );
}

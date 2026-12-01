import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/router";
import { authedFetch } from "../lib/auth";
import { useKapmetaSocket } from "../lib/useKapmetaSocket";
import {
  downloadCsv,
  formatDateTime,
  humanizeCode,
  minorToMajor,
} from "./orders-shared";
import SimulateAggregatorModal from "./SimulateAggregatorModal";

export interface OnlineOrderRow {
  id: string;
  orderNo: string;
  orderNumber: string;
  externalOrderId: string | null;
  outletName: string | null;
  channel: string | null;
  orderType: string;
  tableNumber: string | null;
  riderName: string | null;
  riderPhone: string | null;
  customerName: string | null;
  customerPhone: string | null;
  otp: string | null;
  createdAt: string;
  receivedAt: string | null;
  acceptedAt: string | null;
  updatedAt: string | null;
  grandTotalMinor: string;
  status: string;
  elapsedMinutes: number;
}

export interface AggregatorOrdersViewProps {
  onViewOrder?: (orderId: string) => void;
}

type ChannelTab = "ALL" | "ZOMATO" | "SWIGGY";
type SortOrder = "LATEST" | "OLDEST" | "HIGHEST";

interface ChannelAccountStatus {
  channel: string;
  status: string;
  externalOutletId?: string;
}

const PAGE_SIZE = 20;

const STATUS_OPTIONS = [
  "PLACED",
  "CONFIRMED",
  "KOT_CREATED",
  "IN_PREPARATION",
  "READY",
  "OUT_FOR_DELIVERY",
  "HANDED_OVER",
  "COMPLETED",
  "CANCELLED",
];

const RECORD_TYPE_OPTIONS = ["DELIVERY", "PICKUP", "DINE_IN", "AGGREGATOR"];

function formatPlacedAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const mon = d.toLocaleString("en-US", { month: "short" });
  return `${hh}:${mm} | ${day} ${mon}`;
}

function getRowTone(status: string): "pending" | "cancelled" | "ready" | "dispatched" | "delivered" {
  const s = String(status || "").toUpperCase();
  if (s === "CANCELLED") return "cancelled";
  if (s === "READY") return "ready";
  if (s === "OUT_FOR_DELIVERY") return "dispatched";
  if (s === "COMPLETED" || s === "HANDED_OVER" || s === "SERVED") return "delivered";
  return "pending";
}

function getFoodReadyBadge(status: string): string | null {
  const s = String(status || "").toUpperCase();
  if (s === "READY" || s === "OUT_FOR_DELIVERY" || s === "HANDED_OVER" || s === "COMPLETED") {
    return "FoodReady In Time";
  }
  return null;
}

export default function AggregatorOrdersView({ onViewOrder }: AggregatorOrdersViewProps) {
  const router = useRouter();

  const [channelTab, setChannelTab] = useState<ChannelTab>("ALL");
  const [sortBy, setSortBy] = useState<SortOrder>("LATEST");
  const [showFilters, setShowFilters] = useState(false);
  const [draftRecordType, setDraftRecordType] = useState("");
  const [draftStatus, setDraftStatus] = useState("");
  const [draftOrderNo, setDraftOrderNo] = useState("");
  const [recordType, setRecordType] = useState("");
  const [status, setStatus] = useState("");
  const [orderNo, setOrderNo] = useState("");
  const [quickOrderQuery, setQuickOrderQuery] = useState("");

  const [orders, setOrders] = useState<OnlineOrderRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [isSimulateOpen, setIsSimulateOpen] = useState(false);
  const [channels, setChannels] = useState<ChannelAccountStatus[]>([]);
  const [activeStatusModalOrder, setActiveStatusModalOrder] = useState<OnlineOrderRow | null>(null);
  const [updatingOrderId, setUpdatingOrderId] = useState<string | null>(null);

  const loadChannels = useCallback(async () => {
    try {
      const res = await authedFetch("/integration/integrations/channels");
      if (res.ok) {
        const data = await res.json();
        setChannels(Array.isArray(data) ? data : data.channels || []);
      }
    } catch {
      // Ignore if integrations module is unavailable
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      qs.set("channel", channelTab);
      qs.set("page", String(page));
      qs.set("limit", String(PAGE_SIZE));
      if (status) qs.set("status", status);
      if (orderNo.trim()) qs.set("orderNo", orderNo.trim());

      const res = await authedFetch(`/orders/online?${qs.toString()}`);
      if (!res.ok) throw new Error("Failed to load online orders");
      const data = await res.json();
      setOrders(data.orders || []);
      setTotal(Number(data.total || 0));
    } catch (err) {
      console.error(err);
      setError("Could not reach the online order feed.");
    } finally {
      setLoading(false);
    }
  }, [channelTab, page, status, orderNo]);

  useEffect(() => {
    load();
    loadChannels();
    const id = setInterval(load, 15000);
    return () => clearInterval(id);
  }, [load, loadChannels]);

  useKapmetaSocket(
    (payload) => {
      if (
        payload?.topic === "order.created" ||
        payload?.topic === "order.updated" ||
        payload?.topic === "kot.created" ||
        payload?.topic === "kot.updated"
      ) {
        load();
      }
    },
    true,
    "cashier"
  );

  const swiggyConnected = channels.some(
    (c) => c.channel?.toUpperCase() === "SWIGGY" && c.status?.toUpperCase() === "CONNECTED"
  );
  const zomatoConnected = channels.some(
    (c) => c.channel?.toUpperCase() === "ZOMATO" && c.status?.toUpperCase() === "CONNECTED"
  );

  const visibleOrders = useMemo(() => {
    const base = recordType
      ? orders.filter((o) => String(o.orderType || "").toUpperCase() === recordType)
      : orders;
    const sorted = [...base];
    if (sortBy === "OLDEST") {
      sorted.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
    } else if (sortBy === "HIGHEST") {
      sorted.sort((a, b) => Number(b.grandTotalMinor || 0) - Number(a.grandTotalMinor || 0));
    } else {
      sorted.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    }
    return sorted;
  }, [orders, recordType, sortBy]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3500);
  };

  const transitionOrderStatus = async (ord: OnlineOrderRow, toStatus: string) => {
    setUpdatingOrderId(ord.id);
    try {
      if (toStatus === "READY") {
        const kotRes = await authedFetch(`/kitchen/kot?orderNumber=${encodeURIComponent(ord.orderNumber)}`);
        if (kotRes.ok) {
          const kots = await kotRes.json();
          for (const k of Array.isArray(kots) ? kots : []) {
            if (k.orderId === ord.id && k.status !== "SERVED" && k.status !== "CANCELLED") {
              await authedFetch(`/kitchen/kot/${k.id}/status`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ toStatus: "READY" }),
              });
            }
          }
        }
      }
      const res = await authedFetch(`/orders/${ord.id}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ toStatus }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Failed to update status to ${toStatus}`);
      }
      showToast(`Order #${ord.externalOrderId || ord.orderNumber} updated to ${humanizeCode(toStatus)}`);
      setActiveStatusModalOrder(null);
      await load();
    } catch (e: any) {
      alert(e.message || "Status update failed");
    } finally {
      setUpdatingOrderId(null);
    }
  };

  const handleQuickFoodReady = async () => {
    const q = quickOrderQuery.trim().toLowerCase();
    if (!q) {
      alert("Please enter an Order No. or External ID to mark Food Ready.");
      return;
    }
    const target = orders.find(
      (o) =>
        String(o.orderNumber || "").toLowerCase().includes(q) ||
        String(o.externalOrderId || "").toLowerCase().includes(q) ||
        String(o.orderNo || "").toLowerCase().includes(q)
    );
    if (!target) {
      alert(`No online order found matching "${quickOrderQuery}".`);
      return;
    }
    await transitionOrderStatus(target, "READY");
    setQuickOrderQuery("");
  };

  const apply = () => {
    setRecordType(draftRecordType);
    setStatus(draftStatus);
    setOrderNo(draftOrderNo);
    setPage(1);
  };

  const showAll = () => {
    setDraftRecordType("");
    setDraftStatus("");
    setDraftOrderNo("");
    setRecordType("");
    setStatus("");
    setOrderNo("");
    setChannelTab("ALL");
    setPage(1);
  };

  const exportReport = () => {
    downloadCsv(
      `online-orders-${channelTab.toLowerCase()}-page${page}.csv`,
      [
        "Order No.",
        "External Order Id",
        "Outlet",
        "Order From",
        "Order Type",
        "Rider Name",
        "Rider Phone",
        "Customer Name",
        "Customer Phone",
        "OTP",
        "Created",
        "Total",
        "Status",
      ],
      visibleOrders.map((o) => [
        o.orderNo,
        o.externalOrderId || "",
        o.outletName || "",
        o.channel || "",
        humanizeCode(o.orderType),
        o.riderName || "",
        o.riderPhone || "",
        o.customerName || "",
        o.customerPhone || "",
        o.otp || "",
        formatDateTime(o.createdAt),
        minorToMajor(o.grandTotalMinor).toFixed(2),
        o.status,
      ])
    );
  };

  const openOrder = (id: string) => {
    if (onViewOrder) onViewOrder(id);
    else router.push(`/pending-order-detail?orderId=${id}`);
  };

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="on-root">
      {/* Row 1: Channel Tabs (All | Zomato | Swiggy) + Connect IDs & Test */}
      <div className="on-channel-bar">
        <div className="on-tabs">
          <button
            type="button"
            className={`on-tab ${channelTab === "ALL" ? "is-active" : ""}`}
            onClick={() => {
              setChannelTab("ALL");
              setPage(1);
            }}
          >
            <span className="on-tab-ico">⊞</span>
            <span>All</span>
          </button>
          <button
            type="button"
            className={`on-tab ${channelTab === "ZOMATO" ? "is-active" : ""}`}
            onClick={() => {
              setChannelTab("ZOMATO");
              setPage(1);
            }}
          >
            <span className="on-brand-box zomato">zomato</span>
            <span>Zomato</span>
          </button>
          <button
            type="button"
            className={`on-tab ${channelTab === "SWIGGY" ? "is-active" : ""}`}
            onClick={() => {
              setChannelTab("SWIGGY");
              setPage(1);
            }}
          >
            <span className="on-brand-box swiggy">S</span>
            <span>Swiggy</span>
          </button>
        </div>

        <div className="on-integrations-strip">
          <button
            type="button"
            className="on-connect-btn"
            onClick={() => router.push("/integrations")}
            title="Configure Swiggy & Zomato Restaurant IDs and Webhook Keys"
          >
            <span>🔗</span>
            <span>
              {swiggyConnected || zomatoConnected
                ? `IDs: ${swiggyConnected ? "Swiggy ✓" : "Swiggy ○"} | ${zomatoConnected ? "Zomato ✓" : "Zomato ○"}`
                : "Connect Swiggy / Zomato ID"}
            </span>
          </button>
          <button
            type="button"
            id="btn-simulate-order"
            className="on-sim-btn"
            onClick={() => setIsSimulateOpen(true)}
          >
            ⚡ Simulate Order
          </button>
        </div>
      </div>

      {/* Row 2: Search Toggle, Sort By, Enter order no. + Food Ready */}
      <div className="on-toolbar">
        <div className="on-toolbar-left">
          <button
            type="button"
            className={`on-search-toggle ${showFilters ? "is-open" : ""}`}
            onClick={() => setShowFilters((v) => !v)}
          >
            🔍 Search {showFilters ? "▴" : "▾"}
          </button>
        </div>

        <div className="on-toolbar-right">
          <label className="on-sort-label">
            <span>Sort By</span>
            <select
              className="on-sort-select"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortOrder)}
            >
              <option value="LATEST">Latest Date</option>
              <option value="OLDEST">Oldest Date</option>
              <option value="HIGHEST">Highest Amount</option>
            </select>
          </label>

          <div className="on-quick-fr">
            <input
              type="text"
              className="on-fr-input"
              placeholder="Enter order no."
              value={quickOrderQuery}
              onChange={(e) => setQuickOrderQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleQuickFoodReady();
              }}
            />
            <button type="button" className="on-fr-btn" onClick={handleQuickFoodReady}>
              Food Ready
            </button>
          </div>
        </div>
      </div>

      {/* Collapsible Filter Drawer */}
      {showFilters && (
        <div className="on-filter-drawer">
          <select
            className="on-filter-ctrl"
            value={draftRecordType}
            onChange={(e) => setDraftRecordType(e.target.value)}
          >
            <option value="">All Record Types</option>
            {RECORD_TYPE_OPTIONS.map((t) => (
              <option key={t} value={t}>
                {humanizeCode(t)}
              </option>
            ))}
          </select>
          <select
            className="on-filter-ctrl"
            value={draftStatus}
            onChange={(e) => setDraftStatus(e.target.value)}
          >
            <option value="">All Status</option>
            {STATUS_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {humanizeCode(s)}
              </option>
            ))}
          </select>
          <input
            type="text"
            className="on-filter-ctrl"
            placeholder="Filter Order No..."
            value={draftOrderNo}
            onChange={(e) => setDraftOrderNo(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") apply();
            }}
          />
          <button type="button" className="on-btn-apply" onClick={apply}>
            Apply
          </button>
          <button type="button" className="on-btn-ghost" onClick={showAll}>
            Show All
          </button>
          <button type="button" className="on-btn-ghost" onClick={exportReport}>
            Export CSV
          </button>
        </div>
      )}

      {/* Row 3: Status Color Legend */}
      <div className="on-legend">
        <span><i className="dot pending" /> Pending</span>
        <span><i className="dot cancelled" /> Cancelled</span>
        <span><i className="dot ready" /> Food Is Ready</span>
        <span><i className="dot dispatched" /> Dispatched</span>
        <span><i className="dot delivered" /> Delivered / Finished</span>
        <span><i className="dot kot" /> KOT or BILL Created</span>
      </div>

      {toast && <div className="on-toast">{toast}</div>}
      {error && <div className="on-error">{error}</div>}

      {/* Row Cards List */}
      <div className="on-list-wrap">
        {loading && orders.length === 0 ? (
          <div className="on-empty">Loading online orders…</div>
        ) : visibleOrders.length === 0 ? (
          <div className="on-empty">
            <div>No Swiggy or Zomato orders found yet.</div>
            <div style={{ marginTop: 8, fontSize: "0.82rem", color: "#64748b" }}>
              Once you add your Swiggy / Zomato Restaurant ID in{" "}
              <button type="button" className="on-link-inline" onClick={() => router.push("/integrations")}>
                Connect Delivery Apps
              </button>
              , live aggregator orders will stream here automatically.
            </div>
          </div>
        ) : (
          <div className="on-rows">
            {visibleOrders.map((o) => {
              const chUpper = String(o.channel || "").toUpperCase();
              const isZomato = chUpper === "ZOMATO" || String(o.orderNumber).toUpperCase().startsWith("ZOMATO-");
              const tone = getRowTone(o.status);
              const readyBadge = getFoodReadyBadge(o.status);

              return (
                <div key={o.id} className="on-row-card">
                  {/* Col 1: Brand + Order ID */}
                  <div className="on-col-brand">
                    <div className="on-badges-top">
                      <span className="on-type-pill">{humanizeCode(o.orderType || "Delivery")}</span>
                      {readyBadge && <span className="on-ready-pill">{readyBadge}</span>}
                    </div>
                    <div className="on-brand-main">
                      <div className={`on-logo-sq ${isZomato ? "zomato" : "swiggy"}`}>
                        {isZomato ? "zomato" : "Swiggy"}
                      </div>
                      <div>
                        <div className="on-ext-id">{o.externalOrderId || o.orderNumber}</div>
                        <div className="on-outlet-sub">
                          {isZomato ? "Zomato" : "Swiggy"} | {o.outletName || "Outlet"}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Col 2: Placed Time, Customer, Bill No, OTP */}
                  <div className="on-col-customer">
                    <div className="on-placed">Placed at: {formatPlacedAt(o.createdAt)}</div>
                    <div className="on-cust-name">{o.customerName || "Guest Customer"}</div>
                    {o.customerPhone && (
                      <a href={`tel:${o.customerPhone}`} className="on-call-cust">
                        📞 Call Customer
                      </a>
                    )}
                    <div className="on-meta-pills">
                      <span className="on-bill-pill">Bill No: {o.orderNumber}</span>
                      {o.otp && <span className="on-otp-pill">OTP: {o.otp}</span>}
                      <span className="on-inst-pill">Instruction</span>
                    </div>
                  </div>

                  {/* Col 3: Total & Online */}
                  <div className="on-col-total">
                    <div className="on-total-lbl">Total(₹)</div>
                    <div className="on-total-val">{minorToMajor(o.grandTotalMinor).toFixed(2)}</div>
                    <div className="on-pay-lbl">Online</div>
                  </div>

                  {/* Col 4: Tinted Action Matrix */}
                  <div className={`on-col-actions tone-${tone}`}>
                    <button type="button" className="on-act-btn" onClick={() => openOrder(o.id)}>
                      👁️ View Details
                    </button>
                    <button
                      type="button"
                      className="on-act-btn"
                      onClick={() => router.push("/integrations")}
                    >
                      💬 Chat Support
                    </button>
                    <button
                      type="button"
                      className="on-act-btn"
                      onClick={() => setActiveStatusModalOrder(o)}
                    >
                      🚚 Delivery Status
                    </button>
                    <button
                      type="button"
                      className="on-act-btn"
                      onClick={() => setActiveStatusModalOrder(o)}
                    >
                      ⚙️ More Actions ▾
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Pagination Footer */}
      {total > PAGE_SIZE && (
        <div className="on-pager">
          <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            Prev
          </button>
          <span>
            Page {page} of {pageCount} ({total} orders)
          </span>
          <button type="button" disabled={page >= pageCount} onClick={() => setPage((p) => p + 1)}>
            Next
          </button>
        </div>
      )}

      {/* Delivery Status / More Actions Modal */}
      {activeStatusModalOrder && (
        <div className="on-modal-backdrop" onClick={() => setActiveStatusModalOrder(null)}>
          <div className="on-modal-card" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ margin: "0 0 8px", fontSize: "1rem" }}>
              Order #{activeStatusModalOrder.externalOrderId || activeStatusModalOrder.orderNumber}
            </h3>
            <div style={{ fontSize: "0.82rem", color: "#475569", marginBottom: 12 }}>
              <div>Current Status: <strong>{humanizeCode(activeStatusModalOrder.status)}</strong></div>
              <div>Rider: <strong>{activeStatusModalOrder.riderName || "Not assigned yet"}</strong> {activeStatusModalOrder.riderPhone ? `(${activeStatusModalOrder.riderPhone})` : ""}</div>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              {[
                { status: "READY", label: "✅ Mark Food Ready" },
                { status: "OUT_FOR_DELIVERY", label: "🛵 Dispatched" },
                { status: "HANDED_OVER", label: "🤝 Handed Over" },
                { status: "COMPLETED", label: "🎉 Delivered / Finished" },
              ].map((opt) => (
                <button
                  key={opt.status}
                  type="button"
                  disabled={updatingOrderId === activeStatusModalOrder.id}
                  className="on-modal-action"
                  onClick={() => transitionOrderStatus(activeStatusModalOrder, opt.status)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="on-modal-close"
              onClick={() => setActiveStatusModalOrder(null)}
            >
              Close
            </button>
          </div>
        </div>
      )}

      <SimulateAggregatorModal
        isOpen={isSimulateOpen}
        onClose={() => setIsSimulateOpen(false)}
        onOrderCreated={() => {
          load();
        }}
      />

      <style jsx>{`
        .on-root {
          display: flex;
          flex-direction: column;
          height: 100%;
          width: 100%;
          background: #ffffff;
          color: #0f172a;
          font-family: "Segoe UI", Arial, sans-serif;
          overflow: hidden;
        }
        .on-channel-bar {
          display: flex;
          justify-content: space-between;
          align-items: center;
          border-bottom: 1px solid #e2e8f0;
          padding: 0 16px;
          background: #ffffff;
          gap: 12px;
          flex-wrap: wrap;
        }
        .on-tabs {
          display: flex;
          align-items: stretch;
        }
        .on-tab {
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          min-width: 90px;
          padding: 10px 14px;
          border: none;
          border-bottom: 3px solid transparent;
          background: transparent;
          font-size: 0.8rem;
          font-weight: 700;
          color: #475569;
          cursor: pointer;
          gap: 4px;
        }
        .on-tab.is-active {
          background: #fff1f2;
          color: #b91c1c;
          border-bottom-color: #dc2626;
        }
        .on-tab-ico {
          font-size: 1.1rem;
        }
        .on-brand-box {
          padding: 2px 6px;
          border-radius: 5px;
          color: #ffffff;
          font-size: 0.68rem;
          font-weight: 900;
        }
        .on-brand-box.zomato {
          background: #e23744;
        }
        .on-brand-box.swiggy {
          background: #fc8019;
        }
        .on-integrations-strip {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 8px 0;
        }
        .on-connect-btn {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          border: 1px solid #cbd5e1;
          background: #f8fafc;
          color: #0f172a;
          border-radius: 6px;
          padding: 6px 12px;
          font-size: 0.78rem;
          font-weight: 700;
          cursor: pointer;
        }
        .on-sim-btn {
          border: none;
          background: linear-gradient(135deg, #fc8019 0%, #e23744 100%);
          color: #ffffff;
          border-radius: 6px;
          padding: 6px 12px;
          font-size: 0.78rem;
          font-weight: 700;
          cursor: pointer;
        }
        .on-toolbar {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 10px 16px;
          gap: 12px;
          flex-wrap: wrap;
        }
        .on-search-toggle {
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #334155;
          border-radius: 6px;
          padding: 6px 12px;
          font-size: 0.82rem;
          font-weight: 700;
          cursor: pointer;
        }
        .on-toolbar-right {
          display: flex;
          align-items: center;
          gap: 10px;
          flex-wrap: wrap;
        }
        .on-sort-label {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          font-size: 0.8rem;
          color: #475569;
          font-weight: 600;
        }
        .on-sort-select {
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          padding: 6px 10px;
          font-size: 0.8rem;
          background: #ffffff;
        }
        .on-quick-fr {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .on-fr-input {
          width: 155px;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          padding: 6px 10px;
          font-size: 0.8rem;
        }
        .on-fr-btn {
          border: none;
          background: #b91c1c;
          color: #ffffff;
          border-radius: 6px;
          padding: 7px 14px;
          font-size: 0.8rem;
          font-weight: 800;
          cursor: pointer;
        }
        .on-filter-drawer {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 8px 16px;
          background: #f8fafc;
          border-top: 1px solid #e2e8f0;
          border-bottom: 1px solid #e2e8f0;
          flex-wrap: wrap;
        }
        .on-filter-ctrl {
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          padding: 5px 10px;
          font-size: 0.8rem;
          background: #ffffff;
        }
        .on-btn-apply {
          border: none;
          background: #2563eb;
          color: #ffffff;
          border-radius: 6px;
          padding: 6px 12px;
          font-size: 0.78rem;
          font-weight: 700;
          cursor: pointer;
        }
        .on-btn-ghost {
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #334155;
          border-radius: 6px;
          padding: 5px 10px;
          font-size: 0.78rem;
          font-weight: 700;
          cursor: pointer;
        }
        .on-legend {
          display: flex;
          justify-content: flex-end;
          align-items: center;
          gap: 14px;
          padding: 4px 16px 8px;
          font-size: 0.75rem;
          color: #334155;
          flex-wrap: wrap;
        }
        .on-legend span {
          display: inline-flex;
          align-items: center;
          gap: 5px;
        }
        .dot {
          width: 10px;
          height: 10px;
          border-radius: 50%;
          display: inline-block;
        }
        .dot.pending { background: #67e8f9; }
        .dot.cancelled { background: #fb7185; }
        .dot.ready { background: #a5f3fc; }
        .dot.dispatched { background: #fde68a; }
        .dot.delivered { background: #86efac; }
        .dot.kot { border: 1px solid #cbd5e1; background: #ffffff; }
        .on-toast {
          margin: 0 16px 8px;
          padding: 8px 12px;
          border-radius: 6px;
          background: #dcfce7;
          color: #166534;
          font-size: 0.82rem;
          font-weight: 700;
        }
        .on-error {
          margin: 0 16px 8px;
          padding: 8px 12px;
          border-radius: 6px;
          background: #fee2e2;
          color: #991b1b;
          font-size: 0.82rem;
          font-weight: 700;
        }
        .on-list-wrap {
          flex: 1;
          overflow-y: auto;
          padding: 4px 16px 20px;
        }
        .on-empty {
          padding: 44px 20px;
          text-align: center;
          background: #f8fafc;
          border: 1px dashed #cbd5e1;
          border-radius: 10px;
          color: #334155;
        }
        .on-link-inline {
          border: none;
          background: transparent;
          color: #2563eb;
          font-weight: 700;
          text-decoration: underline;
          cursor: pointer;
        }
        .on-rows {
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .on-row-card {
          display: grid;
          grid-template-columns: minmax(220px, 1.3fr) minmax(240px, 1.5fr) 110px minmax(280px, 1.4fr);
          border: 1px solid #e2e8f0;
          border-radius: 8px;
          background: #ffffff;
          overflow: hidden;
          box-shadow: 0 1px 4px rgba(15, 23, 42, 0.05);
        }
        @media (max-width: 980px) {
          .on-row-card {
            grid-template-columns: 1fr;
          }
        }
        .on-col-brand,
        .on-col-customer,
        .on-col-total {
          padding: 12px 14px;
          display: flex;
          flex-direction: column;
          justify-content: center;
        }
        .on-badges-top {
          display: flex;
          align-items: center;
          gap: 6px;
          margin-bottom: 8px;
        }
        .on-type-pill {
          border: 1px solid #cbd5e1;
          border-radius: 4px;
          padding: 1px 7px;
          font-size: 0.72rem;
          font-weight: 600;
          color: #334155;
        }
        .on-ready-pill {
          background: #16a34a;
          color: #ffffff;
          border-radius: 4px;
          padding: 1px 7px;
          font-size: 0.72rem;
          font-weight: 700;
        }
        .on-brand-main {
          display: flex;
          align-items: center;
          gap: 10px;
        }
        .on-logo-sq {
          width: 44px;
          height: 44px;
          border-radius: 8px;
          color: #ffffff;
          font-weight: 900;
          font-size: 0.68rem;
          display: flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
        }
        .on-logo-sq.zomato { background: #e23744; }
        .on-logo-sq.swiggy { background: #fc8019; }
        .on-ext-id {
          font-size: 0.95rem;
          font-weight: 800;
          color: #0f172a;
        }
        .on-outlet-sub {
          font-size: 0.75rem;
          color: #64748b;
          margin-top: 2px;
        }
        .on-placed {
          font-size: 0.74rem;
          color: #64748b;
        }
        .on-cust-name {
          font-size: 0.88rem;
          font-weight: 700;
          margin: 3px 0;
        }
        .on-call-cust {
          color: #0f172a;
          text-decoration: none;
          font-size: 0.78rem;
          font-weight: 600;
          margin-bottom: 6px;
        }
        .on-meta-pills {
          display: flex;
          align-items: center;
          gap: 6px;
          flex-wrap: wrap;
        }
        .on-bill-pill,
        .on-otp-pill {
          background: #eff6ff;
          color: #2563eb;
          border-radius: 4px;
          padding: 2px 7px;
          font-size: 0.72rem;
          font-weight: 700;
        }
        .on-inst-pill {
          background: #fef2f2;
          color: #b91c1c;
          border-radius: 4px;
          padding: 2px 7px;
          font-size: 0.72rem;
          font-weight: 700;
        }
        .on-col-total {
          align-items: flex-end;
          text-align: right;
        }
        .on-total-lbl {
          font-size: 0.75rem;
          color: #64748b;
        }
        .on-total-val {
          font-size: 1rem;
          font-weight: 900;
          margin: 2px 0;
        }
        .on-pay-lbl {
          font-size: 0.76rem;
          color: #475569;
        }
        .on-col-actions {
          padding: 12px;
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 8px;
          align-content: center;
          background: #f8fafc;
        }
        .on-col-actions.tone-dispatched {
          background: #fde68a;
        }
        .on-col-actions.tone-delivered {
          background: #6ee7b7;
        }
        .on-col-actions.tone-ready {
          background: #bae6fd;
        }
        .on-col-actions.tone-cancelled {
          background: #fecaca;
        }
        .on-act-btn {
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #0f172a;
          border-radius: 6px;
          padding: 7px 10px;
          font-size: 0.76rem;
          font-weight: 700;
          cursor: pointer;
          white-space: nowrap;
        }
        .on-pager {
          display: flex;
          justify-content: center;
          align-items: center;
          gap: 12px;
          padding: 8px 16px;
          border-top: 1px solid #e2e8f0;
          font-size: 0.8rem;
        }
        .on-pager button {
          border: 1px solid #cbd5e1;
          background: #ffffff;
          border-radius: 6px;
          padding: 4px 10px;
          cursor: pointer;
        }
        .on-modal-backdrop {
          position: fixed;
          inset: 0;
          background: rgba(15, 23, 42, 0.55);
          display: flex;
          align-items: center;
          justify-content: center;
          z-index: 9999;
          padding: 16px;
        }
        .on-modal-card {
          background: #ffffff;
          border-radius: 10px;
          padding: 18px;
          width: 100%;
          max-width: 380px;
          box-shadow: 0 20px 40px rgba(0, 0, 0, 0.25);
        }
        .on-modal-action {
          border: 1px solid #cbd5e1;
          background: #f8fafc;
          border-radius: 6px;
          padding: 9px 10px;
          font-size: 0.8rem;
          font-weight: 700;
          cursor: pointer;
        }
        .on-modal-close {
          margin-top: 12px;
          width: 100%;
          border: none;
          background: #0f172a;
          color: #ffffff;
          border-radius: 6px;
          padding: 8px;
          font-weight: 700;
          cursor: pointer;
        }
      `}</style>
    </div>
  );
}

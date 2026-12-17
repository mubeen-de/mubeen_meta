import React, { useState, useEffect, useMemo } from "react";
import Link from "next/link";
import { useRouter } from "next/router";
import { authedFetch } from "../lib/auth";
import { posAudio } from "../lib/posAudio";
import { printThermalKot } from "../lib/posPrint";

export interface KotItemLine {
  id: string;
  name: string;
  quantity: number;
  notes?: string | null;
  seatNumber?: number | null;
}

export interface KotCardData {
  id: string;
  kotNo: string | number;
  orderType: "PICK_UP" | "DELIVERY" | "DINE_IN" | "SWIGGY" | "ZOMATO" | "TAKEAWAY";
  orderTypeDisplay?: string;
  orderTag?: string; // e.g. 'b18', 'b14', 'b3', 'A1'
  tabletName?: string | null;
  terminalNumber?: string | null;
  initialElapsedSeconds: number; // For MM:SS timer
  biller: string;
  items: KotItemLine[];
  status: "QUEUED" | "PREPARING" | "READY" | "SERVED" | "CANCELLED";
  createdAt?: string;
  servedAt?: string | null;
  updatedAt?: string | null;
}

export interface KapMetaKotViewProps {
  initialTickets?: KotCardData[];
  incomingAlert?: string | null;
  onMarkFoodReady?: (kotId: string) => void;
  onUpdateStatus?: (kotId: string, toStatus: "PREPARING" | "READY" | "SERVED") => void;
  onBackToPos?: () => void;
  // Switches to the historical KOT report table (/kitchen?view=list,
  // rendered by components/KotHistoryView.tsx). This board stays the live
  // KDS work surface; the list is a separate, filterable history screen.
  onOpenKotList?: () => void;
  onFullscreenChange?: (isFullscreen: boolean) => void;
}

// Clean empty reference set - live tickets are provisioned from PostgreSQL kot_tickets
export const REFERENCE_KOT_TICKETS: KotCardData[] = [];

export const KITCHEN_DEPARTMENTS = [
  { id: "all", name: "All Kitchen Stations", tvLabel: "Master Screen (All)", code: "ALL", icon: "🌐" },
  { id: "chinese", name: "Chinese Kitchen", tvLabel: "TV 1: Chinese", code: "CHINESE", icon: "🥢" },
  { id: "cafe", name: "Continental & Cafe", tvLabel: "TV 2: Continental & Cafe", code: "CONTINENTAL_CAFE", icon: "☕" },
  { id: "indian", name: "Dosa Dep", tvLabel: "TV 3: Dosa Dep", code: "INDIAN_MAIN", icon: "🥘" },
  { id: "south", name: "South Indian & Pantry", tvLabel: "TV 4: South Indian & Pantry", code: "SOUTH_INDIAN", icon: "🥞" },
];

// Kitchen Audio Chime Helper
function playKitchenReadyChime() {
  try {
    const AudioContextClass =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return;
    const ctx = new AudioContextClass();
    [523.25, 659.25, 783.99].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.12, ctx.currentTime + i * 0.1);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.1 + 0.18);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.1);
      osc.stop(ctx.currentTime + i * 0.1 + 0.19);
    });
  } catch {
    // Graceful fallback
  }
}

export default function KapMetaKotView({
  initialTickets = [],
  incomingAlert = null,
  onMarkFoodReady,
  onUpdateStatus,
  onBackToPos,
  onOpenKotList,
  onFullscreenChange,
}: KapMetaKotViewProps) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<"ORDER_VIEW" | "KOT_VIEW">("KOT_VIEW");
  const [viewStyle, setViewStyle] = useState<"NEW" | "OLD">("OLD");
  const [tickets, setTickets] = useState<KotCardData[]>(initialTickets);
  const [elapsedMap, setElapsedMap] = useState<Record<string, number>>(() => {
    const map: Record<string, number> = {};
    initialTickets.forEach((t) => {
      map[t.id] = t.initialElapsedSeconds;
    });
    return map;
  });

  // Restore saved viewStyle preference (New View vs Old View)
  useEffect(() => {
    try {
      const saved = localStorage.getItem("kapmeta_kot_view_style");
      if (saved === "NEW" || saved === "OLD") {
        setViewStyle(saved);
      }
    } catch {
      // Graceful fallback for SSR/storage disabled
    }
  }, []);

  const handleViewStyleChange = (style: "NEW" | "OLD") => {
    setViewStyle(style);
    try {
      localStorage.setItem("kapmeta_kot_view_style", style);
    } catch {
      // ignore
    }
  };

  // Search & Filter state
  const [quickSearchText, setQuickSearchText] = useState("");
  const [channelFilter, setChannelFilter] = useState<string>("ALL");
  const [showFilterDropdown, setShowFilterDropdown] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(true);

  useEffect(() => {
    if (!incomingAlert) return;
    const cleanText = incomingAlert.replace(/\s*\(\d{10,}\)\s*$/, "");
    setToastMessage(cleanText);
    const t = setTimeout(() => setToastMessage(null), 4000);
    return () => clearTimeout(t);
  }, [incomingAlert]);

  // Change Category / TV Failover Modal state
  const [showCategoryTvModal, setShowCategoryTvModal] = useState(false);
  const [kotStations, setKotStations] = useState<Array<{ id: string; name: string }>>([]);
  const [kotCategories, setKotCategories] = useState<Array<{ id: string; name: string; stationId?: string | null; station_id?: string | null }>>([]);
  const [loadingCategoryTv, setLoadingCategoryTv] = useState(false);
  const [savingCategoryTv, setSavingCategoryTv] = useState(false);
  const [failoverFromStation, setFailoverFromStation] = useState<string>("");
  const [failoverToStation, setFailoverToStation] = useState<string>("");
  const [selectedScreenKeys, setSelectedScreenKeys] = useState<string[]>([]);

  const normalizeStationToken = (rawToken: string): string => {
    const t = rawToken.trim().toLowerCase();
    if (!t || t === "all") return "all";
    if (t.includes("chin")) return "chinese";
    if (t.includes("cafe") || t.includes("contin")) return "cafe";
    if (t.includes("dosa") || t.includes("ind") || t.includes("tand")) return "indian";
    if (t.includes("south") || t.includes("pant")) return "south";
    return t;
  };

  // Determine active department(s) from query param (supports comma-separated e.g. station=south,indian)
  const rawStation = (router.query.station || router.query.stationId || "").toString().toLowerCase();
  const activeStationKeys = useMemo(() => {
    if (!rawStation || rawStation === "all") return ["all"];
    const parts = rawStation
      .split(",")
      .map(normalizeStationToken)
      .filter((k) => Boolean(k) && k !== "all");
    return parts.length > 0 ? Array.from(new Set(parts)) : ["all"];
  }, [rawStation]);

  const handleSelectDepartment = (deptId: string) => {
    const nextQuery = { ...router.query };
    if (deptId === "all") {
      delete nextQuery.station;
      delete nextQuery.stationId;
      router.push({ pathname: router.pathname, query: nextQuery });
    } else {
      nextQuery.station = deptId;
      router.push({ pathname: router.pathname, query: nextQuery });
    }
  };

  const handleApplyScreenCategories = (keys: string[]) => {
    const clean = keys.filter((k) => k && k !== "all");
    const nextQuery = { ...router.query };
    if (clean.length === 0 || clean.length >= 4) {
      delete nextQuery.station;
      delete nextQuery.stationId;
    } else {
      nextQuery.station = clean.join(",");
    }
    router.push({ pathname: router.pathname, query: nextQuery });
    setShowCategoryTvModal(false);
  };

  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const onFsChange = () => {
      const active = Boolean(document.fullscreenElement);
      setIsFullscreen(active);
      onFullscreenChange?.(active);
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, [onFullscreenChange]);

  const toggleFullscreen = () => {
    const next = !isFullscreen;
    setIsFullscreen(next);
    onFullscreenChange?.(next);
    try {
      if (next && !document.fullscreenElement) {
        document.documentElement.requestFullscreen?.().catch(() => { });
      } else if (!next && document.fullscreenElement) {
        document.exitFullscreen?.().catch(() => { });
      }
    } catch { }
  };

  const openCategoryTvModal = async () => {
    const preselected = activeStationKeys.includes("all")
      ? ["chinese", "cafe", "indian", "south"]
      : activeStationKeys;
    setSelectedScreenKeys(preselected);
    setShowCategoryTvModal(true);
    setLoadingCategoryTv(true);
    try {
      const [stRes, catRes] = await Promise.all([
        authedFetch("/menu/stations"),
        authedFetch("/menu/categories"),
      ]);
      if (stRes.ok) {
        const stData = await stRes.json();
        const stList = Array.isArray(stData) ? stData : [];
        setKotStations(stList);
        if (stList.length >= 2) {
          setFailoverFromStation((prev) => prev || stList[0].id);
          setFailoverToStation((prev) => prev || stList[1].id);
        } else if (stList.length === 1) {
          setFailoverFromStation((prev) => prev || stList[0].id);
          setFailoverToStation((prev) => prev || stList[0].id);
        }
      }
      if (catRes.ok) {
        const catData = await catRes.json();
        setKotCategories(Array.isArray(catData) ? catData : []);
      }
    } catch {
      // ignore
    } finally {
      setLoadingCategoryTv(false);
    }
  };

  const handleRerouteCategoryToTv = async (categoryId: string, toStationId: string) => {
    if (!toStationId) return;
    setSavingCategoryTv(true);
    try {
      const res = await authedFetch("/kitchen/stations/reroute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ categoryId, toStation: toStationId, moveActiveTickets: true }),
      });
      if (res.ok) {
        setKotCategories((prev) =>
          prev.map((c) => (c.id === categoryId ? { ...c, station_id: toStationId, stationId: toStationId } : c))
        );
        const stName = kotStations.find((s) => s.id === toStationId)?.name || "working TV";
        setToastMessage(`✅ Category moved to ${stName}!`);
        setTimeout(() => setToastMessage(null), 3000);
      }
    } finally {
      setSavingCategoryTv(false);
    }
  };

  const handleFailoverStation = async () => {
    if (!failoverFromStation || !failoverToStation || failoverFromStation === failoverToStation) {
      alert("Select two different TV screens (Broken TV -> Working TV).");
      return;
    }
    setSavingCategoryTv(true);
    try {
      const res = await authedFetch("/kitchen/stations/reroute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fromStation: failoverFromStation,
          toStation: failoverToStation,
          moveActiveTickets: true,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setKotCategories((prev) =>
          prev.map((c) =>
            (c.station_id || c.stationId) === failoverFromStation
              ? { ...c, station_id: failoverToStation, stationId: failoverToStation }
              : c
          )
        );
        const toName = kotStations.find((s) => s.id === failoverToStation)?.name || "Working TV";
        setToastMessage(
          `✅ Moved ${data.movedCategories || 0} categories & ${data.movedTickets || 0} open KOTs to ${toName}`
        );
        setTimeout(() => setToastMessage(null), 4000);
      }
    } finally {
      setSavingCategoryTv(false);
    }
  };

  // Sync query params from router (e.g. from header search or QuickSearchModal)
  useEffect(() => {
    if (!router.isReady) return;
    const queryKot = router.query.kot || router.query.kotNo || router.query.kotId || router.query.search;
    if (queryKot && typeof queryKot === "string") {
      setQuickSearchText(queryKot);
    }
  }, [router.isReady, router.query]);

  // Sync state whenever parent tickets change (e.g. from live API fetch)
  useEffect(() => {
    setTickets(initialTickets);
    setElapsedMap((prev) => {
      const next = { ...prev };
      initialTickets.forEach((t) => {
        if (t.status === "SERVED" || t.status === "CANCELLED") {
          next[t.id] = t.initialElapsedSeconds;
        } else if (next[t.id] === undefined) {
          next[t.id] = t.initialElapsedSeconds;
        }
      });
      return next;
    });
  }, [initialTickets]);

  // Live Timer: tick every second ONLY for active tickets (stops when SERVED or CANCELLED)
  useEffect(() => {
    const timer = setInterval(() => {
      setElapsedMap((prev) => {
        const next = { ...prev };
        tickets.forEach((t) => {
          if (t.status !== "SERVED" && t.status !== "CANCELLED") {
            next[t.id] = (next[t.id] ?? t.initialElapsedSeconds ?? 0) + 1;
          }
        });
        return next;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [tickets]);

  // Format seconds to MM : SS (or HHH:MM)
  const formatTimer = (totalSeconds: number) => {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  };

  // Format ISO timestamp to readable 12-hour customer order time (e.g. 09:25 AM)
  const formatOrderTime = (isoString?: string) => {
    if (!isoString) return "";
    try {
      const d = new Date(isoString);
      if (isNaN(d.getTime())) return "";
      return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: true });
    } catch {
      return "";
    }
  };

  const handleStatusTransition = (
    ticketId: string,
    kotNo: string | number,
    toStatus: "PREPARING" | "READY" | "SERVED"
  ) => {
    if (toStatus === "READY") {
      playKitchenReadyChime();
    }
    setTickets((prev) =>
      prev.map((t) => (t.id === ticketId ? { ...t, status: toStatus } : t))
    );

    if (toStatus === "PREPARING") {
      setToastMessage(`👨‍🍳 KOT #${kotNo} started cooking (In Progress)!`);
    } else if (toStatus === "READY") {
      setToastMessage(`🔔 KOT #${kotNo} is Food Ready / Ready to Serve!`);
    } else if (toStatus === "SERVED") {
      setToastMessage(`🍽️ KOT #${kotNo} marked as Served!`);
    }
    setTimeout(() => setToastMessage(null), 3000);

    if (onUpdateStatus) {
      onUpdateStatus(ticketId, toStatus);
    } else if (onMarkFoodReady && toStatus === "READY") {
      onMarkFoodReady(ticketId);
    }
  };

  const handleFoodIsReady = (ticketId: string, kotNo: string | number) => {
    handleStatusTransition(ticketId, kotNo, "READY");
  };

  // Quick MFR (Mark Food Ready via Search Input)
  const handleQuickMfr = () => {
    const query = quickSearchText.trim();
    if (!query) {
      alert("Please enter a KOT or Order number to Mark Food Ready.");
      return;
    }

    const qLower = query.toLowerCase();
    const qClean = qLower.replace(/^(kot\s*#?\s*|#\s*)/i, "").trim();
    const qSuffix = qClean.replace(/^kot-/i, "").trim();

    const matched = tickets.find(
      (t) =>
        String(t.kotNo).toLowerCase() === qLower ||
        (qClean && String(t.kotNo).toLowerCase() === qClean) ||
        (qSuffix && String(t.kotNo).toLowerCase() === qSuffix) ||
        (t.orderTag && t.orderTag.toLowerCase() === qLower) ||
        t.id.toLowerCase() === qLower ||
        (qClean && t.id.toLowerCase() === qClean)
    );

    if (matched) {
      handleFoodIsReady(matched.id, matched.kotNo);
      setQuickSearchText("");
    } else {
      alert(`No active KOT found matching "${query}".`);
    }
  };

  const handlePrintKot = (card: KotCardData) => {
    authedFetch(`/kitchen/kot/${card.id}/print`, { method: "POST" }).catch(() => { });

    printThermalKot({
      ticketNumber: card.kotNo,
      orderType: card.orderTypeDisplay || card.orderType || "DINE IN",
      tableOrTag: card.orderTag || "Walk-In",
      stationOrCaptainLabel: "Station",
      stationOrCaptainValue: card.biller || "Kitchen",
      createdAt: card.createdAt,
      items: card.items.map((it) => ({
        name: it.name,
        quantity: it.quantity || 1,
        notes: it.notes,
        seatNumber: it.seatNumber,
      })),
    });
  };

  // Filtered tickets (hide SERVED/CANCELLED from live board unless searching by KOT/Order no., newest first)
  const filteredTickets = useMemo(() => {
    const qLower = quickSearchText.trim().toLowerCase();
    return tickets
      .filter((t) => {
        if (!qLower && (t.status === "SERVED" || t.status === "CANCELLED")) {
          return false;
        }
        const qClean = qLower.replace(/^(kot\s*#?\s*|#\s*)/i, "").trim();
        const qSuffix = qClean.replace(/^kot-/i, "").trim();

        const matchQuery =
          !qLower ||
          String(t.kotNo).toLowerCase().includes(qLower) ||
          (qClean && String(t.kotNo).toLowerCase().includes(qClean)) ||
          (qSuffix && qSuffix.length >= 2 && String(t.kotNo).toLowerCase().includes(qSuffix)) ||
          (t.id && (t.id.toLowerCase().includes(qClean) || t.id.toLowerCase().includes(qLower))) ||
          (t.orderTag && t.orderTag.toLowerCase().includes(qClean || qLower)) ||
          t.items.some((i) => i.name.toLowerCase().includes(qLower) || (qClean && i.name.toLowerCase().includes(qClean)));

        const tType = String(t.orderType || "").toUpperCase();
        const matchChannel =
          channelFilter === "ALL" ||
          tType === channelFilter ||
          (channelFilter === "PICK_UP" && (tType === "PICK_UP" || tType === "PICKUP" || tType === "TAKEAWAY")) ||
          (channelFilter === "DELIVERY" && (tType === "DELIVERY" || tType === "AGGREGATOR")) ||
          (channelFilter === "DINE_IN" && tType === "DINE_IN") ||
          (channelFilter === "SWIGGY" && tType === "SWIGGY") ||
          (channelFilter === "ZOMATO" && tType === "ZOMATO");

        return matchQuery && matchChannel;
      })
      .sort((a, b) => {
        const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return tb - ta;
      });
  }, [tickets, quickSearchText, channelFilter]);

  // Aggregate pending items across active tickets for modern KDS batch cooking tally
  const batchPrepSummary = useMemo(() => {
    const active = filteredTickets.filter(
      (t) => t.status === "QUEUED" || t.status === "PREPARING"
    );
    const tally: Record<string, number> = {};
    active.forEach((t) => {
      t.items.forEach((it) => {
        const name = it.name.trim();
        tally[name] = (tally[name] || 0) + (it.quantity || 1);
      });
    });
    return Object.entries(tally).sort((a, b) => b[1] - a[1]);
  }, [filteredTickets]);

  const handleBack = () => {
    if (onBackToPos) {
      onBackToPos();
    } else {
      router.push("/");
    }
  };

  return (
    <div className="kapmeta-kot-view-root">
      {/* Toast notification */}
      {toastMessage && (
        <div className="kot-toast-banner">
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Floating Exit Fullscreen button when in TV Fullscreen mode */}
      {isFullscreen && (
        <button
          type="button"
          onClick={toggleFullscreen}
          title="Exit TV Fullscreen"
          style={{
            position: "fixed",
            top: "10px",
            right: "10px",
            zIndex: 9999,
            background: "rgba(15, 23, 42, 0.85)",
            color: "#f8fafc",
            border: "1px solid #475569",
            borderRadius: "8px",
            padding: "6px 12px",
            fontSize: "12px",
            fontWeight: 700,
            cursor: "pointer",
            boxShadow: "0 4px 12px rgba(0,0,0,0.35)",
          }}
        >
          ✕ Exit Fullscreen
        </button>
      )}

      {/* Top Subheader, TV Screens Bar, Kiosk Banner & Filter Bar (hidden in TV Fullscreen) */}
      {!isFullscreen && (
        <>
          {/* Top Subheader: Tabs on Left, Switcher & Back on Right */}
          <div className="kot-top-navigation-bar">
            <div className="nav-tabs-left">
              {/* Unified Page Heading */}
              <h1 className="kot-page-title">KOT</h1>

              <div className="nav-tabs-group" role="tablist">
                <button
                  type="button"
                  className={`view-tab-btn ${activeTab === "ORDER_VIEW" ? "is-active" : ""}`}
                  onClick={() => {
                    setActiveTab("ORDER_VIEW");
                    router.push("/orders");
                  }}
                  title="Open Orders Register"
                >
                  <span className="tab-icon">📋</span>
                  <span className="tab-label">Order View</span>
                </button>

                <button
                  type="button"
                  className={`view-tab-btn ${activeTab === "KOT_VIEW" ? "is-active kot-active" : ""}`}
                  onClick={() => setActiveTab("KOT_VIEW")}
                  title="Open Live KOT Board"
                >
                  <span className="tab-icon kot-icon">🧾</span>
                  <span className="tab-label">Kot View</span>
                </button>

                {/* Historical KOT report table - /kitchen?view=list */}
                <button
                  type="button"
                  className="view-tab-btn"
                  onClick={() => {
                    if (onOpenKotList) onOpenKotList();
                    else router.push("/kitchen?view=list");
                  }}
                  title="Open the KOT history report"
                >
                  <span className="tab-icon">📑</span>
                  <span className="tab-label">Kot List</span>
                </button>
              </div>
            </div>

            <div className="nav-controls-right">
              {/* Audio Alert Toggle & Speaker Unlock */}
              <button
                type="button"
                onClick={() => {
                  const next = !soundEnabled;
                  setSoundEnabled(next);
                  posAudio.setEnabled(next);
                  if (next) {
                    posAudio.unlockAudio();
                    posAudio.playNewKotAlert();
                    setToastMessage("🔔 Kitchen KOT Sound Alerts Enabled!");
                    setTimeout(() => setToastMessage(null), 2500);
                  }
                }}
                style={{
                  background: soundEnabled ? "#dcfce7" : "#f1f5f9",
                  color: soundEnabled ? "#166534" : "#64748b",
                  border: soundEnabled ? "1px solid #86efac" : "1px solid #cbd5e1",
                  borderRadius: "6px",
                  padding: "4px 10px",
                  fontSize: "11px",
                  fontWeight: 700,
                  cursor: "pointer",
                }}
                title="Toggle & test audio alert when new orders arrive in KOT"
              >
                {soundEnabled ? "🔔 Sound ON" : "🔕 Sound OFF"}
              </button>

              {/* New View | Old View Segmented Switcher */}
              <div className="view-mode-segmented-pill">
                <button
                  type="button"
                  className={`segmented-opt ${viewStyle === "NEW" ? "is-selected blue-highlight" : ""}`}
                  onClick={() => handleViewStyleChange("NEW")}
                  title="Modern Kitchen Display System (KDS) View with batch summary and digital checklist"
                >
                  New View
                </button>
                <button
                  type="button"
                  className={`segmented-opt ${viewStyle === "OLD" ? "is-selected blue-highlight" : ""}`}
                  onClick={() => handleViewStyleChange("OLD")}
                  title="Classic PetPooja Physical Slip / Ticket View"
                >
                  Old View
                </button>
              </div>

              {/* Back Button */}
              <button
                type="button"
                className="btn-back-nav"
                onClick={handleBack}
                title="Return to Main POS Register"
              >
                &lt; Back
              </button>
            </div>
          </div>

          {/* Kitchen TV Screens / Category Switcher & Routing Option */}
          <div className="kitchen-department-screens-bar">
            <div className="dept-tabs-left">
              <span className="dept-bar-label">📺 TV SCREENS / CATEGORIES:</span>
              {KITCHEN_DEPARTMENTS.map((dept) => {
                const isSelected =
                  dept.id === "all"
                    ? activeStationKeys.includes("all")
                    : activeStationKeys.includes(dept.id);
                return (
                  <button
                    key={dept.id}
                    type="button"
                    className={`dept-screen-tab ${isSelected ? "is-active-dept" : ""}`}
                    onClick={() => handleSelectDepartment(dept.id)}
                    title={`Switch this screen to ${dept.name} (${dept.tvLabel})`}
                  >
                    <span className="dept-icon">{dept.icon}</span>
                    <span className="dept-tab-name">{dept.tvLabel}</span>
                  </button>
                );
              })}
            </div>
            <div className="dept-controls-right">
              <button
                type="button"
                className="tv-launcher-btn"
                onClick={openCategoryTvModal}
                style={{ background: "#0369a1", borderColor: "#0284c7" }}
                title="Change category / TV routing if any TV screen is not working"
              >
                🔀 Change Category TV
              </button>
              <button
                type="button"
                className="kiosk-fullscreen-btn"
                onClick={toggleFullscreen}
                title="Toggle TV Fullscreen Kiosk Mode"
              >
                ⛶ TV Fullscreen
              </button>
            </div>
          </div>

          {/* Station Kiosk Banner when locked to specific department TV screen(s) */}
          {!activeStationKeys.includes("all") && (
            <div className="station-kiosk-banner">
              <span className="kiosk-pulse-badge">🔴 LIVE TV SCREEN</span>
              <span className="kiosk-dept-name">
                {activeStationKeys
                  .map((k) => {
                    const d = KITCHEN_DEPARTMENTS.find((item) => item.id === k);
                    return d ? `${d.icon} ${d.tvLabel}` : k;
                  })
                  .join(" + ")}
              </span>
              <span className="kiosk-hint">• Showing orders for selected category screen(s)</span>
              <button
                type="button"
                className="kiosk-reset-btn"
                onClick={() => handleSelectDepartment("all")}
                title="Return to Master Kitchen Screen"
              >
                View All Stations
              </button>
            </div>
          )}

          {/* Filter, Status Legend & Quick MFR Bar */}
          <div className="kot-filter-legend-bar">
            {/* Left Filter Pill */}
            <div className="filter-dropdown-wrap">
              <button
                type="button"
                className="search-filter-pill-btn"
                onClick={() => setShowFilterDropdown((p) => !p)}
              >
                <span className="search-icon">🔍</span>
                <span className="filter-text">
                  {channelFilter === "ALL" ? "Search" : `Filter: ${channelFilter}`}
                </span>
                <span className="dropdown-caret">⌄</span>
              </button>

              {showFilterDropdown && (
                <div className="filter-dropdown-menu">
                  <div
                    className="dropdown-item"
                    onClick={() => {
                      setChannelFilter("ALL");
                      setShowFilterDropdown(false);
                    }}
                  >
                    All Orders ({tickets.length})
                  </div>
                  <div
                    className="dropdown-item"
                    onClick={() => {
                      setChannelFilter("PICK_UP");
                      setShowFilterDropdown(false);
                    }}
                  >
                    🔵 Pick Up ({tickets.filter((t) => t.orderType === "PICK_UP").length})
                  </div>
                  <div
                    className="dropdown-item"
                    onClick={() => {
                      setChannelFilter("DELIVERY");
                      setShowFilterDropdown(false);
                    }}
                  >
                    🟢 Delivery ({tickets.filter((t) => t.orderType === "DELIVERY").length})
                  </div>
                  <div
                    className="dropdown-item"
                    onClick={() => {
                      setChannelFilter("DINE_IN");
                      setShowFilterDropdown(false);
                    }}
                  >
                    🟡 Dine In ({tickets.filter((t) => t.orderType === "DINE_IN").length})
                  </div>
                  <div
                    className="dropdown-item"
                    onClick={() => {
                      setChannelFilter("SWIGGY");
                      setShowFilterDropdown(false);
                    }}
                  >
                    🔴 Swiggy ({tickets.filter((t) => t.orderType === "SWIGGY").length})
                  </div>
                  <div
                    className="dropdown-item"
                    onClick={() => {
                      setChannelFilter("ZOMATO");
                      setShowFilterDropdown(false);
                    }}
                  >
                    🍷 Zomato ({tickets.filter((t) => t.orderType === "ZOMATO").length})
                  </div>
                </div>
              )}
            </div>

            {/* Center/Right Status Indicators Legend */}
            <div className="status-indicators-legend-row">
              <div className="legend-item">
                <span className="legend-dot dot-delivery" />
                <span className="legend-label">Delivery</span>
              </div>

              <div className="legend-item">
                <span className="legend-dot dot-limit-exceed" />
                <span className="legend-label">Limit Exceed</span>
              </div>

              <div className="legend-item">
                <span className="legend-dot dot-swiggy" />
                <span className="legend-label">Swiggy</span>
              </div>

              <div className="legend-item">
                <span className="legend-dot dot-zomato" />
                <span className="legend-label">Zomato</span>
              </div>

              <div className="legend-item">
                <span className="legend-dot dot-dine-in" />
                <span className="legend-label">Dine In</span>
              </div>

              <div className="legend-item">
                <span className="legend-dot dot-pickup" />
                <span className="legend-label">Pick Up</span>
              </div>
            </div>

            {/* Far Right Quick Search & MFR Button */}
            <div className="quick-mfr-input-group">
              <input
                type="text"
                className="kot-search-input-field"
                placeholder="Enter kot/Order no."
                value={quickSearchText}
                onChange={(e) => setQuickSearchText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleQuickMfr();
                }}
              />
              <button
                type="button"
                className="btn-mfr-red"
                onClick={handleQuickMfr}
                title="Mark Food Ready"
              >
                MFR
              </button>
            </div>
          </div>
        </>
      )}

      {/* Main KOT Ticket Cards Matrix Grid (4 Columns) */}
      <div className="kot-cards-matrix-container">
        {filteredTickets.length === 0 ? (
          <div className="empty-kot-state-card">
            <span className="empty-icon">🍳</span>
            <div className="empty-title">No KOT Tickets Found</div>
            <div className="empty-desc">
              All kitchen orders have been prepared or match no search query.
            </div>
            <div style={{ display: "flex", gap: "10px", marginTop: "16px", justifyContent: "center", flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn-view-kot-list"
                onClick={() => {
                  if (onOpenKotList) onOpenKotList();
                  else router.push("/kitchen?view=list");
                }}
                style={{
                  padding: "8px 18px",
                  background: "#4f46e5",
                  color: "#ffffff",
                  borderRadius: "8px",
                  border: "none",
                  fontWeight: 600,
                  fontSize: "13px",
                  cursor: "pointer",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  boxShadow: "0 2px 4px rgba(79, 70, 229, 0.3)",
                }}
              >
                📑 View KOT History (Kot List)
              </button>
              <button
                type="button"
                className="btn-view-orders"
                onClick={() => {
                  router.push("/orders");
                }}
                style={{
                  padding: "8px 18px",
                  background: "#0284c7",
                  color: "#ffffff",
                  borderRadius: "8px",
                  border: "none",
                  fontWeight: 600,
                  fontSize: "13px",
                  cursor: "pointer",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  boxShadow: "0 2px 4px rgba(2, 132, 199, 0.3)",
                }}
              >
                📋 View Active Orders
              </button>
            </div>
            {channelFilter !== "ALL" && (
              <button
                type="button"
                className="btn-reset-filter"
                onClick={() => {
                  setChannelFilter("ALL");
                  setQuickSearchText("");
                }}
              >
                Reset Filters
              </button>
            )}
          </div>
        ) : (
          <div className="kds-content-split">
            {/* Left Sidebar: Live Batch Cooking Tally */}
            {batchPrepSummary.length > 0 && (
              <aside className="kds-batch-right-panel">
                <div className="kds-batch-right-header">
                  <span className="flame-icon">🔥</span>
                  <span>Batch Cooking Tally</span>
                </div>
                <div className="kds-batch-right-list">
                  {batchPrepSummary.map(([itemName, totalQty]) => (
                    <div key={itemName} className="kds-batch-right-row">
                      <span className="summary-item-name">{itemName}</span>
                      <span className="summary-item-qty">×{totalQty}</span>
                    </div>
                  ))}
                </div>
              </aside>
            )}

            <div className="kds-grid-main">
              {viewStyle === "NEW" ? (
                <div className="modern-kds-wrapper">
                  {/* Modern Digital KDS Cards */}
                  <div className="kot-4col-grid">
                    {filteredTickets.map((card) => {
                      const currentElapsed = elapsedMap[card.id] || card.initialElapsedSeconds;
                      const formattedTime = formatTimer(currentElapsed);
                      const isExceeded = currentElapsed >= 1200; // > 20 mins
                      const isWarning = currentElapsed >= 600 && !isExceeded; // 10-20 mins
                      const isCancelled = card.status === "CANCELLED";
                      const isReady = card.status === "READY";
                      const isCooking = card.status === "PREPARING";
                      const isServed = card.status === "SERVED";

                      const channelClass = `channel-${String(card.orderType || "DINE_IN").toLowerCase()}`;

                      return (
                        <div
                          key={card.id}
                          className={`modern-kds-card ${isCancelled
                              ? "kds-cancelled"
                              : isReady
                                ? "kds-ready"
                                : isCooking
                                  ? "kds-cooking"
                                  : isServed
                                    ? "kds-served"
                                    : "kds-queued"
                            }`}
                        >
                          {/* Top Bar: Channel Badge + Table/Tag + KOT # on Left, Timer (other time) on Right (In One Line) */}
                          <div className="kds-card-header">
                            <div className="kds-header-top-row">
                              <div className="kds-channel-row">
                                <span className={`kds-channel-badge ${channelClass}`}>
                                  {card.orderTypeDisplay || card.orderType || "Dine In"}
                                </span>
                                {card.orderTag && (
                                  <span className="kds-table-tag">{card.orderTag}</span>
                                )}
                                <span className="kds-kot-num">#{card.kotNo}</span>
                                <span
                                  className="kds-tablet-tag"
                                  style={{
                                    fontSize: "0.68rem",
                                    fontWeight: 700,
                                    color: "#4338ca",
                                    background: "#eef2ff",
                                    border: "1px solid #c7d2fe",
                                    padding: "2px 6px",
                                    borderRadius: "4px",
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: "3px",
                                  }}
                                  title="Ordering Tablet/Terminal"
                                >
                                  📱 {card.tabletName || "Tablet 1"}
                                </span>
                              </div>

                              <div
                                className={`kds-timer-badge ${isCancelled
                                    ? "timer-cancelled"
                                    : isServed
                                      ? "timer-served"
                                      : isExceeded
                                        ? "timer-exceeded"
                                        : isWarning
                                          ? "timer-warning"
                                          : "timer-normal"
                                  }`}
                                title={
                                  isServed
                                    ? `Served (Timer Stopped at ${formattedTime})`
                                    : isCancelled
                                      ? `Cancelled (Timer Stopped at ${formattedTime})`
                                      : `Elapsed: ${formattedTime}`
                                }
                              >
                                <span className="timer-icon">{isServed ? "✓" : isCancelled ? "🛑" : "⏱"}</span>
                                <span className="timer-val">{formattedTime}</span>
                              </div>
                            </div>

                            {/* Sub-row: Ordered time below KOT no on the left */}
                            {card.createdAt && (
                              <div className="kds-header-sub-row">
                                <div
                                  className="kds-order-time-chip"
                                  title="Time when customer ordered"
                                >
                                  <span>🕒</span>
                                  <span className="kds-order-time-label">Ordered:</span>
                                  <span className="kds-order-time-val">{formatOrderTime(card.createdAt)}</span>
                                </div>
                              </div>
                            )}
                          </div>

                          {/* Status pill */}
                          <div className="kds-station-row" style={{ justifyContent: "flex-end" }}>
                            <span className={`kds-status-pill pill-${card.status.toLowerCase()}`}>
                              {card.status === "QUEUED"
                                ? "⏳ Queued"
                                : card.status === "PREPARING"
                                  ? "🔥 Cooking"
                                  : card.status === "READY"
                                    ? "🔔 Food Ready"
                                    : card.status === "SERVED"
                                      ? "✓ Served"
                                      : "❌ Cancelled"}
                            </span>
                          </div>

                          {/* Items List */}
                          <div className="kds-items-list">
                            {card.items.map((it, idx) => (
                              <div key={it.id || idx} className="kds-item-entry" style={{ padding: "6px 0", borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
                                <div className="kds-item-row" style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                                  <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap", flex: 1, paddingRight: "8px" }}>
                                    <span className="kds-item-name" style={{ textDecoration: it.quantity === 0 ? "line-through" : "none", color: it.quantity === 0 ? "#94a3b8" : "inherit" }}>
                                      {it.name}
                                    </span>
                                    {it.seatNumber != null && (
                                      <span
                                        className="kds-seat-tag"
                                        style={{
                                          fontSize: "10px",
                                          fontWeight: 800,
                                          background: "#2563eb",
                                          color: "#ffffff",
                                          padding: "1px 6px",
                                          borderRadius: "4px",
                                          letterSpacing: "0.4px",
                                          display: "inline-flex",
                                          alignItems: "center",
                                          gap: "2px",
                                        }}
                                        title={`Serve to Person / Seat #${it.seatNumber}`}
                                      >
                                        🪑 Seat {it.seatNumber}
                                      </span>
                                    )}
                                  </div>
                                  <span className="kds-item-qty" style={{ color: it.quantity === 0 ? "#f87171" : "inherit" }}>
                                    {it.quantity === 0 ? "❌ Void" : `×${it.quantity}`}
                                  </span>
                                </div>
                                {it.notes && (
                                  <div
                                    className="kds-item-instruction"
                                    style={{
                                      marginTop: "3px",
                                      fontSize: "11px",
                                      fontWeight: 700,
                                      color: it.notes.includes("CANCEL") ? "#fecaca" : "#fef08a",
                                      background: it.notes.includes("CANCEL") ? "rgba(220, 38, 38, 0.35)" : "rgba(234, 179, 8, 0.15)",
                                      border: it.notes.includes("CANCEL") ? "1px solid rgba(239, 68, 68, 0.6)" : "1px solid rgba(234, 179, 8, 0.35)",
                                      borderRadius: "4px",
                                      padding: "2px 7px",
                                      display: "inline-block",
                                      maxWidth: "100%",
                                      wordBreak: "break-word",
                                    }}
                                  >
                                    {it.notes.includes("CANCEL") ? (
                                      <span>🚨 <strong style={{ color: "#f87171" }}>CANCELLED:</strong> {it.notes}</span>
                                    ) : (
                                      <span>💬 <span style={{ textDecoration: "underline" }}>Chef Note:</span> {it.notes}</span>
                                    )}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>

                          {/* Action Buttons */}
                          <div className="kds-card-footer">
                            {(card.status === "QUEUED" || card.status === "PREPARING") && (
                              <button
                                type="button"
                                className="kds-btn kds-btn-ready"
                                onClick={() => handleStatusTransition(card.id, card.kotNo, "READY")}
                              >
                                🔔 Food is Ready
                              </button>
                            )}

                            {card.status === "READY" && (
                              <button
                                type="button"
                                className="kds-btn kds-btn-serve"
                                onClick={() => handleStatusTransition(card.id, card.kotNo, "SERVED")}
                              >
                                🍽️ Ready to Serve / Mark Served
                              </button>
                            )}

                            {card.status === "SERVED" && (
                              <div className="kds-served-notice">✓ Food Delivered</div>
                            )}

                            {card.status === "CANCELLED" && (
                              <div style={{ textAlign: "center", color: "#f87171", fontSize: "11px", fontWeight: 800, padding: "8px 0", background: "rgba(220, 38, 38, 0.2)", borderRadius: "6px", border: "1px solid rgba(239, 68, 68, 0.4)" }}>
                                ❌ ORDER / KOT CANCELLED
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                /* Classic Old View (Red top physical slip emulation) */
                <div className="kot-4col-grid">
                  {filteredTickets.map((card) => {
                    const currentElapsed = elapsedMap[card.id] || card.initialElapsedSeconds;
                    const formattedTime = formatTimer(currentElapsed);
                    const isReady = card.status === "READY";

                    return (
                      <div
                        key={card.id}
                        className={`kot-ticket-card-box ${card.status === "CANCELLED" ? "is-cancelled-state" : isReady ? "is-ready-state" : card.status === "PREPARING" ? "is-cooking-state" : ""}`}
                      >
                        {/* Card Red / Amber / Green Header Bar */}
                        <div
                          className="card-top-red-bar"
                          style={{
                            background:
                              card.status === "CANCELLED"
                                ? "#b91c1c"
                                : card.status === "READY"
                                  ? "#15803d"
                                  : card.status === "PREPARING"
                                    ? "#d97706"
                                    : card.status === "SERVED"
                                      ? "#475569"
                                      : "#dc2626",
                          }}
                        >
                          <div className="badge-order-type">
                            {card.status === "CANCELLED"
                              ? "❌ Cancelled"
                              : card.status === "PREPARING"
                                ? "👨‍🍳 Cooking"
                                : card.status === "READY"
                                  ? "🔔 Food Ready"
                                  : card.status === "SERVED"
                                    ? "✓ Served"
                                    : card.orderTypeDisplay || "Dine In"}
                          </div>

                          <div className="kot-number-block">
                            <span className="kot-big-num">{card.kotNo}</span>
                            <span className="kot-no-sublabel">KOT No.</span>
                          </div>

                          <div className="kot-timer-block">
                            <span className="kot-time-value">{formattedTime}</span>
                            <span className="kot-mm-ss-sublabel">{card.status === "SERVED" ? "SERVED" : card.status === "CANCELLED" ? "CANCELLED" : "MM : SS"}</span>
                          </div>
                        </div>

                        {/* Card Body / Metadata */}
                        <div className="card-inner-body">
                          {/* Optional Token / Bill Tag + Tablet Origin + Order Time */}
                          <div className="order-tag-line" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                            <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                              {card.orderTag ? (
                                <span className="order-tag-text">{card.orderTag}</span>
                              ) : (
                                <span className="order-tag-text" style={{ background: "#f8fafc", color: "#64748b", border: "1px solid #e2e8f0" }}>
                                  {card.orderTypeDisplay || "Direct"}
                                </span>
                              )}
                              <span
                                className="kot-tablet-tag"
                                style={{
                                  fontSize: "0.72rem",
                                  fontWeight: 700,
                                  color: "#4338ca",
                                  background: "#eef2ff",
                                  padding: "2px 7px",
                                  borderRadius: "4px",
                                  border: "1px solid #c7d2fe",
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: "3px",
                                }}
                                title="Tablet / Terminal where this order was placed"
                              >
                                📱 {card.tabletName || "Tablet 1"}
                              </span>
                              {card.status !== "CANCELLED" &&
                                card.items.some((it) => it.quantity > 0 && it.notes?.includes("REPLACE")) && (
                                  <span
                                    style={{
                                      background: "#fef3c7",
                                      color: "#92400e",
                                      border: "1.5px solid #f59e0b",
                                      borderRadius: "4px",
                                      padding: "2px 7px",
                                      fontSize: "0.7rem",
                                      fontWeight: 800,
                                    }}
                                    title="Priority replacement remake requested by customer/cashier"
                                  >
                                    🔄 REPLACE
                                  </span>
                                )}
                            </div>
                            {card.createdAt && (
                              <span
                                className="kot-ordered-time"
                                style={{
                                  fontSize: "0.72rem",
                                  fontWeight: 700,
                                  color: "#0f172a",
                                  background: "#f1f5f9",
                                  padding: "2px 7px",
                                  borderRadius: "4px",
                                  border: "1px solid #cbd5e1",
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: "4px",
                                }}
                                title="Time when customer ordered"
                              >
                                <span style={{ color: "#64748b" }}>🕒 Ordered:</span>
                                <span style={{ color: "#2563eb", fontWeight: 800 }}>{formatOrderTime(card.createdAt)}</span>
                              </span>
                            )}
                          </div>

                          {/* Table Column Header: Item | Qty. */}
                          <div className="card-table-header-row">
                            <span className="th-item">Item</span>
                            <span className="th-qty">Qty.</span>
                          </div>

                          {/* Items List */}
                          <div className="card-items-scroll-list">
                            {card.items.map((it, idx) => (
                              <div key={it.id || idx} className="card-item-entry" style={{ padding: "4px 0", borderBottom: "1px dashed #e2e8f0" }}>
                                <div className="card-item-line-row">
                                  <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap", flex: 1, paddingRight: "6px" }}>
                                    <span className="item-title" style={{ fontWeight: 600, textDecoration: it.quantity === 0 ? "line-through" : "none", color: it.quantity === 0 ? "#94a3b8" : "inherit" }}>
                                      {it.name}
                                    </span>
                                    {it.seatNumber != null && (
                                      <span
                                        className="kot-seat-badge"
                                        style={{
                                          fontSize: "10px",
                                          fontWeight: 800,
                                          background: "#2563eb",
                                          color: "#ffffff",
                                          padding: "1px 6px",
                                          borderRadius: "4px",
                                          letterSpacing: "0.4px",
                                          display: "inline-flex",
                                          alignItems: "center",
                                          gap: "2px",
                                        }}
                                        title={`Serve to Person / Seat #${it.seatNumber}`}
                                      >
                                        🪑 Seat {it.seatNumber}
                                      </span>
                                    )}
                                  </div>
                                  <span className="item-qty-number" style={{ color: it.quantity === 0 ? "#dc2626" : "inherit" }}>
                                    {it.quantity === 0 ? "❌ Void" : it.quantity}
                                  </span>
                                </div>
                                {it.notes && (
                                  <div
                                    className="kot-item-notes"
                                    style={{
                                      marginTop: "3px",
                                      fontSize: "11px",
                                      fontWeight: 700,
                                      color: it.notes.includes("CANCEL")
                                        ? "#991b1b"
                                        : it.notes.includes("REPLACE")
                                          ? "#92400e"
                                          : "#9a3412",
                                      background: it.notes.includes("CANCEL")
                                        ? "#fee2e2"
                                        : it.notes.includes("REPLACE")
                                          ? "#fef3c7"
                                          : "#ffedd5",
                                      border: it.notes.includes("CANCEL")
                                        ? "1px solid #f87171"
                                        : it.notes.includes("REPLACE")
                                          ? "1.5px solid #f59e0b"
                                          : "1px solid #fdba74",
                                      borderRadius: "4px",
                                      padding: "2px 7px",
                                      display: "inline-block",
                                      maxWidth: "100%",
                                      wordBreak: "break-word",
                                    }}
                                  >
                                    {it.notes.includes("CANCEL") ? (
                                      <span>🚨 <strong style={{ color: "#dc2626" }}>CANCELLED:</strong> {it.notes}</span>
                                    ) : it.notes.includes("REPLACE") ? (
                                      <span>🔄 <strong style={{ color: "#b45309" }}>REPLACEMENT:</strong> {it.notes}</span>
                                    ) : (
                                      <span>💬 <span style={{ textDecoration: "underline" }}>Chef Note:</span> {it.notes}</span>
                                    )}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>

                        {/* Card Bottom Progressive Buttons: 1-Click Order is Ready -> Mark Served */}
                        <div className="card-footer-action-wrap" style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                          {(card.status === "QUEUED" || card.status === "PREPARING") && (
                            <button
                              type="button"
                              className="btn-food-ready-pill"
                              style={{ background: "#16a34a", color: "#fff", fontWeight: 800 }}
                              onClick={() => handleStatusTransition(card.id, card.kotNo, "READY")}
                            >
                              🔔 Food is Ready
                            </button>
                          )}

                          {card.status === "READY" && (
                            <button
                              type="button"
                              className="btn-food-ready-pill"
                              style={{ background: "#4f46e5", color: "#fff", fontWeight: 800 }}
                              onClick={() => handleStatusTransition(card.id, card.kotNo, "SERVED")}
                            >
                              🍽️ Ready to Serve / Mark Served
                            </button>
                          )}

                          {card.status === "SERVED" && (
                            <div style={{ textAlign: "center", color: "#10b981", fontSize: "11px", fontWeight: 700, padding: "8px 0" }}>
                              ✓ Food Delivered to Table
                            </div>
                          )}

                          {card.status === "CANCELLED" && (
                            <div style={{ textAlign: "center", color: "#dc2626", fontSize: "11px", fontWeight: 800, padding: "8px 0", background: "rgba(220, 38, 38, 0.12)", borderRadius: "6px", border: "1px solid rgba(220, 38, 38, 0.3)" }}>
                              ❌ ORDER / KOT CANCELLED (DO NOT PREPARE)
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Change Category / TV Failover Modal */}
      {showCategoryTvModal && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(15, 23, 42, 0.72)",
            backdropFilter: "blur(4px)",
            zIndex: 9999,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "16px",
          }}
          onClick={() => setShowCategoryTvModal(false)}
        >
          <div
            style={{
              background: "#ffffff",
              color: "#0f172a",
              borderRadius: "14px",
              border: "1px solid #cbd5e1",
              boxShadow: "0 25px 60px rgba(15, 23, 42, 0.35)",
              width: "100%",
              maxWidth: "660px",
              maxHeight: "88vh",
              overflowY: "auto",
              padding: "20px",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid #e2e8f0", paddingBottom: "10px" }}>
              <div>
                <h3 style={{ margin: 0, fontSize: "1.05rem", fontWeight: 800 }}>🔀 Change Category &amp; TV Screen</h3>
                <p style={{ margin: "3px 0 0 0", fontSize: "0.75rem", color: "#64748b" }}>
                  If any 1 TV is not working, show multiple categories on this working screen or move categories to a working TV.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCategoryTvModal(false)}
                style={{ background: "#f1f5f9", border: "1px solid #cbd5e1", borderRadius: "6px", width: "28px", height: "28px", fontWeight: 700, cursor: "pointer" }}
              >
                ✕
              </button>
            </div>

            {/* 1. Multi-select Categories to view on THIS working screen */}
            <div style={{ marginTop: "14px", padding: "12px", borderRadius: "10px", background: "#f8fafc", border: "1px solid #e2e8f0" }}>
              <div style={{ fontSize: "0.82rem", fontWeight: 800, marginBottom: "6px" }}>
                1. Categories Displayed on THIS Screen (Preview / Multi-TV Mode)
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginBottom: "10px" }}>
                {KITCHEN_DEPARTMENTS.filter((d) => d.id !== "all").map((dept) => {
                  const checked = selectedScreenKeys.includes(dept.id);
                  return (
                    <label
                      key={dept.id}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "6px",
                        padding: "6px 10px",
                        borderRadius: "8px",
                        border: `1px solid ${checked ? "#0284c7" : "#cbd5e1"}`,
                        background: checked ? "#e0f2fe" : "#ffffff",
                        fontSize: "0.78rem",
                        fontWeight: 700,
                        cursor: "pointer",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          setSelectedScreenKeys((prev) =>
                            e.target.checked
                              ? Array.from(new Set([...prev, dept.id]))
                              : prev.filter((k) => k !== dept.id)
                          );
                        }}
                      />
                      <span>{dept.icon} {dept.tvLabel}</span>
                    </label>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => handleApplyScreenCategories(selectedScreenKeys)}
                style={{
                  padding: "7px 14px",
                  borderRadius: "7px",
                  border: "none",
                  background: "#0284c7",
                  color: "#ffffff",
                  fontSize: "0.78rem",
                  fontWeight: 800,
                  cursor: "pointer",
                }}
              >
                Show Selected Categories on This Screen
              </button>
            </div>

            {/* 2. One-click TV Failover (Move all from Down TV -> Working TV) */}
            {kotStations.length > 1 && (
              <div style={{ marginTop: "12px", padding: "12px", borderRadius: "10px", background: "#fffbeb", border: "1px solid #fde68a" }}>
                <div style={{ fontSize: "0.82rem", fontWeight: 800, color: "#92400e", marginBottom: "8px" }}>
                  2. 1 TV Not Working? Move All Categories &amp; Open KOTs to Working TV
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}>
                  <select
                    value={failoverFromStation}
                    onChange={(e) => setFailoverFromStation(e.target.value)}
                    style={{ flex: 1, minWidth: "150px", padding: "7px 10px", borderRadius: "7px", border: "1px solid #cbd5e1", fontSize: "0.78rem", fontWeight: 600 }}
                  >
                    {kotStations.map((st) => (
                      <option key={st.id} value={st.id}>From: {st.name}</option>
                    ))}
                  </select>
                  <span style={{ fontWeight: 800 }}>➔</span>
                  <select
                    value={failoverToStation}
                    onChange={(e) => setFailoverToStation(e.target.value)}
                    style={{ flex: 1, minWidth: "150px", padding: "7px 10px", borderRadius: "7px", border: "1px solid #cbd5e1", fontSize: "0.78rem", fontWeight: 600 }}
                  >
                    {kotStations.map((st) => (
                      <option key={st.id} value={st.id}>To Working TV: {st.name}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={savingCategoryTv}
                    onClick={handleFailoverStation}
                    style={{
                      padding: "7px 14px",
                      borderRadius: "7px",
                      border: "none",
                      background: "#d97706",
                      color: "#ffffff",
                      fontSize: "0.78rem",
                      fontWeight: 800,
                      cursor: savingCategoryTv ? "not-allowed" : "pointer",
                    }}
                  >
                    {savingCategoryTv ? "Moving..." : "Move All Now"}
                  </button>
                </div>
              </div>
            )}

            {/* 3. Individual Category -> TV Screen Assignment */}
            <div style={{ marginTop: "14px" }}>
              <div style={{ fontSize: "0.82rem", fontWeight: 800, marginBottom: "8px" }}>
                3. Change Category ➔ TV Screen (Saved for Future &amp; Open Orders)
              </div>
              {loadingCategoryTv ? (
                <div style={{ fontSize: "0.8rem", color: "#64748b", padding: "12px 0" }}>Loading categories &amp; TVs…</div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  {kotCategories.map((cat) => {
                    const currentStId = cat.station_id || cat.stationId || "";
                    return (
                      <div
                        key={cat.id}
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: "10px",
                          padding: "8px 10px",
                          borderRadius: "8px",
                          background: "#f8fafc",
                          border: "1px solid #e2e8f0",
                        }}
                      >
                        <span style={{ fontSize: "0.8rem", fontWeight: 700, color: "#0f172a" }}>{cat.name}</span>
                        <select
                          value={currentStId}
                          disabled={savingCategoryTv}
                          onChange={(e) => handleRerouteCategoryToTv(cat.id, e.target.value)}
                          style={{
                            padding: "6px 10px",
                            borderRadius: "6px",
                            border: "1px solid #cbd5e1",
                            background: "#ffffff",
                            fontSize: "0.76rem",
                            fontWeight: 600,
                          }}
                        >
                          <option value="" disabled>Select TV Screen…</option>
                          {kotStations.map((st) => (
                            <option key={st.id} value={st.id}>{st.name}</option>
                          ))}
                        </select>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <style jsx>{`
        .kapmeta-kot-view-root {
          display: flex;
          flex-direction: column;
          height: calc(100vh - 42px);
          width: 100vw;
          background: #f1f5f9;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
          user-select: none;
          overflow: hidden;
        }

        .kot-toast-banner {
          position: fixed;
          top: 50px;
          right: 24px;
          background: #16a34a;
          color: #ffffff;
          padding: 10px 18px;
          border-radius: 6px;
          font-size: 0.875rem;
          font-weight: 700;
          box-shadow: 0 10px 15px -3px rgba(0, 0, 0, 0.15);
          z-index: 99999;
          animation: slideDown 0.2s ease-out;
        }

        @keyframes slideDown {
          from {
            transform: translateY(-20px);
            opacity: 0;
          }
          to {
            transform: translateY(0);
            opacity: 1;
          }
        }

        /* ------------------------------------------------------------ */
        /* SUB-HEADER TABS & CONTROLS                                  */
        /* ------------------------------------------------------------ */
        .kot-top-navigation-bar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 8px 16px;
          background: #ffffff;
          border-bottom: 1.5px solid #e2e8f0;
          height: 48px;
          box-sizing: border-box;
          width: 100%;
          flex-shrink: 0;
        }

        .nav-tabs-left {
          display: flex;
          align-items: center;
          gap: 14px;
        }

        .kot-page-title {
          margin: 0;
          font-size: 1.25rem;
          font-weight: 800;
          letter-spacing: -0.5px;
          color: #0f172a;
          display: flex;
          align-items: center;
          padding-right: 12px;
          border-right: 1.5px solid #e2e8f0;
          height: 28px;
        }

        .nav-tabs-group {
          display: flex;
          align-items: center;
          gap: 10px;
        }

        .view-tab-btn {
          display: flex;
          align-items: center;
          gap: 6px;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          padding: 6px 14px;
          font-size: 0.875rem;
          font-weight: 600;
          color: #475569;
          cursor: pointer;
          transition: all 0.12s;
        }

        .view-tab-btn:hover {
          background: #f8fafc;
          border-color: #94a3b8;
        }

        .view-tab-btn.is-active.kot-active {
          border-color: #ef4444;
          color: #dc2626;
          background: #ffffff;
          box-shadow: 0 1px 3px rgba(220, 38, 38, 0.1);
        }

        .tab-icon {
          font-size: 0.9375rem;
        }

        .tab-icon.kot-icon {
          color: #dc2626;
        }

        .nav-controls-right {
          display: flex;
          align-items: center;
          gap: 12px;
        }

        /* Segmented View Switcher: New View | Old View */
        .view-mode-segmented-pill {
          display: flex;
          align-items: center;
          background: #f1f5f9;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          overflow: hidden;
          padding: 2px;
        }

        .segmented-opt {
          background: transparent;
          border: none;
          padding: 5px 12px;
          font-size: 0.8125rem;
          font-weight: 600;
          color: #64748b;
          cursor: pointer;
          border-radius: 4px;
          transition: all 0.12s;
        }

        .segmented-opt.is-selected,
        .segmented-opt.is-selected.blue-highlight {
          background: #e0f2fe;
          color: #0284c7;
          font-weight: 700;
          box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05);
        }

        /* ------------------------------------------------------------ */
        /* MODERN KDS VIEW STYLES                                       */
        /* ------------------------------------------------------------ */
        .kds-content-split {
          display: flex;
          align-items: flex-start;
          gap: 14px;
          width: 100%;
        }
        .kds-grid-main {
          flex: 1;
          min-width: 0;
        }
        .kds-batch-right-panel {
          width: 260px;
          flex-shrink: 0;
          position: sticky;
          top: 0;
          max-height: calc(100vh - 180px);
          overflow-y: auto;
          background: #ffffff;
          border: 1.5px solid #e2e8f0;
          border-top: 4px solid #f59e0b;
          border-radius: 8px;
          padding: 10px 12px;
          box-shadow: 0 2px 6px rgba(0, 0, 0, 0.06);
        }
        .kds-batch-right-header {
          display: flex;
          align-items: center;
          gap: 6px;
          font-weight: 800;
          font-size: 0.85rem;
          color: #92400e;
          background: #fef3c7;
          padding: 6px 10px;
          border-radius: 6px;
          margin-bottom: 10px;
        }
        .kds-batch-right-list {
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .kds-batch-right-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          background: #f8fafc;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          padding: 6px 9px;
          font-size: 0.8125rem;
          font-weight: 700;
          color: #1e293b;
        }
        @media (max-width: 960px) {
          .kds-content-split {
            flex-direction: column;
          }
          .kds-batch-right-panel {
            width: 100%;
            position: static;
            max-height: none;
          }
        }

        .modern-kds-wrapper {
          display: flex;
          flex-direction: column;
          gap: 12px;
          width: 100%;
        }

        .modern-kds-summary-bar {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 8px;
          background: #ffffff;
          border: 1px solid #e2e8f0;
          border-left: 4px solid #f59e0b;
          border-radius: 6px;
          padding: 8px 14px;
          box-shadow: 0 1px 3px rgba(0, 0, 0, 0.04);
        }

        .summary-title-pill {
          display: flex;
          align-items: center;
          gap: 5px;
          font-weight: 700;
          font-size: 0.8125rem;
          color: #92400e;
          background: #fef3c7;
          padding: 3px 8px;
          border-radius: 4px;
        }

        .summary-items-list {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 6px;
        }

        .summary-item-badge {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          background: #f8fafc;
          border: 1px solid #cbd5e1;
          border-radius: 4px;
          padding: 2px 8px;
          font-size: 0.8125rem;
          font-weight: 600;
          color: #1e293b;
        }

        .summary-item-qty {
          background: #0284c7;
          color: #ffffff;
          border-radius: 3px;
          padding: 0 5px;
          font-size: 0.75rem;
          font-weight: 800;
        }

        .modern-kds-card {
          background: #ffffff;
          border: 1.5px solid #cbd5e1;
          border-radius: 8px;
          box-shadow: 0 2px 4px rgba(0, 0, 0, 0.04);
          display: flex;
          flex-direction: column;
          overflow: hidden;
          min-height: 250px;
          transition: transform 0.1s, box-shadow 0.1s;
        }

        .modern-kds-card:hover {
          box-shadow: 0 6px 12px rgba(0, 0, 0, 0.08);
        }

        .modern-kds-card.kds-queued {
          border-top: 4px solid #64748b;
        }

        .modern-kds-card.kds-cooking {
          border-top: 4px solid #f59e0b;
        }

        .modern-kds-card.kds-ready {
          border-top: 4px solid #10b981;
        }

        .modern-kds-card.kds-served {
          border-top: 4px solid #94a3b8;
          opacity: 0.8;
        }

        .modern-kds-card.kds-cancelled {
          border-top: 4px solid #dc2626;
          background: #1c1111;
          box-shadow: 0 0 0 1px rgba(220, 38, 38, 0.4);
        }

        .kot-ticket-card-box.is-cancelled-state {
          border: 2px solid #dc2626;
          opacity: 0.9;
        }

        .kds-card-header {
          padding: 8px 12px;
          background: #f8fafc;
          border-bottom: 1px solid #e2e8f0;
          display: flex;
          flex-direction: column;
          gap: 6px;
        }

        .kds-header-top-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          width: 100%;
          gap: 8px;
        }

        .kds-channel-row {
          display: flex;
          align-items: center;
          gap: 6px;
          min-width: 0;
          flex: 1;
        }

        .kds-channel-badge {
          font-size: 0.75rem;
          font-weight: 700;
          padding: 2px 6px;
          border-radius: 4px;
          white-space: nowrap;
          flex-shrink: 0;
        }

        .kds-channel-badge.channel-dine_in {
          background: #fef08a;
          color: #854d0e;
        }

        .kds-channel-badge.channel-delivery {
          background: #bbf7d0;
          color: #166534;
        }

        .kds-channel-badge.channel-pick_up,
        .kds-channel-badge.channel-pickup,
        .kds-channel-badge.channel-takeaway {
          background: #bfdbfe;
          color: #1e40af;
        }

        .kds-channel-badge.channel-swiggy {
          background: #fed7aa;
          color: #9a3412;
        }

        .kds-channel-badge.channel-zomato {
          background: #fecdd3;
          color: #9f1239;
        }

        .kds-table-tag {
          font-size: 0.75rem;
          font-weight: 700;
          background: #e2e8f0;
          color: #334155;
          padding: 2px 6px;
          border-radius: 4px;
          white-space: nowrap;
          flex-shrink: 0;
        }

        .kds-kot-num {
          font-size: 0.8125rem;
          font-weight: 800;
          color: #0f172a;
          white-space: nowrap;
          letter-spacing: -0.2px;
        }

        .kds-header-sub-row {
          display: flex;
          align-items: center;
          justify-content: flex-start;
          width: 100%;
        }

        .kds-order-time-chip {
          font-size: 0.7rem;
          font-weight: 700;
          color: #1e293b;
          background: #f1f5f9;
          padding: 2px 7px;
          border-radius: 5px;
          border: 1px solid #cbd5e1;
          display: inline-flex;
          align-items: center;
          gap: 4px;
        }

        .kds-order-time-label {
          color: #64748b;
          font-weight: 600;
        }

        .kds-order-time-val {
          color: #2563eb;
          font-weight: 800;
        }

        .btn-kds-print-icon {
          background: #f8fafc;
          border: 1px solid #cbd5e1;
          border-radius: 4px;
          padding: 2px 6px;
          font-size: 0.8125rem;
          line-height: 1;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          color: #334155;
          transition: all 0.15s ease;
          flex-shrink: 0;
        }

        .btn-kds-print-icon:hover {
          background: #e2e8f0;
          border-color: #94a3b8;
          transform: translateY(-1px);
        }

        .btn-kds-print-icon:active {
          transform: translateY(0);
        }

        .kds-timer-badge {
          display: flex;
          align-items: center;
          gap: 4px;
          font-size: 0.8125rem;
          font-weight: 800;
          font-family: monospace;
          padding: 2px 6px;
          border-radius: 4px;
          white-space: nowrap;
          flex-shrink: 0;
        }

        .kds-timer-badge.timer-normal {
          background: #ecfdf5;
          color: #059669;
        }

        .kds-timer-badge.timer-served {
          background: #f1f5f9;
          color: #047857;
          border: 1px solid #a7f3d0;
        }

        .kds-timer-badge.timer-cancelled {
          background: #fef2f2;
          color: #b91c1c;
          border: 1px solid #fecaca;
        }

        .kds-timer-badge.timer-warning {
          background: #fffbeb;
          color: #d97706;
        }

        .kds-timer-badge.timer-exceeded {
          background: #fef2f2;
          color: #dc2626;
          border: 1px solid #f87171;
        }

        .kds-station-row {
          padding: 6px 12px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          border-bottom: 1px solid #f1f5f9;
          font-size: 0.75rem;
          color: #64748b;
        }

        .kds-station-name {
          font-weight: 600;
          color: #334155;
          margin-right: auto;
          margin-left: 4px;
        }

        .kds-status-pill {
          font-size: 0.6875rem;
          font-weight: 700;
          text-transform: uppercase;
          padding: 2px 6px;
          border-radius: 4px;
        }

        .kds-status-pill.pill-queued {
          background: #f1f5f9;
          color: #475569;
        }

        .kds-status-pill.pill-preparing {
          background: #fef3c7;
          color: #b45309;
        }

        .kds-status-pill.pill-ready {
          background: #dcfce7;
          color: #15803d;
        }

        .kds-status-pill.pill-served {
          background: #f1f5f9;
          color: #64748b;
        }

        .kds-status-pill.pill-cancelled {
          background: #fee2e2;
          color: #dc2626;
          font-weight: 800;
        }

        .kds-items-list {
          padding: 8px 12px;
          display: flex;
          flex-direction: column;
          gap: 6px;
          flex: 1;
        }

        .kds-item-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 4px 6px;
          border-radius: 4px;
          border-bottom: 1px dashed #f1f5f9;
        }

        .kds-item-name {
          flex: 1;
          font-size: 0.8125rem;
          font-weight: 600;
          color: #1e293b;
        }

        .kds-item-qty {
          font-size: 0.8125rem;
          font-weight: 800;
          color: #0f172a;
          min-width: 24px;
          text-align: right;
        }

        .kds-card-footer {
          padding: 8px 12px;
          border-top: 1px solid #f1f5f9;
          display: flex;
          flex-direction: column;
          gap: 4px;
          align-items: center;
        }

        .kds-btn {
          width: 100%;
          border: none;
          border-radius: 6px;
          padding: 7px 12px;
          font-size: 0.8125rem;
          font-weight: 700;
          cursor: pointer;
          transition: background 0.12s;
          text-align: center;
        }

        .kds-btn-start {
          background: #d97706;
          color: #ffffff;
        }

        .kds-btn-start:hover {
          background: #b45309;
        }

        .kds-btn-ready {
          background: #16a34a;
          color: #ffffff;
        }

        .kds-btn-ready:hover {
          background: #15803d;
        }

        .kds-btn-serve {
          background: #4f46e5;
          color: #ffffff;
        }

        .kds-btn-serve:hover {
          background: #4338ca;
        }

        .kds-btn-link {
          background: transparent;
          border: none;
          color: #64748b;
          font-size: 10px;
          cursor: pointer;
          text-decoration: underline;
          padding: 2px 0;
        }

        .kds-served-notice {
          font-size: 0.75rem;
          font-weight: 700;
          color: #10b981;
          padding: 4px 0;
        }

        .btn-back-nav {
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          padding: 6px 14px;
          font-size: 0.8125rem;
          font-weight: 600;
          color: #334155;
          cursor: pointer;
          transition: all 0.12s;
        }

        .btn-back-nav:hover {
          background: #f1f5f9;
          border-color: #94a3b8;
        }

        /* ------------------------------------------------------------ */
        /* FILTER, STATUS LEGEND & QUICK MFR BAR                        */
        /* ------------------------------------------------------------ */
        .kot-filter-legend-bar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 6px 16px;
          background: #ffffff;
          border-bottom: 1.5px solid #e2e8f0;
          gap: 12px;
          min-height: 44px;
          box-sizing: border-box;
        }

        .filter-dropdown-wrap {
          position: relative;
        }

        .search-filter-pill-btn {
          display: flex;
          align-items: center;
          gap: 6px;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          padding: 5px 12px;
          font-size: 0.8125rem;
          font-weight: 600;
          color: #334155;
          cursor: pointer;
        }

        .search-filter-pill-btn:hover {
          background: #f8fafc;
        }

        .search-icon {
          font-size: 0.75rem;
          color: #64748b;
        }

        .dropdown-caret {
          font-size: 0.75rem;
          color: #64748b;
        }

        .filter-dropdown-menu {
          position: absolute;
          top: 100%;
          left: 0;
          margin-top: 4px;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          box-shadow: 0 10px 15px -3px rgba(0, 0, 0, 0.1);
          z-index: 100;
          min-width: 180px;
          overflow: hidden;
        }

        .dropdown-item {
          padding: 8px 12px;
          font-size: 0.8125rem;
          font-weight: 500;
          color: #1e293b;
          cursor: pointer;
          transition: background-color 0.1s;
        }

        .dropdown-item:hover {
          background: #f1f5f9;
        }

        /* Status Legend with colored dots */
        .status-indicators-legend-row {
          display: flex;
          align-items: center;
          gap: 16px;
          flex-wrap: wrap;
        }

        .legend-item {
          display: flex;
          align-items: center;
          gap: 6px;
        }

        .legend-dot {
          width: 9px;
          height: 9px;
          border-radius: 50%;
          display: inline-block;
        }

        .dot-delivery {
          background-color: #22c55e;
        }

        .dot-limit-exceed {
          background-color: #f97316;
        }

        .dot-swiggy {
          background-color: #ef4444;
        }

        .dot-zomato {
          background-color: #881337;
        }

        .dot-dine-in {
          background-color: #eab308;
        }

        .dot-pickup {
          background-color: #3b82f6;
        }

        .legend-label {
          font-size: 0.75rem;
          font-weight: 600;
          color: #475569;
        }

        /* Quick Search & MFR */
        .quick-mfr-input-group {
          display: flex;
          align-items: center;
          gap: 6px;
        }

        .kot-search-input-field {
          border: 1px solid #cbd5e1;
          border-radius: 4px;
          padding: 5px 10px;
          font-size: 0.8125rem;
          color: #0f172a;
          outline: none;
          width: 170px;
          transition: border-color 0.12s;
        }

        .kot-search-input-field:focus {
          border-color: #3b82f6;
        }

        .kot-search-input-field::placeholder {
          color: #94a3b8;
        }

        .btn-mfr-red {
          background: #b91c1c;
          color: #ffffff;
          border: none;
          border-radius: 4px;
          padding: 5px 14px;
          font-size: 0.8125rem;
          font-weight: 700;
          cursor: pointer;
          letter-spacing: 0.5px;
          transition: background-color 0.12s;
        }

        .btn-mfr-red:hover {
          background: #991b1b;
        }

        /* ------------------------------------------------------------ */
        /* 4-COLUMN KOT CARDS GRID                                      */
        /* ------------------------------------------------------------ */
        .kot-cards-matrix-container {
          flex: 1;
          overflow-y: auto;
          padding: 12px 16px 24px;
        }

        .kot-4col-grid {
          display: grid;
          grid-template-columns: repeat(4, 1fr);
          gap: 12px;
          align-items: start;
        }

        @media (max-width: 1200px) {
          .kot-4col-grid {
            grid-template-columns: repeat(3, 1fr);
          }
        }

        @media (max-width: 860px) {
          .kot-4col-grid {
            grid-template-columns: repeat(2, 1fr);
          }
        }

        .kot-ticket-card-box {
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 4px;
          box-shadow: 0 1px 3px rgba(0, 0, 0, 0.05);
          display: flex;
          flex-direction: column;
          overflow: hidden;
          min-height: 250px;
          transition: transform 0.1s, box-shadow 0.1s;
        }

        .kot-ticket-card-box:hover {
          box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1);
        }

        .kot-ticket-card-box.is-ready-state {
          border-color: #22c55e;
          opacity: 0.85;
        }

        /* Top Red Bar Header */
        .card-top-red-bar {
          background: #dc2626;
          color: #ffffff;
          padding: 6px 10px;
          display: flex;
          align-items: center;
          justify-content: space-between;
        }

        .badge-order-type {
          font-size: 0.8125rem;
          font-weight: 700;
          color: #ffffff;
        }

        .kot-number-block {
          display: flex;
          flex-direction: column;
          align-items: center;
          line-height: 1.1;
        }

        .kot-big-num {
          font-size: 1.25rem;
          font-weight: 900;
          color: #ffffff;
        }

        .kot-no-sublabel {
          font-size: 0.625rem;
          font-weight: 600;
          text-transform: uppercase;
          color: #fee2e2;
        }

        .kot-timer-block {
          display: flex;
          flex-direction: column;
          align-items: flex-end;
          line-height: 1.1;
        }

        .kot-time-value {
          font-size: 0.8125rem;
          font-weight: 800;
          font-family: monospace;
          color: #ffffff;
        }

        .kot-mm-ss-sublabel {
          font-size: 0.625rem;
          font-weight: 600;
          color: #fee2e2;
        }

        /* Card Inner Body */
        .card-inner-body {
          padding: 8px 10px;
          display: flex;
          flex-direction: column;
          flex: 1;
        }

        .order-tag-line {
          font-size: 0.8125rem;
          font-weight: 700;
          color: #0f172a;
          margin-bottom: 4px;
        }

        .card-table-header-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          font-size: 0.75rem;
          font-weight: 600;
          color: #64748b;
          border-bottom: 1px solid #f1f5f9;
          padding-bottom: 3px;
          margin-bottom: 4px;
        }

        .biller-info-row {
          display: flex;
          align-items: center;
          gap: 4px;
          font-size: 0.75rem;
          color: #0f172a;
          margin-bottom: 8px;
          font-weight: 600;
        }

        .biller-user-icon {
          font-size: 0.75rem;
          color: #475569;
        }

        .card-items-scroll-list {
          display: flex;
          flex-direction: column;
          gap: 6px;
          flex: 1;
          min-height: 70px;
        }

        .card-item-line-row {
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          font-size: 0.8125rem;
          color: #1e293b;
          line-height: 1.25;
        }

        .item-title {
          font-weight: 500;
          word-break: break-word;
          padding-right: 8px;
        }

        .item-qty-number {
          font-weight: 700;
          color: #0f172a;
          min-width: 16px;
          text-align: right;
        }

        /* Card Footer Action */
        .card-footer-action-wrap {
          padding: 8px 10px 10px;
          display: flex;
          align-items: center;
          justify-content: center;
          border-top: 1px solid #f1f5f9;
        }

        .btn-food-ready-pill {
          background: #b91c1c;
          color: #ffffff;
          border: none;
          border-radius: 6px;
          padding: 6px 18px;
          font-size: 0.8125rem;
          font-weight: 700;
          cursor: pointer;
          width: 60%;
          max-width: 160px;
          text-align: center;
          transition: background-color 0.12s;
        }

        .btn-food-ready-pill:hover {
          background: #991b1b;
        }

        .btn-food-ready-pill.is-marked-ready {
          background: #16a34a;
          cursor: default;
        }

        /* Empty State */
        .empty-kot-state-card {
          background: #ffffff;
          border-radius: 8px;
          padding: 48px 24px;
          text-align: center;
          margin: 40px auto;
          max-width: 450px;
          border: 1px solid #e2e8f0;
          box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);
        }

        .empty-icon {
          font-size: 3rem;
          margin-bottom: 12px;
          display: inline-block;
        }

        .empty-title {
          font-size: 1.125rem;
          font-weight: 700;
          color: #0f172a;
          margin-bottom: 6px;
        }

        .empty-desc {
          font-size: 0.875rem;
          color: #64748b;
          margin-bottom: 16px;
        }

        .btn-reset-filter {
          background: #ef4444;
          color: #ffffff;
          border: none;
          border-radius: 4px;
          padding: 8px 16px;
          font-size: 0.8125rem;
          font-weight: 600;
          cursor: pointer;
        }

        /* 4 Kitchen Departments / TV Display Screens Bar */
        .kitchen-department-screens-bar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 8px 16px;
          background: #0f172a;
          color: #f8fafc;
          border-bottom: 2px solid #1e293b;
          gap: 12px;
          flex-wrap: wrap;
        }

        .dept-tabs-left {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-wrap: wrap;
        }

        .dept-bar-label {
          font-size: 0.75rem;
          font-weight: 800;
          letter-spacing: 0.05em;
          color: #94a3b8;
          text-transform: uppercase;
          margin-right: 4px;
        }

        .dept-screen-tab {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 6px 12px;
          border-radius: 6px;
          border: 1px solid #334155;
          background: #1e293b;
          color: #e2e8f0;
          font-size: 0.8125rem;
          font-weight: 600;
          cursor: pointer;
          transition: all 0.15s ease;
        }

        .dept-screen-tab:hover {
          background: #334155;
          color: #ffffff;
          border-color: #475569;
        }

        .dept-screen-tab.is-active-dept {
          background: #2563eb;
          color: #ffffff;
          border-color: #3b82f6;
          box-shadow: 0 0 0 2px rgba(59, 130, 246, 0.4);
          font-weight: 700;
        }

        .dept-icon {
          font-size: 0.95rem;
        }

        .dept-controls-right {
          display: flex;
          align-items: center;
          gap: 8px;
        }

        .tv-launcher-btn {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 6px 12px;
          border-radius: 6px;
          border: 1px solid #059669;
          background: #10b981;
          color: #ffffff;
          font-size: 0.75rem;
          font-weight: 700;
          cursor: pointer;
          transition: background 0.15s;
        }

        .tv-launcher-btn:hover {
          background: #059669;
        }

        .kiosk-fullscreen-btn {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 6px 12px;
          border-radius: 6px;
          border: 1px solid #475569;
          background: #334155;
          color: #f1f5f9;
          font-size: 0.75rem;
          font-weight: 600;
          cursor: pointer;
          transition: background 0.15s;
        }

        .kiosk-fullscreen-btn:hover {
          background: #475569;
        }

        /* Station Kiosk Banner */
        .station-kiosk-banner {
          display: flex;
          align-items: center;
          justify-content: space-between;
          background: linear-gradient(90deg, #1e3a8a, #1e293b);
          color: #ffffff;
          padding: 10px 18px;
          border-bottom: 2px solid #3b82f6;
          gap: 12px;
        }

        .kiosk-pulse-badge {
          background: #dc2626;
          color: #ffffff;
          font-size: 0.7rem;
          font-weight: 800;
          padding: 3px 8px;
          border-radius: 4px;
          letter-spacing: 0.05em;
          animation: pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite;
        }

        @keyframes pulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.6; }
        }

        .kiosk-dept-name {
          font-size: 0.95rem;
          font-weight: 800;
          letter-spacing: 0.02em;
        }

        .kiosk-hint {
          font-size: 0.8rem;
          color: #cbd5e1;
        }

        .kiosk-reset-btn {
          background: rgba(255, 255, 255, 0.15);
          color: #ffffff;
          border: 1px solid rgba(255, 255, 255, 0.3);
          border-radius: 4px;
          padding: 4px 10px;
          font-size: 0.75rem;
          font-weight: 600;
          cursor: pointer;
          transition: background 0.12s;
        }

        .kiosk-reset-btn:hover {
          background: rgba(255, 255, 255, 0.25);
        }
      `}</style>
    </div>
  );
}


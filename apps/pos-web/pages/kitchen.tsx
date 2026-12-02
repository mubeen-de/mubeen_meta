import React, { useState, useEffect, useRef } from "react";
import Head from "next/head";
import { useRouter } from "next/router";
import { authedFetch, useAuthGuard } from "../lib/auth";
import { useKapmetaSocket } from "../lib/useKapmetaSocket";
import { posAudio } from "../lib/posAudio";
import KapMetaHeader from "../components/KapMetaHeader";
import KapMetaKotView, { KotCardData } from "../components/KapMetaKotView";
import KotHistoryView from "../components/KotHistoryView";

interface KOTItem {
  id: string;
  quantity: number;
  notes: string | null;
  course: string | null;
  seatNumber?: number | null;
  servedAt: string | null;
  menuItem: {
    name: string;
  };
}

interface KOTTicket {
  id: string;
  orderId: string;
  ticketNumber: string;
  stationId: string | null;
  stationName: string | null;
  status: "QUEUED" | "PREPARING" | "READY" | "SERVED" | "CANCELLED";
  createdAt: string;
  servedAt: string | null;
  updatedAt?: string | null;
  kotItems: KOTItem[];
  orderType: string;
  channel?: string | null;
  externalOrderId?: string | null;
  orderNumber?: string | null;
  tableNumber: string | null;
  tabletName?: string | null;
  terminalNumber?: string | null;
  waiterName?: string | null;
  slaWarningSeconds: number;
  slaBreachSeconds: number;
}

export default function KitchenMonitor() {
  const router = useRouter();
  const { me, loading: authLoading } = useAuthGuard("kot.read");
  const [tickets, setTickets] = useState<KOTTicket[]>([]);
  const [now, setNow] = useState(Date.now());
  const [incomingAlert, setIncomingAlert] = useState<string | null>(null);
  const [isTvFullscreen, setIsTvFullscreen] = useState(false);
  const knownTicketIdsRef = useRef<Set<string> | null>(null);

  // /kitchen           -> live KDS card board (real-time work surface)
  // /kitchen?view=list -> historical KOT report table (KotHistoryView)
  // The two are different products on the same data, so they get one route and
  // a query param rather than one component doing both: the history screen is
  // then deep-linkable/bookmarkable and Back moves between the two views.
  const isHistoryView = router.query.view === "list";

  const outletName = me?.outlet?.name || "Hotel kapila";
  const outletCode = me?.outlet?.taxNumber ? `R${me.outlet.taxNumber.slice(0, 6)}` : "R327038";

  const stationParam = (router.query.station || router.query.stationId || "") as string;

  const fetchTickets = () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    const url = stationParam
      ? `/kitchen/kot?station=${encodeURIComponent(stationParam)}`
      : "/kitchen/kot";
    authedFetch(url, { signal: controller.signal })
      .then((res) => {
        clearTimeout(timeout);
        if (!res.ok) throw new Error("HTTP error " + res.status);
        return res.json();
      })
      .then((data: KOTTicket[]) => {
        const incoming = Array.isArray(data) ? data : [];
        if (knownTicketIdsRef.current === null) {
          knownTicketIdsRef.current = new Set(incoming.map((t) => t.id));
        } else {
          const newQueued = incoming.filter(
            (t) =>
              !knownTicketIdsRef.current!.has(t.id) &&
              t.status !== "SERVED" &&
              t.status !== "CANCELLED"
          );
          if (newQueued.length > 0) {
            posAudio.playNewKotAlert();
            const first = newQueued[0];
            const firstChannel = (first.channel || "").toUpperCase();
            const tag = first.tableNumber
              ? `Table ${first.tableNumber}`
              : firstChannel === "SWIGGY"
              ? "Swiggy"
              : firstChannel === "ZOMATO"
              ? "Zomato"
              : first.orderType || "Order";
            setIncomingAlert(
              `🔔 New KOT #${first.ticketNumber} (${tag}) received in Kitchen! (${Date.now()})`
            );
          }
          incoming.forEach((t) => knownTicketIdsRef.current!.add(t.id));
        }
        setTickets(incoming);
      })
      .catch(() => {
        clearTimeout(timeout);
      });
  };

  useEffect(() => {
    knownTicketIdsRef.current = null;
    if (authLoading || isHistoryView) return;
    fetchTickets();
  }, [authLoading, isHistoryView, stationParam]);

  // Long-lived socket + backup poller + clock tick
  useKapmetaSocket(
    (payload) => {
      if (payload?.topic === "kot.created" || payload?.topic === "kot.replaced") {
        posAudio.playNewKotAlert();
      }
      fetchTickets();
    },
    !authLoading && !isHistoryView,
    "kitchen"
  );

  useEffect(() => {
    if (authLoading || isHistoryView) return;

    const interval = setInterval(fetchTickets, 10000);
    const clock = setInterval(() => setNow(Date.now()), 1000);

    return () => {
      clearInterval(interval);
      clearInterval(clock);
    };
  }, [authLoading, isHistoryView, stationParam]);

  const handleUpdateStatus = async (ticketId: string, toStatus: "PREPARING" | "READY" | "SERVED") => {
    try {
      const res = await authedFetch(`/kitchen/kot/${ticketId}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ toStatus }),
      });
      if (!res.ok) {
        console.error("Failed to update status, HTTP:", res.status);
      }
      fetchTickets();
    } catch (e) {
      console.error("Failed to update status", e);
    }
  };

  const liveDbTickets: KotCardData[] = tickets.map((t, idx) => {
    let elapsedSeconds = 0;
    const createdMs = new Date(t.createdAt).getTime();
    if (t.status === "SERVED" && t.servedAt) {
      elapsedSeconds = Math.max(0, Math.floor((new Date(t.servedAt).getTime() - createdMs) / 1000));
    } else if (t.status === "CANCELLED" && t.updatedAt) {
      elapsedSeconds = Math.max(0, Math.floor((new Date(t.updatedAt).getTime() - createdMs) / 1000));
    } else {
      elapsedSeconds = Math.max(0, Math.floor((now - createdMs) / 1000));
    }

    const chUpper = (t.channel || "").toUpperCase();
    const ordNumUpper = (t.orderNumber || "").toUpperCase();
    const isSwiggy = chUpper === "SWIGGY" || ordNumUpper.startsWith("SWIGGY-");
    const isZomato = chUpper === "ZOMATO" || ordNumUpper.startsWith("ZOMATO-");

    return {
      id: t.id,
      kotNo: t.ticketNumber || String(idx + 1),
      orderType: isSwiggy
        ? "SWIGGY"
        : isZomato
        ? "ZOMATO"
        : (t.orderType as any) || "PICK_UP",
      orderTypeDisplay: isSwiggy
        ? "Swiggy"
        : isZomato
        ? "Zomato"
        : t.orderType === "DINE_IN"
        ? "Dine In"
        : t.orderType === "DELIVERY"
        ? "Delivery"
        : "Pick Up",
      orderTag: t.tableNumber
        ? (/^\d+$/.test(t.tableNumber) ? `b${t.tableNumber}` : t.tableNumber)
        : t.externalOrderId || t.orderNumber || undefined,
      initialElapsedSeconds: elapsedSeconds,
      biller: t.stationName ? `${t.stationName} Station` : "Kitchen Station",
      tabletName: t.tabletName || (t.terminalNumber ? `Tablet: ${t.terminalNumber}` : "Tablet 1"),
      waiterName: t.waiterName || undefined,
      items: t.kotItems.map((it) => ({
        id: it.id,
        name: it.menuItem?.name || (it as any).name || "Item",
        quantity: it.quantity,
        notes: it.notes,
        seatNumber: it.seatNumber ?? (it as any).seat_number ?? null,
      })),
      status: t.status,
      createdAt: t.createdAt,
      servedAt: t.servedAt,
      updatedAt: t.updatedAt,
    };
  });

  const mappedTickets: KotCardData[] = liveDbTickets;

  return (
    <div className="kapmeta-app-root">
      <Head>
        <title>{outletName} ({outletCode}) - The Finest Restaurant Management Platform</title>
        <meta
          name="description"
          content="KapMeta POS Operations kitchen display system for food preparation tracking."
        />
        <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
      </Head>

      {/* Universal KapMeta Top Header & Window Titlebar */}
      {!isTvFullscreen && (
        <KapMetaHeader
          outletName={outletName}
          outletCode={outletCode}
          hideHamburgerMenu
          onNewOrder={() => {
            window.location.href = "/";
          }}
        />
      )}

      {/* Main body: live KDS board, or the historical KOT report table */}
      {isHistoryView ? (
        <KotHistoryView
          onBackToBoard={() => router.push("/kitchen")}
          onBackToPos={() => {
            window.location.href = "/";
          }}
        />
      ) : (
        <KapMetaKotView
          initialTickets={mappedTickets}
          incomingAlert={incomingAlert}
          onUpdateStatus={handleUpdateStatus}
          onMarkFoodReady={(id) => {
            handleUpdateStatus(id, "READY");
          }}
          onBackToPos={() => {
            window.location.href = "/";
          }}
          onOpenKotList={() => router.push("/kitchen?view=list")}
          onFullscreenChange={setIsTvFullscreen}
        />
      )}

      <style jsx global>{`
        body {
          margin: 0;
          padding: 0;
          font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
          background: var(--bg-subtle);
          overflow: hidden;
        }
        * {
          box-sizing: border-box;
        }
      `}</style>
    </div>
  );
}

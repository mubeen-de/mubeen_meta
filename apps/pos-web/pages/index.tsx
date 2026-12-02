import React, { useState, useEffect } from "react";
import Head from "next/head";
import { useRouter } from "next/router";
import { useAuthGuard } from "../lib/auth";
import KapMetaHeader from "../components/KapMetaHeader";
import TableViewFloor from "../components/TableViewFloor";
import PosBillingView from "../components/PosBillingView";

export default function POSIndexPage() {
  const { me, loading: authLoading } = useAuthGuard("order.create");
  const router = useRouter();

  const outlet = me?.outlet ?? null;
  const outletName = outlet?.name || (authLoading ? "Loading..." : "Hotel Kapila");
  const outletCode = outlet?.taxNumber ? `R${outlet.taxNumber.slice(0, 6)}` : "R327038";

  // Check router query to see if we should display billing or floor
  const [viewMode, setViewMode] = useState<"FLOOR" | "BILLING">("FLOOR");
  const [selectedTable, setSelectedTable] = useState<string>("A1");
  const [selectedTableId, setSelectedTableId] = useState<string>("");
  const [selectedOrderId, setSelectedOrderId] = useState<string>("");
  const [selectedOrderMode, setSelectedOrderMode] = useState<"DINE_IN" | "DELIVERY" | "PICKUP">("DINE_IN");
  const [newOrderSeq, setNewOrderSeq] = useState(0);
  const [inspectMode, setInspectMode] = useState<boolean>(false);

  useEffect(() => {
    if (!router.isReady) return;
    if (router.query.orderId) {
      setSelectedOrderId(String(router.query.orderId));
      setInspectMode(String(router.query.inspect || "") === "1");
      setSelectedTable("Direct");
      setSelectedTableId("");
      setViewMode("BILLING");
    } else if (router.query.table) {
      setSelectedOrderId("");
      setInspectMode(false);
      setSelectedTable(String(router.query.table));
      setSelectedTableId(router.query.tableId ? String(router.query.tableId) : "");
      setViewMode("BILLING");
    } else if (router.query.mode) {
      setSelectedOrderId("");
      setInspectMode(false);
      const mode = String(router.query.mode).toUpperCase();
      if (mode === "DELIVERY" || mode === "PICKUP" || mode === "DINE_IN") {
        setSelectedOrderMode(mode as any);
      }
      setViewMode("BILLING");
    } else {
      setSelectedOrderId("");
      setInspectMode(false);
      setSelectedTableId("");
      setViewMode("FLOOR");
    }
  }, [router.isReady, router.query]);

  const handleNewOrder = () => {
    setSelectedOrderId("");
    setInspectMode(false);
    setSelectedTable("Direct");
    setSelectedTableId("");
    setSelectedOrderMode("PICKUP");
    setViewMode("BILLING");
    setNewOrderSeq((n) => n + 1);
    router.replace("/", undefined, { shallow: true });
  };

  const handleSelectTableFromFloor = (table: any) => {
    setSelectedOrderId("");
    setSelectedTable(table.tableNumber);
    setSelectedTableId(table.id);
    setSelectedOrderMode("DINE_IN");
    setViewMode("BILLING");
  };

  if (authLoading) {
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "var(--bg-base)" }}>
        <div style={{ textAlign: "center", color: "var(--text-secondary)" }}>
          <div style={{ fontSize: "2rem", marginBottom: "8px" }}>⏳</div>
          <div>Loading kapMeta POS Register...</div>
        </div>
      </div>
    );
  }

  return (
    <div className="kapmeta-app-root">
      <Head>
        <title>{outletName} - KapMeta POS Management Platform</title>
        <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
      </Head>

      {/* Universal Top Header */}
      <KapMetaHeader
        outletName={outletName}
        outletCode={outletCode}
        onNewOrder={handleNewOrder}
      />

      {/* Main View Area */}
      {viewMode === "FLOOR" ? (
        <TableViewFloor
          onSelectTable={handleSelectTableFromFloor}
          onNavigateDelivery={() => {
            setSelectedOrderMode("DELIVERY");
            setViewMode("BILLING");
          }}
          onNavigatePickup={() => {
            setSelectedOrderMode("PICKUP");
            setViewMode("BILLING");
          }}
        />
      ) : (
        <PosBillingView
          key={`billing-${newOrderSeq}`}
          initialTable={selectedTable}
          initialTableId={selectedTableId}
          initialOrderId={selectedOrderId}
          initialMode={selectedOrderMode}
          isInspectMode={inspectMode}
          onBackToTables={() => {
            setSelectedOrderId("");
            setInspectMode(false);
            setSelectedTableId("");
            setViewMode("FLOOR");
            router.replace("/", undefined, { shallow: true });
          }}
        />
      )}

      <style jsx global>{`
        body {
          margin: 0;
          padding: 0;
          font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
          background: var(--bg-base);
          overflow-x: hidden;
        }
        * {
          box-sizing: border-box;
        }
      `}</style>
    </div>
  );
}

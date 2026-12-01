import React, { useState, useEffect } from "react";
import { fetchSystemNetworkInfo, getApiBase, type NetworkAdapterInfo } from "../lib/auth";

interface LanServerDiscoveryModalProps {
  onClose: () => void;
  onServerConfigured: (ip: string) => void;
}

export default function LanServerDiscoveryModal({
  onClose,
  onServerConfigured,
}: LanServerDiscoveryModalProps) {
  const [serverIp, setServerIp] = useState("");
  const [testing, setTesting] = useState(false);
  const [pingStatus, setPingStatus] = useState<string | null>(null);
  const [interfaces, setInterfaces] = useState<NetworkAdapterInfo[]>([]);
  const [mdnsHost, setMdnsHost] = useState<string | null>(null);

  useEffect(() => {
    const saved = localStorage.getItem("kapmeta_lan_server_ip");
    if (saved) {
      setServerIp(saved);
    } else if (typeof window !== "undefined") {
      const base = getApiBase();
      setServerIp(base === "/api-proxy" ? `${window.location.protocol}//${window.location.hostname}:4001` : base);
    }

    fetchSystemNetworkInfo().then((info) => {
      if (info?.interfaces) setInterfaces(info.interfaces);
      if (info?.mdnsHost) setMdnsHost(info.mdnsHost);
    });
  }, []);

  const normalizeEndpoint = (raw: string) => {
    const trimmed = raw.trim().replace(/\/+$/, "");
    if (!trimmed) return "";
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
    try {
      const u = new URL(withProto);
      if (!u.port) u.port = "4001";
      return u.origin;
    } catch {
      return withProto;
    }
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setPingStatus(null);
    const target = normalizeEndpoint(serverIp);
    try {
      const start = Date.now();
      const res = target ? await fetch(`${target}/health`, { method: "GET" }).catch(() => null) : null;
      const latency = Date.now() - start;
      if (res && res.ok) {
        setPingStatus(`✓ Connected directly on port 4001 (${latency}ms)`);
      } else {
        // Test same-origin /api-proxy fallback via port 4444
        const proxyStart = Date.now();
        const proxyRes = await fetch("/api-proxy/health", { method: "GET" }).catch(() => null);
        const proxyLatency = Date.now() - proxyStart;
        if (proxyRes && proxyRes.ok) {
          setPingStatus(`✓ Reachable via Port 4444 Proxy (${proxyLatency}ms). Direct port 4001 may be blocked by firewall, but POS & Orders will auto-route via 4444.`);
        } else {
          setPingStatus("⚠️ Could not reach server IP on Wi-Fi or Wired LAN. Check that POS Server is running and on the same network.");
        }
      }
    } catch {
      setPingStatus("⚠️ Could not reach server IP on local Wi-Fi / LAN.");
    } finally {
      setTesting(false);
    }
  };

  const handleSave = () => {
    const normalized = normalizeEndpoint(serverIp);
    if (normalized) {
      localStorage.setItem("kapmeta_lan_server_ip", normalized);
      onServerConfigured(normalized);
    } else {
      localStorage.removeItem("kapmeta_lan_server_ip");
      onServerConfigured("Auto (Browser Host)");
    }
    onClose();
  };

  const handleResetAuto = () => {
    localStorage.removeItem("kapmeta_lan_server_ip");
    const autoUrl =
      typeof window !== "undefined"
        ? `${window.location.protocol}//${window.location.hostname}:4001`
        : "http://localhost:4001";
    setServerIp(autoUrl);
    setPingStatus("Reset to Auto mode — automatically uses whichever Wi-Fi or Wired LAN IP this device opened.");
  };

  return (
    <div className="lan-modal-backdrop" onClick={onClose}>
      <div className="lan-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <span style={{ fontSize: "1.25rem", color: "#2563eb" }}>🌐</span>
            <h3 style={{ margin: 0, fontSize: "1.125rem", fontWeight: 700 }}>Wi-Fi &amp; Wired LAN Server Discovery</h3>
          </div>
          <button className="close-btn" onClick={onClose}>✕</button>
        </div>

        <p style={{ margin: "8px 0 12px 0", fontSize: "0.8125rem", color: "#94a3b8" }}>
          Automatically uses the Wi-Fi or Wired LAN IP you opened this page on. Select a detected interface below if you want to pin a specific endpoint.
        </p>

        {(interfaces.length > 0 || mdnsHost) && (
          <div style={{ marginBottom: "14px" }}>
            <div style={{ fontSize: "0.75rem", fontWeight: 700, color: "#cbd5e1", marginBottom: "6px" }}>
              Active Server Interfaces (1-Click Select):
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
              {interfaces.map((iface) => (
                <button
                  key={`${iface.name}-${iface.ip}`}
                  type="button"
                  onClick={() => setServerIp(iface.apiUrl)}
                  style={{
                    background: serverIp === iface.apiUrl ? "#1d4ed8" : "#0f172a",
                    color: "#e2e8f0",
                    border: "1px solid #334155",
                    borderRadius: "6px",
                    padding: "5px 9px",
                    fontSize: "0.75rem",
                    fontWeight: 700,
                    cursor: "pointer",
                    fontFamily: "monospace",
                  }}
                >
                  {iface.type === "WIFI" ? "📶 Wi-Fi" : iface.type === "LAN" ? "🔌 LAN" : "🌐 Net"}: {iface.ip}
                </button>
              ))}
              {mdnsHost && (
                <button
                  type="button"
                  onClick={() => setServerIp(`http://${mdnsHost}:4001`)}
                  style={{
                    background: serverIp === `http://${mdnsHost}:4001` ? "#1d4ed8" : "#0f172a",
                    color: "#93c5fd",
                    border: "1px solid #334155",
                    borderRadius: "6px",
                    padding: "5px 9px",
                    fontSize: "0.75rem",
                    fontWeight: 700,
                    cursor: "pointer",
                    fontFamily: "monospace",
                  }}
                >
                  🏷️ {mdnsHost}
                </button>
              )}
            </div>
          </div>
        )}

        <div className="form-group">
          <label style={{ fontSize: "0.8125rem", fontWeight: 600, color: "#cbd5e1" }}>
            Master POS API Endpoint (leave Auto or enter IP):
          </label>
          <input
            type="text"
            className="input-field"
            value={serverIp}
            onChange={(e) => setServerIp(e.target.value)}
            placeholder="http://192.168.0.127:4001"
          />
        </div>

        {pingStatus && (
          <div style={{ marginTop: "12px", padding: "8px 12px", background: "#0f172a", color: "#e2e8f0", border: "1px solid #334155", borderRadius: "6px", fontSize: "0.8125rem" }}>
            {pingStatus}
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", marginTop: "22px", flexWrap: "wrap" }}>
          <div style={{ display: "flex", gap: "6px" }}>
            <button
              type="button"
              className="btn-test"
              onClick={handleTestConnection}
              disabled={testing}
            >
              {testing ? "Testing..." : "Test Connection"}
            </button>
            <button
              type="button"
              className="btn-test"
              onClick={handleResetAuto}
              title="Clear custom override and use automatic browser host"
            >
              Auto
            </button>
          </div>
          <div style={{ display: "flex", gap: "8px" }}>
            <button type="button" className="btn-cancel" onClick={onClose}>Cancel</button>
            <button type="button" className="btn-save" onClick={handleSave}>Save Endpoint</button>
          </div>
        </div>
      </div>

      <style jsx>{`
        .lan-modal-backdrop {
          position: fixed;
          top: 0;
          left: 0;
          width: 100vw;
          height: 100vh;
          background: rgba(11, 19, 43, 0.8);
          backdrop-filter: blur(4px);
          z-index: 250;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .lan-modal-card {
          background: var(--bg-card, #111c38);
          border: 1px solid var(--border-strong, #334155);
          color: var(--text-primary, #f8fafc);
          padding: 24px;
          border-radius: 12px;
          width: 90%;
          max-width: 460px;
          box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.5);
        }
        .modal-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
        }
        .close-btn {
          background: transparent;
          border: none;
          font-size: 1.1rem;
          cursor: pointer;
          color: var(--text-secondary, #94a3b8);
        }
        .input-field {
          width: 100%;
          padding: 9px 12px;
          border: 1px solid var(--border-strong, #334155);
          background: var(--bg-subtle, #070d1e);
          color: var(--text-primary, #f8fafc);
          border-radius: 6px;
          margin-top: 6px;
          font-size: 0.875rem;
          outline: none;
        }
        .input-field:focus {
          border-color: #3b82f6;
        }
        .btn-test {
          background: var(--btn-normal-bg, #1e293b);
          color: var(--btn-normal-text, #94a3b8);
          border: 1px solid var(--btn-normal-border, #334155);
          padding: 8px 14px;
          border-radius: 6px;
          font-weight: 600;
          font-size: 0.8125rem;
          cursor: pointer;
          transition: background 0.15s;
        }
        .btn-test:hover {
          background: var(--btn-normal-hover, #334155);
          color: #f8fafc;
        }
        .btn-cancel {
          background: var(--btn-cancel-bg, #334155);
          color: var(--btn-cancel-text, #cbd5e1);
          border: 1px solid var(--btn-cancel-border, #475569);
          padding: 8px 16px;
          border-radius: 6px;
          font-weight: 600;
          font-size: 0.8125rem;
          cursor: pointer;
          transition: background 0.15s;
        }
        .btn-cancel:hover {
          background: var(--btn-cancel-hover, #475569);
        }
        .btn-save {
          background: var(--btn-primary-bg, #2563eb);
          color: var(--btn-primary-text, #ffffff);
          border: 1px solid var(--btn-primary-border, #3b82f6);
          padding: 8px 18px;
          border-radius: 6px;
          font-weight: 600;
          font-size: 0.8125rem;
          cursor: pointer;
          transition: background 0.15s;
        }
        .btn-save:hover {
          background: var(--btn-primary-hover, #1d4ed8);
        }
      `}</style>
    </div>
  );
}

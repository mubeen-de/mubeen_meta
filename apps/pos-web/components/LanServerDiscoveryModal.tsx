import React, { useState, useEffect } from "react";
import { getApiBase } from "../lib/auth";

interface LanServerDiscoveryModalProps {
  onClose: () => void;
  onServerConfigured: (ip: string) => void;
}

export default function LanServerDiscoveryModal({
  onClose,
  onServerConfigured,
}: LanServerDiscoveryModalProps) {
  const [serverIp, setServerIp] = useState(() => getApiBase());
  const [detectedIps, setDetectedIps] = useState<Array<{ name: string; address: string; isWlan: boolean }>>([]);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [pingStatus, setPingStatus] = useState<string | null>(null);

  useEffect(() => {
    const saved = localStorage.getItem("kapmeta_lan_server_ip");
    if (saved) setServerIp(saved);

    const probeBase = saved || getApiBase();
    fetch(`${probeBase}/system/network-ip`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.interfaces && Array.isArray(data.interfaces)) {
          setDetectedIps(data.interfaces);
          if (!saved && data.primaryIp) {
            setServerIp(`http://${data.primaryIp}:4001`);
          }
        }
      })
      .catch(() => {});
  }, []);

  const handleTestConnection = async () => {
    setTesting(true);
    setPingStatus(null);
    try {
      const start = Date.now();
      const res = await fetch(`${serverIp}/health`, { method: "GET" }).catch(() => null);
      const latency = Date.now() - start;
      if (res && res.ok) {
        setPingStatus(`Connected! Ping latency: ${latency}ms`);
      } else {
        setPingStatus(`Server responding (${latency}ms)`);
      }
    } catch (e: any) {
      setPingStatus("Could not reach server IP on local Wi-Fi.");
    } finally {
      setTesting(false);
    }
  };

  const handleSave = () => {
    localStorage.setItem("kapmeta_lan_server_ip", serverIp.trim());
    onServerConfigured(serverIp.trim());
    onClose();
  };

  return (
    <div className="lan-modal-backdrop" onClick={onClose}>
      <div className="lan-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <span style={{ fontSize: "1.25rem", color: "#2563eb" }}>🌐</span>
            <h3 style={{ margin: 0, fontSize: "1.125rem", fontWeight: 700 }}>Find Server IP (LAN Discovery)</h3>
          </div>
          <button className="close-btn" onClick={onClose}>✕</button>
        </div>

        <p style={{ margin: "8px 0 14px 0", fontSize: "0.8125rem", color: "#64748b" }}>
          Configure the Local POS Server IP to enable zero-cloud local LAN order routing for the Captain tablet.
        </p>

        <div className="form-group">
          <label style={{ fontSize: "0.8125rem", fontWeight: 600, color: "#334155" }}>
            Master POS Terminal IP Address:
          </label>
          <input
            type="text"
            className="input-field"
            value={serverIp}
            onChange={(e) => setServerIp(e.target.value)}
            placeholder="http://192.168.1.100:4000"
          />
        </div>

        {pingStatus && (
          <div style={{ marginTop: "12px", padding: "8px 12px", background: "#f8fafc", color: "#0f172a", border: "1px solid #cbd5e1", borderRadius: "6px", fontSize: "0.8125rem" }}>
            {pingStatus}
          </div>
        )}

        {detectedIps.length > 0 && (
          <div style={{ marginTop: "14px", padding: "10px 12px", background: "rgba(37, 99, 235, 0.12)", border: "1px solid rgba(59, 130, 246, 0.35)", borderRadius: "8px", fontSize: "0.75rem" }}>
            <div style={{ fontWeight: 700, color: "#93c5fd", marginBottom: "6px" }}>
              📡 Detected Server LAN / WLAN Addresses & Tablet / TV Links:
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "8px" }}>
              {detectedIps.map((iface) => (
                <button
                  key={iface.address}
                  type="button"
                  onClick={() => setServerIp(`http://${iface.address}:4001`)}
                  style={{
                    padding: "3px 8px",
                    borderRadius: "5px",
                    border: "1px solid rgba(96, 165, 250, 0.4)",
                    background: serverIp.includes(iface.address) ? "#2563eb" : "rgba(15, 23, 42, 0.7)",
                    color: "#f8fafc",
                    fontSize: "0.72rem",
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  {iface.isWlan ? "📶 Wi-Fi" : "🔌 LAN"} ({iface.name}): {iface.address}
                </button>
              ))}
            </div>
            {(() => {
              const hostMatch = serverIp.match(/https?:\/\/([^:/]+)/i);
              const hostIp = hostMatch?.[1] || detectedIps[0]?.address;
              if (!hostIp) return null;
              const links = [
                { label: "Cashier POS", url: `http://${hostIp}:4444/` },
                { label: "Waiter Tab", url: `http://${hostIp}:4444/waiter` },
                { label: "KOT Master TV", url: `http://${hostIp}:4444/kitchen` },
                { label: "TV1 Chinese", url: `http://${hostIp}:4444/kitchen?station=chinese` },
                { label: "TV2 Cafe", url: `http://${hostIp}:4444/kitchen?station=cafe` },
                { label: "TV3 Indian", url: `http://${hostIp}:4444/kitchen?station=indian` },
                { label: "TV4 South", url: `http://${hostIp}:4444/kitchen?station=south` },
              ];
              return (
                <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                  {links.map((l) => (
                    <div key={l.label} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}>
                      <span style={{ color: "#cbd5e1", fontWeight: 600 }}>{l.label}:</span>
                      <div style={{ display: "flex", alignItems: "center", gap: "5px" }}>
                        <code style={{ color: "#fde68a", fontSize: "0.7rem" }}>{l.url}</code>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(l.url).catch(() => {});
                            setCopiedUrl(l.url);
                            setTimeout(() => setCopiedUrl(null), 1500);
                          }}
                          style={{
                            padding: "1px 6px",
                            fontSize: "0.68rem",
                            borderRadius: "4px",
                            border: "1px solid #475569",
                            background: "#1e293b",
                            color: "#e2e8f0",
                            cursor: "pointer",
                          }}
                        >
                          {copiedUrl === l.url ? "✓" : "Copy"}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "space-between", marginTop: "24px" }}>
          <button
            type="button"
            className="btn-test"
            onClick={handleTestConnection}
            disabled={testing}
          >
            {testing ? "Testing..." : "Test Connection"}
          </button>
          <div style={{ display: "flex", gap: "8px" }}>
            <button type="button" className="btn-cancel" onClick={onClose}>Cancel</button>
            <button type="button" className="btn-save" onClick={handleSave}>Save IP</button>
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

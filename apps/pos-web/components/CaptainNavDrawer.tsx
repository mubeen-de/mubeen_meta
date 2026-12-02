import React from "react";
import Link from "next/link";

interface CaptainNavDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  hideAdminNav?: boolean;
  outletName?: string;
  stationCode?: string;
  appVersion?: string;
  staffName?: string;
  unsuccessfulCount?: number;
  onNewKot: () => void;
  onOpenUnsuccessfulModal: () => void;
  onSyncData: () => void;
  onUpdateMenu: () => void;
  onOpenServerIpModal: () => void;
  onOpenCashTipsCalculator?: () => void;
  onOpenShiftStats?: () => void;
  onOpenStationModal?: () => void;
  onOpenSettings: () => void;
  onLogout?: () => void;
}

export default function CaptainNavDrawer({
  isOpen,
  onClose,
  hideAdminNav = false,
  outletName = "",
  stationCode = "",
  appVersion = "",
  staffName,
  unsuccessfulCount = 0,
  onNewKot,
  onOpenUnsuccessfulModal,
  onSyncData,
  onUpdateMenu,
  onOpenServerIpModal,
  onOpenCashTipsCalculator,
  onOpenShiftStats,
  onOpenStationModal,
  onOpenSettings,
  onLogout,
}: CaptainNavDrawerProps) {
  if (!isOpen) return null;

  return (
    <div className="captain-drawer-backdrop" onClick={onClose}>
      <div className="captain-drawer-panel" onClick={(e) => e.stopPropagation()}>
        {/* Captain Brand Header */}
        <div className="captain-drawer-header">
          <div className="brand-badge-box">
            <div className="brand-logo-icon">
              🍽️
            </div>
            <div className="brand-titles">
              <div className="brand-title">KAPMETA</div>
              <div className="brand-subtitle">CAPTAIN TABLET</div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="btn-close-drawer"
              title="Close Drawer"
            >
              ✕
            </button>
          </div>

          <div className="captain-meta-info">
            <div className="version-station-row">
              <span className="version-text">{appVersion}</span>
              <button
                type="button"
                onClick={() => {
                  if (onOpenStationModal) onOpenStationModal();
                  onClose();
                }}
                className="station-badge"
                style={{ cursor: "pointer", border: "none", background: "inherit" }}
                title="Click to change Captain Station"
              >
                ● Station {stationCode} ✏️
              </button>
            </div>
            <div className="outlet-name-text">
              <span className="hotel-icon">🏨</span> {outletName}
            </div>
          </div>
        </div>

        {/* Action Menu List */}
        <div className="captain-menu-list">
          <button
            type="button"
            className="menu-item-btn"
            onClick={() => {
              onNewKot();
              onClose();
            }}
          >
            <span className="menu-icon">📝</span>
            <span className="menu-label">New KOT</span>
          </button>

          <button
            type="button"
            className="menu-item-btn"
            onClick={() => {
              if (onOpenShiftStats) onOpenShiftStats();
              onClose();
            }}
          >
            <span className="menu-icon">📊</span>
            <span className="menu-label">My Shift & Tax Stats</span>
          </button>

          <button
            type="button"
            className="menu-item-btn"
            onClick={() => {
              if (onOpenCashTipsCalculator) onOpenCashTipsCalculator();
              onClose();
            }}
          >
            <span className="menu-icon">💰</span>
            <span className="menu-label">Shift Cash & Tips</span>
          </button>

          <button
            type="button"
            className="menu-item-btn"
            onClick={() => {
              onOpenUnsuccessfulModal();
              onClose();
            }}
          >
            <span className="menu-icon">⚠️</span>
            <span className="menu-label">Unsuccessful KOT</span>
            {unsuccessfulCount > 0 && (
              <span className="unsuccessful-badge">{unsuccessfulCount}</span>
            )}
          </button>

          <button
            type="button"
            className="menu-item-btn"
            onClick={() => {
              onSyncData();
              onClose();
            }}
          >
            <span className="menu-icon">🔄</span>
            <span className="menu-label">Sync Data</span>
          </button>

          <button
            type="button"
            className="menu-item-btn"
            onClick={() => {
              onUpdateMenu();
              onClose();
            }}
          >
            <span className="menu-icon">🍴</span>
            <span className="menu-label">Update Menu</span>
          </button>

          <button
            type="button"
            className="menu-item-btn"
            onClick={() => {
              onOpenServerIpModal();
              onClose();
            }}
          >
            <span className="menu-icon">🌐</span>
            <span className="menu-label">Find Server IP</span>
          </button>

          {onOpenStationModal && (
            <button
              type="button"
              className="menu-item-btn"
              onClick={() => {
                onOpenStationModal();
                onClose();
              }}
            >
              <span className="menu-icon">📱</span>
              <span className="menu-label">Change Station ({stationCode})</span>
            </button>
          )}

          <button
            type="button"
            className="menu-item-btn"
            onClick={() => {
              onOpenSettings();
              onClose();
            }}
          >
            <span className="menu-icon">⚙️</span>
            <span className="menu-label">Station Settings</span>
          </button>

          {!hideAdminNav && (
            <>
              <div style={{ height: "1px", background: "rgba(255,255,255,0.12)", margin: "8px 0" }} />

              <Link href="/" className="menu-item-btn" onClick={onClose} style={{ textDecoration: "none" }}>
                <span className="menu-icon">🖥️</span>
                <span className="menu-label">POS Terminal Floor</span>
              </Link>

              <Link href="/kitchen" className="menu-item-btn" onClick={onClose} style={{ textDecoration: "none" }}>
                <span className="menu-icon">👨‍🍳</span>
                <span className="menu-label">Kitchen Display (KDS)</span>
              </Link>

              <Link href="/orders?tab=live" className="menu-item-btn" onClick={onClose} style={{ textDecoration: "none" }}>
                <span className="menu-icon">⚡</span>
                <span className="menu-label">Live Orders Register</span>
              </Link>

              <Link href="/admin?tab=daily-ops" className="menu-item-btn" onClick={onClose} style={{ textDecoration: "none" }}>
                <span className="menu-icon">📊</span>
                <span className="menu-label">Daily Operations Hub</span>
              </Link>
            </>
          )}
        </div>

        {/* Drawer Footer: Staff Profile & Logout */}
        <div className="captain-drawer-footer">
          {staffName && (
            <div className="staff-profile-chip">
              <span className="staff-avatar">🧑‍🍳</span>
              <div className="staff-details">
                <span className="staff-label">Logged In Waiter</span>
                <span className="staff-name">{staffName}</span>
              </div>
            </div>
          )}

          {onLogout && (
            <button
              type="button"
              className="btn-logout-drawer"
              onClick={() => {
                onClose();
                onLogout();
              }}
            >
              <span className="logout-icon">🚪</span>
              <span>Log Out / End Shift</span>
            </button>
          )}
        </div>
      </div>

      <style jsx>{`
        .captain-drawer-backdrop {
          position: fixed;
          top: 0;
          left: 0;
          width: 100vw;
          height: 100vh;
          background: rgba(0, 0, 0, 0.45);
          backdrop-filter: blur(2px);
          z-index: 200;
          display: flex;
        }

        .captain-drawer-panel {
          width: 300px;
          height: 100%;
          background: #3e3e3e;
          border-right: 1px solid #4a4a4a;
          box-shadow: 8px 0 30px rgba(0, 0, 0, 0.4);
          display: flex;
          flex-direction: column;
          animation: slideDrawer 0.22s cubic-bezier(0.16, 1, 0.3, 1);
        }

        .captain-drawer-header {
          padding: 18px 18px 14px 18px;
          background: #383838;
          border-bottom: 1px solid #4a4a4a;
        }

        .brand-badge-box {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
        }
        .brand-logo-icon {
          width: 38px;
          height: 38px;
          background: #d32f2f;
          border-radius: 8px;
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 1.25rem;
          box-shadow: 0 2px 8px rgba(211, 47, 47, 0.35);
        }
        .brand-titles {
          display: flex;
          flex-direction: column;
          flex: 1;
        }
        .brand-title {
          font-size: 0.9rem;
          font-weight: 800;
          color: #ffffff;
          letter-spacing: 0.4px;
        }
        .brand-subtitle {
          font-size: 0.6875rem;
          font-weight: 700;
          color: #d4d4d4;
          letter-spacing: 0.8px;
        }
        .btn-close-drawer {
          background: transparent;
          border: none;
          color: #d4d4d4;
          font-size: 1.125rem;
          cursor: pointer;
          padding: 4px 6px;
          border-radius: 4px;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .btn-close-drawer:hover {
          color: #ffffff;
          background: #4a4a4a;
        }

        .captain-meta-info {
          margin-top: 12px;
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .version-station-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          font-size: 0.6875rem;
          color: #d4d4d4;
        }
        .station-badge {
          color: #fde047;
          font-weight: 700;
        }
        .outlet-name-text {
          font-size: 0.75rem;
          font-weight: 600;
          color: #ffffff;
          display: flex;
          align-items: center;
          gap: 6px;
        }

        .captain-menu-list {
          padding: 8px;
          display: flex;
          flex-direction: column;
          gap: 2px;
          flex: 1;
          overflow-y: auto;
        }

        .menu-item-btn {
          display: flex;
          align-items: center;
          gap: 12px;
          padding: 12px 14px;
          background: transparent;
          border: none;
          border-left: 4px solid transparent;
          border-radius: 6px;
          color: #ffffff;
          font-size: 0.875rem;
          font-weight: 500;
          cursor: pointer;
          text-align: left;
          width: 100%;
          transition: background 0.12s;
          position: relative;
        }
        .menu-item-btn:hover {
          background: #4a4a4a;
          color: #ffffff;
        }

        .menu-icon {
          font-size: 1.1rem;
        }
        .menu-label {
          flex: 1;
        }

        .unsuccessful-badge {
          background: #dc2626;
          color: #ffffff;
          font-size: 0.6875rem;
          font-weight: 800;
          padding: 2px 7px;
          border-radius: 999px;
        }

        .captain-drawer-footer {
          padding: 12px 14px;
          border-top: 1px solid #525252;
          background: #383838;
          display: flex;
          flex-direction: column;
          gap: 10px;
        }

        .staff-profile-chip {
          display: flex;
          align-items: center;
          gap: 10px;
          background: #333333;
          padding: 8px 12px;
          border-radius: 8px;
          border: 1px solid #4a4a4a;
        }
        .staff-avatar {
          font-size: 1.25rem;
        }
        .staff-details {
          display: flex;
          flex-direction: column;
        }
        .staff-label {
          font-size: 0.625rem;
          color: #d4d4d4;
          font-weight: 600;
          text-transform: uppercase;
        }
        .staff-name {
          font-size: 0.8125rem;
          color: #ffffff;
          font-weight: 700;
        }

        .btn-logout-drawer {
          background: #7f1d1d;
          border: 1px solid #b91c1c;
          color: #fecaca;
          font-size: 0.8125rem;
          font-weight: 700;
          padding: 10px 14px;
          border-radius: 10px;
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 8px;
          transition: all 0.15s;
          box-shadow: 0 2px 6px rgba(185, 28, 28, 0.2);
        }
        .btn-logout-drawer:hover {
          background: #991b1b;
          color: #ffffff;
          border-color: #ef4444;
        }
        .logout-icon {
          font-size: 1rem;
        }

        @keyframes slideDrawer {
          from { transform: translateX(-100%); }
          to { transform: translateX(0); }
        }
      `}</style>
    </div>
  );
}

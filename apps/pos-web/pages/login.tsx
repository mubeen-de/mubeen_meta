import React, { useState, useEffect } from "react";
import Head from "next/head";
import { useRouter } from "next/router";
import { login, logout } from "../lib/auth";
import CaptainPinLoginModal from "../components/CaptainPinLoginModal";
import ForgotPasswordModal from "../components/ForgotPasswordModal";

// Human-readable messages for LoginFailure["reason"] (packages/shared-types/auth.ts).
const ERROR_MESSAGES: Record<string, string> = {
  INVALID_CREDENTIALS: "Incorrect email or password. Please try again.",
  USER_INACTIVE: "This account has been deactivated. Contact your outlet admin.",
  NO_OUTLET_ACCESS: "This account has no access to the outlet you entered.",
  NETWORK_ERROR: "Cannot reach API server (port 4001). Make sure the backend is running.",
  LOGIN_FAILED: "Login failed. Please verify credentials and try again.",
};

interface DepartmentWindow {
  key: string;
  department: "WAITER" | "CHEF" | "CASHIER" | "ADMIN";
  label: string;
  subtitle: string;
  icon: string;
  targetPath: string;
  accent: string;
}

const DEPARTMENT_WINDOWS: DepartmentWindow[] = [
  {
    key: "waiter-1",
    department: "WAITER",
    label: "Waiter 1 (CP1)",
    subtitle: "Floor Captain Terminal 1",
    icon: "🍽️",
    targetPath: "/waiter",
    accent: "#4f46e5",
  },
  {
    key: "waiter-2",
    department: "WAITER",
    label: "Waiter 2 (CP2)",
    subtitle: "Floor Captain Terminal 2",
    icon: "🍽️",
    targetPath: "/waiter",
    accent: "#4f46e5",
  },
  {
    key: "waiter-3",
    department: "WAITER",
    label: "Waiter 3 (CP3)",
    subtitle: "Floor Captain Terminal 3",
    icon: "🍽️",
    targetPath: "/waiter",
    accent: "#4f46e5",
  },
  {
    key: "waiter-4",
    department: "WAITER",
    label: "Waiter 4 (CP4)",
    subtitle: "Floor Captain Terminal 4",
    icon: "🍽️",
    targetPath: "/waiter",
    accent: "#4f46e5",
  },
  {
    key: "chef",
    department: "CHEF",
    label: "Kitchen / Chef",
    subtitle: "Kitchen Display (KDS)",
    icon: "👨‍🍳",
    targetPath: "/kitchen",
    accent: "#d97706",
  },
  {
    key: "cashier",
    department: "CASHIER",
    label: "Cashier / Biller",
    subtitle: "POS Billing & Settlement",
    icon: "💳",
    targetPath: "/",
    accent: "#059669",
  },
  {
    key: "admin",
    department: "ADMIN",
    label: "Admin / Manager",
    subtitle: "Outlet Control & Reports",
    icon: "🛡️",
    targetPath: "/admin",
    accent: "#dc2626",
  },
];

export default function LoginPage() {
  const router = useRouter();
  const [selectedWindow, setSelectedWindow] = useState<DepartmentWindow | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [outletId, setOutletId] = useState("11111111-1111-1111-1111-111111111111");
  const [error, setError] = useState<string | null>(null);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [isPinModalOpen, setIsPinModalOpen] = useState(false);
  const [isForgotPasswordModalOpen, setIsForgotPasswordModalOpen] = useState(false);

  useEffect(() => {
    if (router.query.reason === "session_transferred") {
      setError("⚠️ Session transferred: Your account was logged in from another device. Please sign in again.");
    }
  }, [router.query.reason]);

  const openDepartmentWindow = (win: DepartmentWindow) => {
    setSelectedWindow(win);
    setEmail("");
    setPassword("");
    setError(null);
    setErrorDetail(null);
    setNotice(null);
  };

  const performLogin = async (eMail: string, pass: string, outId: string, targetPath = "/") => {
    setError(null);
    setErrorDetail(null);
    setNotice(`Authenticating ${eMail}...`);
    setSubmitting(true);

    const result = await login(eMail, pass, outId);

    if (result.ok === false) {
      const friendlyMsg = ERROR_MESSAGES[result.error] ?? ERROR_MESSAGES.LOGIN_FAILED;
      setError(friendlyMsg);
      if (!ERROR_MESSAGES[result.error]) {
        setErrorDetail(`Error code: ${result.error}`);
      }
      setNotice(null);
      setSubmitting(false);
      return;
    }

    setNotice("✓ Login successful! Redirecting...");
    setTimeout(() => {
      window.location.href = targetPath;
    }, 400);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = selectedWindow?.targetPath || "/";
    await performLogin(email.trim(), password, outletId.trim(), target);
  };

  return (
    <div className="login-app">
      <Head>
        <title>KapMeta POS — Department Sign In</title>
        <meta name="description" content="Select your department and sign in to KapMeta POS." />
      </Head>

      <div className="login-card" style={{ maxWidth: selectedWindow ? "440px" : "680px" }}>
        {!selectedWindow ? (
          <>
            <div className="brand-header">
              <h1 className="welcome-title">Select Department</h1>
              <p className="welcome-subtitle">Choose your department window to sign in with your own credentials.</p>
            </div>

            {error && (
              <div className="notification-banner error">
                <span className="notif-icon">⚠️</span>
                <span>{error}{errorDetail ? ` (${errorDetail})` : ""}</span>
              </div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
              <div>
                <div className="dept-group-title">🍽️ Waiter Terminals (4 Separate Logins)</div>
                <div className="dept-grid-4">
                  {DEPARTMENT_WINDOWS.filter((w) => w.department === "WAITER").map((win) => (
                    <button
                      key={win.key}
                      type="button"
                      className="dept-select-card"
                      onClick={() => openDepartmentWindow(win)}
                    >
                      <span className="dept-card-icon">{win.icon}</span>
                      <span className="dept-card-title">{win.label}</span>
                      <span className="dept-card-sub">{win.subtitle}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="dept-group-title">🏢 Kitchen, Cashier &amp; Admin</div>
                <div className="dept-grid-3">
                  {DEPARTMENT_WINDOWS.filter((w) => w.department !== "WAITER").map((win) => (
                    <button
                      key={win.key}
                      type="button"
                      className="dept-select-card"
                      onClick={() => openDepartmentWindow(win)}
                    >
                      <span className="dept-card-icon">{win.icon}</span>
                      <span className="dept-card-title">{win.label}</span>
                      <span className="dept-card-sub">{win.subtitle}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div style={{ marginTop: "20px", paddingTop: "14px", borderTop: "1px dashed var(--border)" }}>
              <button
                type="button"
                className="fast-pin-btn"
                onClick={() => setIsPinModalOpen(true)}
              >
                <span style={{ fontSize: "1.1rem" }}>⚡</span>
                <span>Fast Captain / Waiter Touch PIN Login</span>
              </button>
            </div>
          </>
        ) : (
          <>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "14px" }}>
              <button
                type="button"
                onClick={() => {
                  setSelectedWindow(null);
                  setEmail("");
                  setPassword("");
                  setError(null);
                  setNotice(null);
                }}
                style={{
                  background: "var(--bg-subtle)",
                  border: "1px solid var(--border-strong)",
                  color: "var(--text-primary)",
                  borderRadius: "8px",
                  padding: "6px 12px",
                  fontSize: "0.78rem",
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                ← Change Department
              </button>
              <span
                style={{
                  background: selectedWindow.accent,
                  color: "#fff",
                  borderRadius: "999px",
                  padding: "4px 12px",
                  fontSize: "0.72rem",
                  fontWeight: 800,
                }}
              >
                {selectedWindow.icon} {selectedWindow.label}
              </span>
            </div>

            <div className="brand-header" style={{ marginBottom: "20px" }}>
              <h1 className="welcome-title">{selectedWindow.label} Login</h1>
              <p className="welcome-subtitle">{selectedWindow.subtitle} — Enter your User ID &amp; Password.</p>
            </div>

            {notice && (
              <div className="notification-banner success">
                <span className="notif-icon">✨</span>
                <span>{notice}</span>
              </div>
            )}

            {error && (
              <div className="notification-banner error">
                <span className="notif-icon">⚠️</span>
                <span>{error}{errorDetail ? ` (${errorDetail})` : ""}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="login-form" autoComplete="off">
              <div className="field-group">
                <label className="field-label" htmlFor="email">
                  User ID / Email
                </label>
                <div className="input-wrapper">
                  <span className="input-icon">👤</span>
                  <input
                    id="email"
                    type="text"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="field-input"
                    placeholder="Enter User ID or Email"
                    autoComplete="off"
                  />
                </div>
              </div>

              <div className="field-group">
                <div className="field-label-row">
                  <label className="field-label" htmlFor="password">
                    Password
                  </label>
                  <button
                    type="button"
                    className="forgot-password"
                    onClick={() => setIsForgotPasswordModalOpen(true)}
                  >
                    Forgot Password?
                  </button>
                </div>
                <div className="input-wrapper">
                  <span className="input-icon">🔒</span>
                  <input
                    id="password"
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="field-input"
                    placeholder="Enter Password"
                    autoComplete="new-password"
                  />
                </div>
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor="outletId">
                  Outlet ID
                </label>
                <div className="input-wrapper">
                  <span className="input-icon">🏢</span>
                  <input
                    id="outletId"
                    type="text"
                    required
                    value={outletId}
                    onChange={(e) => setOutletId(e.target.value)}
                    className="field-input"
                    placeholder="Outlet UUID"
                    autoComplete="off"
                  />
                </div>
              </div>

              <button type="submit" className="submit-btn" disabled={submitting}>
                {submitting ? "Signing in..." : `Sign In to ${selectedWindow.label} →`}
              </button>
            </form>
          </>
        )}
      </div>

      <CaptainPinLoginModal
        isOpen={isPinModalOpen}
        onClose={() => setIsPinModalOpen(false)}
        onSuccess={() => {
          router.push("/waiter");
        }}
        outletId={outletId}
      />

      <ForgotPasswordModal
        isOpen={isForgotPasswordModalOpen}
        onClose={() => setIsForgotPasswordModalOpen(false)}
        initialEmail={email}
        initialOutletId={outletId}
        onFillAndLogin={(fillEmail, fillPass) => {
          setEmail(fillEmail);
          setPassword(fillPass);
          performLogin(fillEmail, fillPass, outletId, "/");
        }}
      />

      <style jsx>{`
        .login-app {
          min-height: 100vh;
          display: flex;
          align-items: center;
          justify-content: center;
          background: var(--bg-base);
          font-family: "Inter", system-ui, -apple-system, sans-serif;
          color: var(--text-primary);
          padding: 20px;
        }

        .login-card {
          width: 100%;
          max-width: 440px;
          background: var(--bg-card);
          border: 1px solid var(--border-strong);
          border-radius: 24px;
          padding: 40px 36px;
          box-shadow: var(--shadow-modal);
        }

        .dept-group-title {
          font-size: 0.78rem;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: 0.06em;
          color: var(--text-secondary);
          margin-bottom: 10px;
        }

        .dept-grid-4 {
          display: grid;
          grid-template-columns: repeat(2, 1fr);
          gap: 10px;
        }

        .dept-grid-3 {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: 10px;
        }

        @media (max-width: 600px) {
          .dept-grid-3 {
            grid-template-columns: 1fr;
          }
        }

        .dept-select-card {
          display: flex;
          flex-direction: column;
          align-items: flex-start;
          gap: 4px;
          padding: 14px 16px;
          background: var(--bg-subtle);
          border: 1.5px solid var(--border-strong);
          border-radius: 14px;
          color: var(--text-primary);
          cursor: pointer;
          text-align: left;
          transition: all 0.15s ease;
        }

        .dept-select-card:hover {
          border-color: #4f46e5;
          background: rgba(79, 70, 229, 0.12);
          transform: translateY(-1px);
        }

        .dept-card-icon {
          font-size: 1.4rem;
        }

        .dept-card-title {
          font-size: 0.92rem;
          font-weight: 800;
          color: var(--text-primary);
        }

        .dept-card-sub {
          font-size: 0.72rem;
          color: var(--text-secondary);
        }

        .brand-header {
          margin-bottom: 24px;
        }

        .welcome-title {
          font-size: 28px;
          font-weight: 800;
          color: var(--text-primary);
          margin: 0 0 6px 0;
          letter-spacing: -0.5px;
        }

        .welcome-subtitle {
          font-size: 14px;
          color: var(--text-secondary);
          margin: 0;
          line-height: 1.5;
        }

        .notification-banner {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 12px 16px;
          border-radius: 12px;
          font-size: 13px;
          font-weight: 600;
          margin-bottom: 20px;
          animation: fadeIn 0.2s ease-in-out;
        }

        .notification-banner.success {
          background: rgba(16, 185, 129, 0.15);
          color: #34d399;
          border: 1px solid rgba(16, 185, 129, 0.3);
        }

        .notification-banner.error {
          background: rgba(239, 68, 68, 0.15);
          color: #f87171;
          border: 1px solid rgba(239, 68, 68, 0.3);
        }

        .notif-icon {
          font-size: 16px;
        }

        .login-form {
          display: flex;
          flex-direction: column;
          gap: 18px;
        }

        .field-group {
          display: flex;
          flex-direction: column;
          gap: 6px;
        }

        .field-label-row {
          display: flex;
          justify-content: space-between;
          align-items: center;
        }

        .field-label {
          font-size: 13px;
          font-weight: 600;
          color: var(--text-secondary);
        }

        .forgot-password {
          background: transparent;
          border: none;
          padding: 0;
          font-size: 12px;
          font-weight: 600;
          color: #3b82f6;
          cursor: pointer;
          transition: color 0.15s ease;
        }

        .forgot-password:hover {
          color: #60a5fa;
          text-decoration: underline;
        }

        .input-wrapper {
          position: relative;
          display: flex;
          align-items: center;
        }

        .input-icon {
          position: absolute;
          left: 14px;
          font-size: 16px;
          color: var(--text-muted);
          pointer-events: none;
        }

        .field-input {
          width: 100%;
          padding: 12px 14px 12px 42px;
          border-radius: 12px;
          border: 1px solid var(--border-strong);
          background: var(--bg-subtle);
          font-size: 14px;
          color: var(--text-primary);
          outline: none;
          transition: all 0.15s ease;
        }

        .field-input:focus {
          border-color: var(--btn-primary-bg);
          box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.25);
        }

        .submit-btn {
          margin-top: 10px;
          padding: 14px;
          background: var(--btn-primary-bg);
          color: var(--btn-primary-text);
          border: 1px solid var(--btn-primary-border);
          border-radius: 14px;
          font-size: 15px;
          font-weight: 700;
          cursor: pointer;
          transition: all 0.15s ease;
          display: flex;
          justify-content: center;
          align-items: center;
        }

        .submit-btn:hover:not(:disabled) {
          background: var(--btn-primary-hover);
          box-shadow: 0 4px 14px rgba(37, 99, 235, 0.4);
          transform: translateY(-1px);
        }

        .submit-btn:disabled {
          opacity: 0.6;
          cursor: not-allowed;
        }

        .quick-access-section {
          margin-top: 36px;
        }

        .quick-access-divider {
          display: flex;
          align-items: center;
          text-align: center;
          margin-bottom: 24px;
        }

        .quick-access-divider::before,
        .quick-access-divider::after {
          content: "";
          flex: 1;
          border-bottom: 1px solid var(--border);
        }

        .quick-access-divider span {
          padding: 0 16px;
          color: var(--text-muted);
          font-size: 11px;
          font-weight: 700;
          letter-spacing: 1.2px;
        }

        .quick-access-buttons {
          display: flex;
          justify-content: space-around;
          align-items: center;
          gap: 16px;
        }

        .quick-access-btn {
          background: transparent;
          border: none;
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 8px;
          cursor: pointer;
          padding: 6px;
          transition: transform 0.15s ease;
        }

        .quick-access-btn:hover:not(:disabled) {
          transform: translateY(-2px);
        }

        .quick-access-btn:disabled {
          opacity: 0.5;
          cursor: not-allowed;
        }

        .icon-circle {
          width: 58px;
          height: 58px;
          border-radius: 50%;
          border: 1.5px solid var(--border-strong);
          background: var(--bg-elevated);
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 22px;
          box-shadow: var(--shadow-sm);
          transition: all 0.2s ease;
        }

        .quick-access-btn:hover .icon-circle {
          border-color: #3b82f6;
          background: var(--bg-hover);
          box-shadow: 0 6px 16px rgba(37, 99, 235, 0.25);
        }

        .quick-access-btn.active .icon-circle {
          border-color: #3b82f6;
          background: rgba(59, 130, 246, 0.2);
        }

        .role-label {
          font-size: 11px;
          font-weight: 700;
          color: var(--text-secondary);
          letter-spacing: 0.5px;
        }

        .fast-pin-btn {
          width: 100%;
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 8px;
          padding: 10px 14px;
          border-radius: 10px;
          border: 1px solid rgba(59, 130, 246, 0.3);
          background: rgba(59, 130, 246, 0.15);
          color: #60a5fa;
          font-weight: 700;
          font-size: 0.8125rem;
          cursor: pointer;
          transition: all 0.15s ease;
        }

        .fast-pin-btn:hover {
          background: rgba(59, 130, 246, 0.25);
          box-shadow: 0 4px 12px rgba(37, 99, 235, 0.2);
        }

        @keyframes fadeIn {
          from {
            opacity: 0;
            transform: translateY(-4px);
          }
          to {
            opacity: 1;
            transform: translateY(0);
          }
        }
      `}</style>
    </div>
  );
}

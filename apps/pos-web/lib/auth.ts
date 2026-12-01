// Shared client-side auth state for pos-web. No hardcoded users/roles/permissions
// anywhere here — everything comes from the real POST /auth/login and
// GET /auth/me responses (apps/api/src/routes/auth.ts).
import { useEffect, useState } from "react";

const LAN_SERVER_STORAGE_KEY = "kapmeta_lan_server_ip";
const PROXY_FALLBACK_SESSION_KEY = "kapmeta_use_api_proxy";

function normalizeCustomServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (trimmed.startsWith("/")) return trimmed;
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(withProto);
    if (!parsed.port) {
      parsed.port = "4001";
    }
    return parsed.origin;
  } catch {
    return withProto;
  }
}

export function getApiBase(): string {
  if (typeof window !== "undefined") {
    if (process.env.NEXT_PUBLIC_API_URL) return process.env.NEXT_PUBLIC_API_URL;

    const currentHost = window.location.hostname;
    const isBrowserOnLan = currentHost !== "localhost" && currentHost !== "127.0.0.1";

    try {
      const savedLanIp = window.localStorage.getItem(LAN_SERVER_STORAGE_KEY);
      if (savedLanIp && savedLanIp.trim()) {
        const normalized = normalizeCustomServerUrl(savedLanIp);
        const pointsToLocalhost =
          normalized.includes("localhost") || normalized.includes("127.0.0.1");
        // Ignore stale "localhost" override when device opened via real Wi-Fi/LAN IP
        if (normalized && !(isBrowserOnLan && pointsToLocalhost)) {
          return normalized;
        }
      }
      if (window.sessionStorage.getItem(PROXY_FALLBACK_SESSION_KEY) === "1") {
        return "/api-proxy";
      }
    } catch {
      // Ignore storage access errors
    }

    return `${window.location.protocol}//${window.location.hostname}:4001`;
  }
  return process.env.NEXT_PUBLIC_API_URL || "http://localhost:4001";
}

export function getWsBase(): string {
  if (typeof window !== "undefined") {
    if (process.env.NEXT_PUBLIC_WS_URL) return process.env.NEXT_PUBLIC_WS_URL;

    const currentHost = window.location.hostname;
    const isBrowserOnLan = currentHost !== "localhost" && currentHost !== "127.0.0.1";

    try {
      const savedLanIp = window.localStorage.getItem(LAN_SERVER_STORAGE_KEY);
      if (savedLanIp && savedLanIp.trim()) {
        const normalized = normalizeCustomServerUrl(savedLanIp);
        const pointsToLocalhost =
          normalized.includes("localhost") || normalized.includes("127.0.0.1");
        if (normalized && !normalized.startsWith("/") && !(isBrowserOnLan && pointsToLocalhost)) {
          const parsed = new URL(normalized);
          const wsProto = parsed.protocol === "https:" ? "wss:" : "ws:";
          return `${wsProto}//${parsed.hostname}:${parsed.port || "4001"}/ws`;
        }
      }
    } catch {
      // Ignore
    }

    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${protocol}//${window.location.hostname}:4001/ws`;
  }
  return process.env.NEXT_PUBLIC_WS_URL || "ws://localhost:4001/ws";
}

export async function apiFetchWithFallback(
  path: string,
  options: RequestInit = {}
): Promise<Response> {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  if (path.startsWith("http://") || path.startsWith("https://")) {
    return fetch(path, options);
  }

  const base = getApiBase();
  try {
    return await fetch(`${base}${normalizedPath}`, options);
  } catch (err) {
    // If direct :4001 fails (e.g. Wi-Fi / Public firewall blocks port 4001 while port 4444 is open),
    // automatically retry through Next.js same-origin /api-proxy rewrite.
    if (isBrowser() && base !== "/api-proxy") {
      const proxyRes = await fetch(`/api-proxy${normalizedPath}`, options);
      try {
        window.sessionStorage.setItem(PROXY_FALLBACK_SESSION_KEY, "1");
      } catch {
        // Ignore storage errors
      }
      return proxyRes;
    }
    throw err;
  }
}

export interface NetworkAdapterInfo {
  name: string;
  type: "WIFI" | "LAN" | "OTHER";
  ip: string;
  netmask: string;
  posUrl: string;
  apiUrl: string;
  isVirtual: boolean;
}

export interface SystemNetworkInfo {
  ips: string[];
  wifiIps?: string[];
  lanIps?: string[];
  primaryIp: string | null;
  hostname?: string;
  mdnsHost?: string | null;
  clientHost?: string | null;
  interfaces?: NetworkAdapterInfo[];
}

export async function fetchSystemNetworkInfo(): Promise<SystemNetworkInfo | null> {
  try {
    const res = await apiFetchWithFallback("/system/network-ip");
    if (!res.ok) return null;
    return (await res.json()) as SystemNetworkInfo;
  } catch {
    return null;
  }
}

export const API_BASE = "http://localhost:4001";
export const WS_BASE = "ws://localhost:4001/ws";
export const STORAGE_KEY = "kapmeta_pos_session";

export interface StoredSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  userId: string;
  email: string;
  outletId: string;
  sessionId?: string;
}

export interface MeOutlet {
  id: string;
  name: string;
  code: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  logoUrl: string | null;
  fssaiNumber: string | null;
  upiVpa: string | null;
  taxNumber: string | null;
}

export interface MeResponse {
  userId: string;
  email: string;
  name: string;
  outletId: string;
  roles: string[];
  permissions: string[];
  outlet: MeOutlet | null;
  captainCode?: string | null;
}

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

// Decodes the (unsigned-here, already-trusted-because-we-just-received-it-over-TLS)
// JWT payload to recover the sessionId claim for logout — the login response
// itself doesn't echo session.id, and we must not invent one.
function decodeSessionIdFromToken(accessToken: string): string | undefined {
  try {
    const payload = accessToken.split(".")[1];
    if (!payload) return undefined;
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
    const claims = JSON.parse(json);
    return typeof claims.sessionId === "string" ? claims.sessionId : undefined;
  } catch {
    return undefined;
  }
}

export function getSession(): { accessToken: string; userId: string; email: string; outletId: string } | null {
  if (!isBrowser()) return null;
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (!raw) return null;
  try {
    const stored: StoredSession = JSON.parse(raw);
    if (!stored.accessToken) return null;
    return {
      accessToken: stored.accessToken,
      userId: stored.userId,
      email: stored.email,
      outletId: stored.outletId,
    };
  } catch {
    return null;
  }
}

function getStoredSessionFull(): StoredSession | null {
  if (!isBrowser()) return null;
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StoredSession;
  } catch {
    return null;
  }
}

export async function login(
  email: string,
  password: string,
  outletId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await apiFetchWithFallback("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, outletId }),
    });

    if (!res.ok) {
      // Clear any stale session data on failed login to avoid stale token issues
      if (typeof window !== 'undefined') {
        window.localStorage.removeItem(STORAGE_KEY);
      }
      let error = "LOGIN_FAILED";
      try {
        const body = await res.json();
        if (typeof body.error === "string") error = body.error;
      } catch {
        // ignore parse failure, fall back to generic error
      }
      return { ok: false, error };
    }

    const data = await res.json();
    const stored: StoredSession = {
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      expiresAt: data.expiresAt,
      userId: data.user.userId,
      email: data.user.email,
      outletId: data.user.outletId,
      sessionId: decodeSessionIdFromToken(data.accessToken),
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "NETWORK_ERROR" };
  }
}

export async function logout(): Promise<void> {
  const stored = getStoredSessionFull();
  if (stored?.sessionId) {
    try {
      await apiFetchWithFallback("/auth/logout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: stored.sessionId }),
      });
    } catch {
      // best-effort — still clear local session below
    }
  }
  if (isBrowser()) {
    window.localStorage.removeItem(STORAGE_KEY);
    if (window.location.pathname !== "/login") {
      window.location.href = "/login";
    }
  }
}

export interface OutletSummary {
  id: string;
  name: string;
  code: string;
}

// Real outlets the current user has a UserRole grant for (GET /auth/outlets/mine,
// apps/api/src/routes/auth.ts) — never a hardcoded list per repo CLAUDE.md.
export async function fetchMyOutlets(): Promise<OutletSummary[]> {
  const session = getSession();
  if (!session) return [];
  try {
    const res = await apiFetchWithFallback("/auth/outlets/mine", {
      headers: { Authorization: `Bearer ${session.accessToken}` },
    });
    if (!res.ok) return [];
    return (await res.json()) as OutletSummary[];
  } catch {
    return [];
  }
}

// Switches the active outlet without re-prompting for a password: calls
// POST /auth/switch-outlet, which re-validates the caller's real UserRole
// grant server-side and mints a fresh token scoped to the new outlet.
export async function switchOutlet(outletId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const session = getSession();
  if (!session) return { ok: false, error: "NOT_LOGGED_IN" };
  try {
    const res = await apiFetchWithFallback("/auth/switch-outlet", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.accessToken}`,
      },
      body: JSON.stringify({ outletId }),
    });

    if (!res.ok) {
      let error = "SWITCH_FAILED";
      try {
        const body = await res.json();
        if (typeof body.error === "string") error = body.error;
      } catch {
        // ignore parse failure, fall back to generic error
      }
      return { ok: false, error };
    }

    const data = await res.json();
    const stored: StoredSession = {
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      expiresAt: data.expiresAt,
      userId: data.user.userId,
      email: data.user.email,
      outletId: data.user.outletId,
      sessionId: decodeSessionIdFromToken(data.accessToken),
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "NETWORK_ERROR" };
  }
}

export async function fetchMe(): Promise<MeResponse | null> {
  const session = getSession();
  if (!session) return null;
  try {
    const res = await apiFetchWithFallback("/auth/me", {
      headers: { Authorization: `Bearer ${session.accessToken}` },
    });
    if (!res.ok) return null;
    return (await res.json()) as MeResponse;
  } catch {
    return null;
  }
}

// Verifies a terminal-unlock PIN against the real User.pinHash server-side
// (POST /auth/verify-pin, apps/api/src/routes/auth.ts). There is no
// client-side accepted PIN value — every attempt round-trips to the API.
export async function verifyPin(pin: string): Promise<boolean> {
  const session = getSession();
  if (!session) return false;
  try {
    const res = await apiFetchWithFallback("/auth/verify-pin", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.accessToken}`,
      },
      body: JSON.stringify({ pin }),
    });
    if (!res.ok) return false;
    const data = await res.json();
    return data.valid === true;
  } catch {
    return false;
  }
}

export async function authedFetch(url: string, options: RequestInit = {}): Promise<Response> {
  const session = getSession();
  const headers = new Headers(options.headers);
  if (session) {
    headers.set("Authorization", `Bearer ${session.accessToken}`);
    if (session.outletId && !headers.has("X-Outlet-Id")) {
      headers.set("X-Outlet-Id", session.outletId);
    }
  }

  if (options.body && typeof options.body === "string" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await apiFetchWithFallback(url, { ...options, headers });

  if (res.status === 401) {
    if (isBrowser()) {
      window.localStorage.removeItem(STORAGE_KEY);
      window.location.href = "/login?reason=session_transferred";
    }
  }

  return res;
}

export function useAuthGuard(requiredPermission?: string): { me: MeResponse | null; loading: boolean } {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;

    const session = getSession();
    if (!session) {
      if (typeof window !== "undefined" && window.location.pathname !== "/login") {
        window.location.href = "/login";
      }
      return;
    }

    fetchMe().then((result) => {
      if (cancelled) return;
      if (!result) {
        if (typeof window !== "undefined") {
          window.localStorage.removeItem(STORAGE_KEY);
          if (window.location.pathname !== "/login") {
            window.location.href = "/login";
          }
        }
        return;
      }

      const isSuperAdmin = Array.isArray(result.roles) && (
        result.roles.includes("SUPER_ADMIN") ||
        result.roles.includes("SUPERADMIN") ||
        result.roles.includes("OWNER")
      );

      // Super Admins have full access across all screens
      if (isSuperAdmin || !requiredPermission || result.permissions.includes(requiredPermission)) {
        setMe(result);
        setLoading(false);
        return;
      }

      // If user lacks required permission, route to their primary domain screen if not already there
      if (typeof window !== "undefined") {
        const currentPath = window.location.pathname;
        let target: string | null = null;

        if (result.permissions.includes("order.create")) {
          target = "/";
        } else if (result.permissions.includes("kot.read")) {
          target = "/kitchen";
        } else if (result.permissions.includes("inventory.stock.adjust") || result.permissions.includes("inventory.read")) {
          target = "/inventory";
        } else if (result.permissions.includes("menu.category.manage") || result.permissions.includes("report.read")) {
          target = "/admin";
        }

        if (target && currentPath !== target) {
          window.location.href = target;
          return;
        }
      }

      setMe(result);
      setLoading(false);
    }).catch(() => {
      if (!cancelled) {
        setLoading(false);
      }
    });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requiredPermission]);

  return { me, loading };
}


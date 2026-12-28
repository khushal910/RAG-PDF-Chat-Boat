import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import {
  API_ENDPOINTS,
  apiFetch,
  clearAuthTokens,
  parseApiError,
  refreshSession,
  setAuthExpiredHandler,
  setAuthTokens,
} from "../config/api.js";
import { clearAllChatCache } from "../utils/chatCache.js";
import { normalizeName } from "../utils/validation.js";

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [isCheckingAuth, setIsCheckingAuth] = useState(() => Boolean(API_ENDPOINTS.auth.me));
  const activeUserIdRef = useRef(null);

  const applyAuthenticatedUser = useCallback((nextUser) => {
    const nextUserId = nextUser?.user_id || null;
    if (!nextUserId || activeUserIdRef.current !== nextUserId) {
      clearAllChatCache();
    }
    activeUserIdRef.current = nextUserId;
    setUser(nextUser || null);
  }, []);

  const clearUser = useCallback(() => {
    clearAuthTokens();
    clearAllChatCache();
    activeUserIdRef.current = null;
    setUser(null);
  }, []);

  useEffect(() => {
    setAuthExpiredHandler(clearUser);
    return () => setAuthExpiredHandler(null);
  }, [clearUser]);

  useEffect(() => {
    if (!API_ENDPOINTS.auth.me) {
      return;
    }

    let cancelled = false;

    const verifySession = async () => {
      try {
        const response = await apiFetch(API_ENDPOINTS.auth.me, {
          skipAuthRefresh: true,
        });

        if (response.ok) {
          const data = await response.json().catch(() => null);
          if (!cancelled) applyAuthenticatedUser(data?.user || null);
          return;
        }

        if (response.status === 401) {
          // Access cookie expired (15 min) — try rotating 7-day HttpOnly refresh cookie
          const { user: refreshedUser } = await refreshSession();
          if (!cancelled) applyAuthenticatedUser(refreshedUser || null);
          return;
        }

        if (!cancelled) applyAuthenticatedUser(null);
      } catch (error) {
        if (import.meta.env.DEV) {
          console.error("Session check failed:", error);
        }
        if (!cancelled) applyAuthenticatedUser(null);
      } finally {
        if (!cancelled) setIsCheckingAuth(false);
      }
    };

    verifySession();

    return () => {
      cancelled = true;
    };
  }, [applyAuthenticatedUser]);

  const login = useCallback(
    async (email, password, { website = "", turnstileToken = "" } = {}) => {
      if (!API_ENDPOINTS.auth.login) {
        throw new Error("API URL is not configured. Set VITE_API_BASE_URL.");
      }
      const payload = { email, password, website };
      if (turnstileToken) {
        payload.turnstileToken = turnstileToken;
      }
      const response = await apiFetch(API_ENDPOINTS.auth.login, {
        method: "POST",
        skipAuthRefresh: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.user) {
        throw new Error(parseApiError(data, "Invalid email or password."));
      }
      clearAllChatCache();
      setAuthTokens(data.access_token);
      activeUserIdRef.current = data.user.user_id || null;
      setUser(data.user);
      return data.user;
    },
    [],
  );

  const register = useCallback(
    async (name, email, password, { website = "", turnstileToken = "" } = {}) => {
      if (!API_ENDPOINTS.auth.register) {
        throw new Error("API URL is not configured. Set VITE_API_BASE_URL.");
      }
      const payload = { name, email, password, website };
      if (turnstileToken) {
        payload.turnstileToken = turnstileToken;
      }
      const response = await apiFetch(API_ENDPOINTS.auth.register, {
        method: "POST",
        skipAuthRefresh: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.user) {
        throw new Error(parseApiError(data, "Could not create account."));
      }
      clearAllChatCache();
      setAuthTokens(data.access_token);
      activeUserIdRef.current = data.user.user_id || null;
      setUser(data.user);
      return data.user;
    },
    [],
  );

  const logout = useCallback(async () => {
    try {
      if (API_ENDPOINTS.auth.logout) {
        await apiFetch(API_ENDPOINTS.auth.logout, {
          method: "POST",
          skipAuthRefresh: true,
        });
      }
    } catch (error) {
      if (import.meta.env.DEV) {
        console.error("Logout request failed:", error);
      }
    } finally {
      clearAuthTokens();
      clearAllChatCache();
      activeUserIdRef.current = null;
      setUser(null);
    }
  }, []);

  const logoutAll = useCallback(async () => {
    try {
      if (API_ENDPOINTS.auth.logoutAll) {
        await apiFetch(API_ENDPOINTS.auth.logoutAll, {
          method: "POST",
        });
      }
    } catch (error) {
      if (import.meta.env.DEV) {
        console.error("Logout-all request failed:", error);
      }
    } finally {
      clearAuthTokens();
      clearAllChatCache();
      activeUserIdRef.current = null;
      setUser(null);
    }
  }, []);

  const updateProfile = useCallback(async (name) => {
    if (!API_ENDPOINTS.auth.me) {
      throw new Error("API URL is not configured. Set VITE_API_BASE_URL.");
    }
    const response = await apiFetch(API_ENDPOINTS.auth.me, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: normalizeName(name) }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.user) {
      throw new Error(parseApiError(data, "Could not update profile."));
    }
    setUser(data.user);
    return data.user;
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        isCheckingAuth,
        login,
        register,
        updateProfile,
        logout,
        logoutAll,
        clearUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside <AuthProvider>");
  }
  return ctx;
};

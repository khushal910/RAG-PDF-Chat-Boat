import { createContext, useCallback, useContext, useEffect, useState } from "react";
import {
  API_ENDPOINTS,
  apiFetch,
  clearAuthTokens,
  getAccessToken,
  getRefreshToken,
  parseApiError,
  refreshSession,
  setAuthExpiredHandler,
  setAuthTokens,
} from "../config/api.js";
import { clearAllChatCache } from "../utils/chatCache.js";

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [isCheckingAuth, setIsCheckingAuth] = useState(() => Boolean(API_ENDPOINTS.auth.me));

  const clearUser = useCallback(() => {
    clearAuthTokens();
    clearAllChatCache();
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
        // On a fresh tab, access token is not in memory yet. If we have a stored 7-day refresh
        // token, refresh immediately in one round trip (also handles browsers blocking 3P cookies).
        if (!getAccessToken() && getRefreshToken()) {
          const { user: refreshedUser } = await refreshSession();
          if (!cancelled) setUser(refreshedUser);
          return;
        }

        const response = await apiFetch(API_ENDPOINTS.auth.me, {
          skipAuthRefresh: true,
        });

        if (response.ok) {
          const data = await response.json().catch(() => null);
          if (!cancelled) setUser(data?.user || null);
          return;
        }

        if (response.status === 401) {
          // Access cookie expired (15 min) — try rotating 7-day refresh cookie or fallback token
          const { user: refreshedUser } = await refreshSession();
          if (!cancelled) setUser(refreshedUser);
          return;
        }

        if (!cancelled) setUser(null);
      } catch (error) {
        console.error("Session check failed:", error);
        if (!cancelled) setUser(null);
      } finally {
        if (!cancelled) setIsCheckingAuth(false);
      }
    };

    verifySession();

    return () => {
      cancelled = true;
    };
  }, []);

  const login = useCallback(async (email, password) => {
    if (!API_ENDPOINTS.auth.login) {
      throw new Error("API URL is not configured. Set VITE_API_BASE_URL.");
    }
    const response = await apiFetch(API_ENDPOINTS.auth.login, {
      method: "POST",
      skipAuthRefresh: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.user) {
      throw new Error(parseApiError(data, "Invalid email or password."));
    }
    setAuthTokens(data.access_token, data.refresh_token);
    setUser(data.user);
    return data.user;
  }, []);

  const register = useCallback(async (name, email, password) => {
    if (!API_ENDPOINTS.auth.register) {
      throw new Error("API URL is not configured. Set VITE_API_BASE_URL.");
    }
    const response = await apiFetch(API_ENDPOINTS.auth.register, {
      method: "POST",
      skipAuthRefresh: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, email, password }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.user) {
      throw new Error(parseApiError(data, "Could not create account."));
    }
    setAuthTokens(data.access_token, data.refresh_token);
    setUser(data.user);
    return data.user;
  }, []);

  const logout = useCallback(async () => {
    const storedRefreshToken = getRefreshToken();
    try {
      if (API_ENDPOINTS.auth.logout) {
        const options = {
          method: "POST",
          skipAuthRefresh: true,
        };
        if (storedRefreshToken) {
          options.headers = { "Content-Type": "application/json" };
          options.body = JSON.stringify({ refresh_token: storedRefreshToken });
        }
        await apiFetch(API_ENDPOINTS.auth.logout, options);
      }
    } catch (error) {
      console.error("Logout request failed:", error);
    } finally {
      clearAuthTokens();
      clearAllChatCache();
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
      console.error("Logout-all request failed:", error);
    } finally {
      clearAuthTokens();
      clearAllChatCache();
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
      body: JSON.stringify({ name: (name || "").trim() }),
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

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import {
  API_ENDPOINTS,
  apiFetch,
  parseApiError,
  refreshSession,
  setAuthExpiredHandler,
} from "../config/api.js";

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [isCheckingAuth, setIsCheckingAuth] = useState(() => Boolean(API_ENDPOINTS.auth.me));

  const clearUser = useCallback(() => {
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
        const response = await fetch(API_ENDPOINTS.auth.me, {
          credentials: "include",
        });

        if (response.ok) {
          const data = await response.json().catch(() => null);
          if (!cancelled) setUser(data?.user || null);
          return;
        }

        if (response.status === 401) {
          // Access cookie expired (15 min) — try rotating 7-day refresh cookie
          const refreshedUser = await refreshSession();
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
    setUser(data.user);
    return data.user;
  }, []);

  const logout = useCallback(async () => {
    try {
      if (API_ENDPOINTS.auth.logout) {
        await apiFetch(API_ENDPOINTS.auth.logout, {
          method: "POST",
          skipAuthRefresh: true,
        });
      }
    } catch (error) {
      console.error("Logout request failed:", error);
    } finally {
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
      setUser(null);
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        isCheckingAuth,
        login,
        register,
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

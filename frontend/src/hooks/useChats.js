import { useCallback, useEffect, useState } from "react";
import { API_ENDPOINTS, apiFetch, parseApiError } from "../config/api.js";
import {
  getCachedChatsList,
  isChatsListCacheFresh,
  preloadConversation,
  removeCachedConversation,
  setCachedChatsList,
  updateCachedConversationChat,
} from "../utils/chatCache.js";

const PRELOAD_TOP_COUNT = 3;

const scheduleIdlePreload = (chats) => {
  if (!Array.isArray(chats) || chats.length === 0) return () => {};
  const targets = chats.slice(0, PRELOAD_TOP_COUNT).map((item) => item.chat_id);

  const runPreload = () => {
    targets.forEach((chatId, index) => {
      window.setTimeout(() => preloadConversation(chatId), index * 180);
    });
  };

  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(runPreload, { timeout: 1200 });
    return () => window.cancelIdleCallback(id);
  }
  const timerId = window.setTimeout(runPreload, 350);
  return () => window.clearTimeout(timerId);
};

const useChats = () => {
  const [chats, setChats] = useState(() => getCachedChatsList() || []);
  const [isLoadingHistory, setIsLoadingHistory] = useState(
    () => Boolean(API_ENDPOINTS.chats) && !getCachedChatsList(),
  );
  const [historyError, setHistoryError] = useState("");
  const [renamingId, setRenamingId] = useState("");
  const [deletingId, setDeletingId] = useState("");

  const fetchChats = useCallback(async ({ showLoading = false } = {}) => {
    if (!API_ENDPOINTS.chats) {
      return [];
    }

    if (showLoading) {
      setIsLoadingHistory(true);
    }
    setHistoryError("");

    try {
      const response = await apiFetch(`${API_ENDPOINTS.chats}?limit=100`);
      const data = await response.json().catch(() => null);

      if (!response.ok) {
        throw new Error(parseApiError(data, "Could not load chat history."));
      }

      const list = Array.isArray(data?.chats) ? data.chats : [];
      setChats(list);
      setCachedChatsList(list);
      return list;
    } catch (requestError) {
      if (import.meta.env.DEV) {
        console.error("Failed to load chat history:", requestError);
      }
      setHistoryError(requestError.message || "Could not load chat history.");
      return [];
    } finally {
      if (showLoading) {
        setIsLoadingHistory(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!API_ENDPOINTS.chats) {
      return undefined;
    }

    const cached = getCachedChatsList();
    if (cached && isChatsListCacheFresh()) {
      return scheduleIdlePreload(cached);
    }

    let cancelled = false;
    let cancelPreload = () => {};

    const initialLoad = async () => {
      try {
        const response = await apiFetch(`${API_ENDPOINTS.chats}?limit=100`);
        const data = await response.json().catch(() => null);

        if (cancelled) return;

        if (!response.ok) {
          throw new Error(parseApiError(data, "Could not load chat history."));
        }

        const list = Array.isArray(data?.chats) ? data.chats : [];
        setChats(list);
        setCachedChatsList(list);
        setHistoryError("");
        cancelPreload = scheduleIdlePreload(list);
      } catch (requestError) {
        if (import.meta.env.DEV) {
          console.error("Failed to load chat history:", requestError);
        }
        if (!cancelled) {
          setHistoryError(requestError.message || "Could not load chat history.");
        }
      } finally {
        if (!cancelled) {
          setIsLoadingHistory(false);
        }
      }
    };

    initialLoad();

    return () => {
      cancelled = true;
      cancelPreload();
    };
  }, []);

  const renameChat = useCallback(async (chatId, newTitle) => {
    if (!API_ENDPOINTS.chatDetail(chatId)) {
      return { ok: false, error: "API URL is not configured." };
    }

    setRenamingId(chatId);
    try {
      const response = await apiFetch(API_ENDPOINTS.chatDetail(chatId), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: newTitle }),
      });
      const data = await response.json().catch(() => null);

      if (!response.ok || !data?.chat) {
        return { ok: false, error: parseApiError(data, "Could not rename chat.") };
      }

      const nextTitle = data.chat.title;
      updateCachedConversationChat(chatId, { title: nextTitle });
      setChats((prev) => {
        const next = prev.map((item) =>
          item.chat_id === chatId ? { ...item, title: nextTitle } : item,
        );
        setCachedChatsList(next);
        return next;
      });
      return { ok: true, chat: data.chat };
    } catch (requestError) {
      return { ok: false, error: requestError.message || "Could not rename chat." };
    } finally {
      setRenamingId("");
    }
  }, []);

  const deleteChat = useCallback(async (chatId) => {
    if (!API_ENDPOINTS.chatDetail(chatId)) {
      return { ok: false, error: "API URL is not configured." };
    }

    setDeletingId(chatId);
    try {
      const response = await apiFetch(API_ENDPOINTS.chatDetail(chatId), {
        method: "DELETE",
      });

      if (!response.ok) {
        const data = await response.json().catch(() => null);
        return { ok: false, error: parseApiError(data, "Failed to delete chat.") };
      }

      removeCachedConversation(chatId);
      let remaining = [];
      setChats((prev) => {
        remaining = prev.filter((item) => item.chat_id !== chatId);
        setCachedChatsList(remaining);
        return remaining;
      });
      return { ok: true, remaining };
    } catch (requestError) {
      return { ok: false, error: requestError.message || "Could not delete chat." };
    } finally {
      setDeletingId("");
    }
  }, []);

  const upsertChatInList = useCallback((updatedChat) => {
    if (!updatedChat?.chat_id) return;
    setChats((prev) => {
      const exists = prev.some((c) => c.chat_id === updatedChat.chat_id);
      const next = exists
        ? prev.map((c) => (c.chat_id === updatedChat.chat_id ? { ...c, ...updatedChat } : c))
        : [updatedChat, ...prev];
      setCachedChatsList(next);
      return next;
    });
  }, []);

  return {
    chats,
    setChats,
    isLoadingHistory,
    historyError,
    renamingId,
    deletingId,
    fetchChats,
    renameChat,
    deleteChat,
    upsertChatInList,
  };
};

export default useChats;

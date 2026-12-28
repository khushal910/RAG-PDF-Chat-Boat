// Deprecated: superseded by useChats.js (multi-PDF chat API).
// Kept as a minimal stub to avoid broken legacy imports from chatCache.js.
const useDocuments = () => ({
  documents: [],
  setDocuments: () => {},
  isLoadingHistory: false,
  historyError: "",
  renamingId: "",
  deletingId: "",
  fetchDocuments: async () => [],
  renameDocument: async () => ({ ok: false, error: "Deprecated hook. Use useChats instead." }),
  deleteDocument: async () => ({ ok: false, error: "Deprecated hook. Use useChats instead." }),
});

export default useDocuments;

const hasControlChars = (value) => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
};

const stripControlChars = (value) => {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code > 0x1f && code !== 0x7f) {
      out += value[i];
    }
  }
  return out;
};

export const sanitizeHttpUrl = (url) => {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!trimmed || hasControlChars(trimmed)) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
};

export const sanitizeLinkUrl = (url) => {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!trimmed || hasControlChars(trimmed)) return null;

  if (/^mailto:/i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === "mailto:" ? parsed.href : null;
    } catch {
      return null;
    }
  }

  return sanitizeHttpUrl(trimmed);
};

export const sanitizeImageUrl = (url) => {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!trimmed || hasControlChars(trimmed)) return null;

  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || trimmed.startsWith("/\\") || trimmed.includes("\\")) {
      return null;
    }
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
};

export const getSafeRedirectPath = (from, fallback = "/get-pdf") => {
  if (typeof from !== "string") return fallback;
  const trimmed = from.trim();
  if (
    !trimmed ||
    hasControlChars(trimmed) ||
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\") ||
    trimmed.includes("\\")
  ) {
    return fallback;
  }

  try {
    const parsed = new URL(trimmed, "https://app.local");
    if (parsed.origin !== "https://app.local" || !parsed.pathname.startsWith("/")) {
      return fallback;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
};

export const sanitizeDownloadFilename = (name, fallback = "document.pdf") => {
  if (typeof name !== "string") return fallback;
  const cleaned = stripControlChars(name)
    .replace(/[<>:"/\\|?*]+/g, "_")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned || cleaned === "." || cleaned === "..") {
    return fallback;
  }

  const maxLen = 120;
  if (cleaned.length <= maxLen) {
    return cleaned;
  }

  const dotIdx = cleaned.lastIndexOf(".");
  if (dotIdx > 0 && cleaned.length - dotIdx <= 10) {
    const ext = cleaned.slice(dotIdx);
    const stem = cleaned.slice(0, maxLen - ext.length).trimEnd();
    return `${stem || "document"}${ext}`;
  }

  return cleaned.slice(0, maxLen).trimEnd() || fallback;
};

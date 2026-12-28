export const NAME_MAX_LENGTH = 80;
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;
export const EMAIL_MAX_LENGTH = 254;

const NAME_ALLOWED_RE = /^[\p{L}\p{M} .'-]+$/u;
const EMAIL_BASIC_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

const hasControlChars = (value) => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
};

export const normalizeName = (value) => {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\s+/g, " ");
};

export const validateName = (value) => {
  if (typeof value !== "string" || hasControlChars(value)) {
    return "Name contains invalid characters.";
  }

  const normalized = normalizeName(value);
  if (normalized.length < 2 || normalized.length > NAME_MAX_LENGTH) {
    return `Name must be between 2 and ${NAME_MAX_LENGTH} characters.`;
  }

  if (normalized.includes("<") || normalized.includes(">") || normalized.includes("://")) {
    return "Name contains invalid characters.";
  }

  if (!NAME_ALLOWED_RE.test(normalized)) {
    return "Name can only contain letters, spaces, periods, apostrophes, and hyphens.";
  }

  return null;
};

export const validatePassword = (
  value,
  minLength = PASSWORD_MIN_LENGTH,
  maxLength = PASSWORD_MAX_LENGTH,
) => {
  if (typeof value !== "string" || value.length === 0) {
    return "Please enter a password.";
  }

  if (value.trim().length === 0) {
    return "Password cannot be whitespace only.";
  }

  if (value.length < minLength) {
    return `Password must be at least ${minLength} characters.`;
  }

  if (value.length > maxLength) {
    return `Password must be at most ${maxLength} characters.`;
  }

  return null;
};

export const validateEmail = (value) => {
  if (typeof value !== "string" || hasControlChars(value)) {
    return "Please enter a valid email address.";
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return "Please enter a valid email address.";
  }

  if (trimmed.length > EMAIL_MAX_LENGTH) {
    return `Email must be at most ${EMAIL_MAX_LENGTH} characters.`;
  }

  if (!EMAIL_BASIC_RE.test(trimmed)) {
    return "Please enter a valid email address.";
  }

  return null;
};

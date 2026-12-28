import os
import re
import secrets
from pathlib import Path
from urllib.parse import urlsplit

from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parent.parent
ROOT_DIR = BACKEND_DIR.parent

# Load backend/.env first, then root .env as fallback without overriding process env vars (e.g. Render)
load_dotenv(BACKEND_DIR / ".env", override=False)
load_dotenv(ROOT_DIR / ".env", override=False)


def _parse_bool(value: str | None, default: bool) -> bool:
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _clamp_int(name: str, default: int, min_value: int, max_value: int) -> int:
    raw = os.getenv(name)
    if raw is None or not raw.strip():
        return default
    try:
        parsed = int(raw.strip())
    except ValueError:
        return default
    return max(min_value, min(max_value, parsed))


def _parse_origins(value: str | None) -> list[str]:
    if not value:
        return ["http://localhost:5173", "http://127.0.0.1:5173"]
    return [origin.strip().rstrip("/") for origin in value.split(",") if origin.strip()]


def _parse_csv_list(value: str | None, default: list[str]) -> list[str]:
    if not value or not value.strip():
        return list(default)
    return [item.strip() for item in value.split(",") if item.strip()]


_OVERLY_BROAD_ORIGIN_PATTERNS = {
    ".*",
    ".+",
    "^.*$",
    "^.+$",
    "(.*)",
    "(.+)",
    "^(.*)$",
    "^(.+)$",
    "https?://.*",
    "https://.*",
    "http://.*",
    "^https?://.*$",
    "^https://.*$",
    "^http://.*$",
    "https?://.+",
    "https://.+",
    "http://.+",
}

_SENTINEL_BAD_ORIGINS = (
    "https://evil.example.com",
    "http://evil.example.com",
    "https://attacker.invalid",
    "https://evil.vercel.app",
    "https://evil.onrender.com",
    "https://evil.netlify.app",
    "https://evil.pages.dev",
    "https://evil.github.io",
    "null",
)


def validate_allowed_origin_regex(pattern: str | None) -> bool:
    """Reject empty, invalid, unanchored, or overly broad wildcard CORS origin regexes."""
    if not pattern or not isinstance(pattern, str):
        return False
    cleaned = pattern.strip()
    if not cleaned or len(cleaned) > 256:
        return False
    if cleaned in _OVERLY_BROAD_ORIGIN_PATTERNS:
        return False
    if not (cleaned.startswith("^https://") and cleaned.endswith("$")):
        return False
    if ".*" in cleaned or ".+" in cleaned:
        return False
    try:
        compiled = re.compile(cleaned)
    except re.error:
        return False
    for probe in _SENTINEL_BAD_ORIGINS:
        if compiled.fullmatch(probe) or compiled.search(probe):
            return False
    return True


ENVIRONMENT = os.getenv("ENVIRONMENT", "development").strip().lower() or "development"
IS_PRODUCTION = ENVIRONMENT == "production"

# AI Providers (Google Gemini free tier is preferred; Mistral remains supported via AI_PROVIDER=mistral)
AI_TIMEOUT_SECONDS = float(os.getenv("AI_TIMEOUT_SECONDS", os.getenv("MISTRAL_TIMEOUT_SECONDS", "30")))
AI_MAX_RETRIES = int(os.getenv("AI_MAX_RETRIES", os.getenv("MISTRAL_MAX_RETRIES", "2")))
EMBEDDING_DIMENSIONS = int(os.getenv("EMBEDDING_DIMENSIONS", "1024"))

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_CHAT_MODEL = os.getenv("GEMINI_CHAT_MODEL", "gemini-2.5-flash").strip() or "gemini-2.5-flash"
GEMINI_EMBED_MODEL = os.getenv("GEMINI_EMBED_MODEL", "gemini-embedding-001").strip() or "gemini-embedding-001"

MISTRAL_API_KEY = os.getenv("MISTRAL_API_KEY", "").strip()
MISTRAL_CHAT_MODEL = os.getenv("MISTRAL_CHAT_MODEL", "mistral-small-latest").strip() or "mistral-small-latest"
MISTRAL_EMBED_MODEL = os.getenv("MISTRAL_EMBED_MODEL", "mistral-embed").strip() or "mistral-embed"
MISTRAL_TIMEOUT_SECONDS = AI_TIMEOUT_SECONDS
MISTRAL_MAX_RETRIES = AI_MAX_RETRIES

_requested_provider = os.getenv("AI_PROVIDER", "auto").strip().lower() or "auto"
if _requested_provider in {"gemini", "mistral"}:
    AI_PROVIDER = _requested_provider
elif GEMINI_API_KEY:
    AI_PROVIDER = "gemini"
elif MISTRAL_API_KEY:
    AI_PROVIDER = "mistral"
else:
    AI_PROVIDER = "gemini"

IS_AI_CONFIGURED = bool(GEMINI_API_KEY if AI_PROVIDER == "gemini" else MISTRAL_API_KEY)

MONGODB_URI = os.getenv("MONGODB_URI", "").strip()
MONGODB_DB_NAME = os.getenv("MONGODB_DB_NAME", "rag_pdf_chat").strip() or "rag_pdf_chat"
MONGODB_VECTOR_INDEX = os.getenv("MONGODB_VECTOR_INDEX", "pdf_chunks_vector_index").strip() or "pdf_chunks_vector_index"
USE_ATLAS_VECTOR_SEARCH = _parse_bool(os.getenv("USE_ATLAS_VECTOR_SEARCH"), True)

# Authentication & Sessions
# In production, ALWAYS set a strong random JWT_SECRET_KEY in Render env vars.
# In local dev, an ephemeral secret is generated if omitted so importing the app never crashes.
_raw_jwt_secret = os.getenv("JWT_SECRET_KEY", "").strip()
JWT_SECRET_KEY = _raw_jwt_secret or ("" if IS_PRODUCTION else secrets.token_urlsafe(48))
JWT_ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = int(os.getenv("ACCESS_TOKEN_EXPIRE_MINUTES", "15"))
SESSION_EXPIRE_DAYS = int(os.getenv("SESSION_EXPIRE_DAYS", "7"))

# Email OTP Password Reset (Brevo transactional email API)
BREVO_API_KEY = os.getenv("BREVO_API_KEY", "").strip()
BREVO_SENDER_EMAIL = os.getenv("BREVO_SENDER_EMAIL", "").strip()
BREVO_SENDER_NAME = os.getenv("BREVO_SENDER_NAME", "RAG PDF Chat").strip() or "RAG PDF Chat"
EMAIL_TIMEOUT_SECONDS = float(os.getenv("EMAIL_TIMEOUT_SECONDS", "15"))
OTP_HASH_SECRET = (
    os.getenv("OTP_HASH_SECRET", "").strip()
    or ("" if IS_PRODUCTION else secrets.token_urlsafe(32))
)
TURNSTILE_SECRET_KEY = os.getenv("TURNSTILE_SECRET_KEY", "").strip()
TRUSTED_PROXY_IPS = _parse_csv_list(os.getenv("TRUSTED_PROXY_IPS"), ["127.0.0.1", "::1"])
RATE_LIMIT_STORAGE_URI = (
    os.getenv("RATE_LIMIT_STORAGE_URI", os.getenv("REDIS_URL", "memory://")).strip()
    or "memory://"
)
GLOBAL_RATE_LIMIT = os.getenv("GLOBAL_RATE_LIMIT", "120/minute").strip() or "120/minute"
LOGIN_MAX_FAILED_ATTEMPTS = _clamp_int("LOGIN_MAX_FAILED_ATTEMPTS", 8, 3, 50)
LOGIN_LOCKOUT_SECONDS = _clamp_int("LOGIN_LOCKOUT_SECONDS", 900, 60, 86400)
MAX_JSON_BODY_BYTES = _clamp_int("MAX_JSON_BODY_BYTES", 262144, 16384, 5242880)
ALLOW_BODY_TOKENS = _parse_bool(os.getenv("ALLOW_BODY_TOKENS"), not IS_PRODUCTION)
MAX_REQUEST_FORM_TITLE_LENGTH = 160
OTP_EXPIRE_MINUTES = int(os.getenv("OTP_EXPIRE_MINUTES", "10"))
OTP_RESEND_COOLDOWN_SECONDS = int(os.getenv("OTP_RESEND_COOLDOWN_SECONDS", "60"))
OTP_MAX_ATTEMPTS = int(os.getenv("OTP_MAX_ATTEMPTS", "5"))
OTP_MAX_SENDS_PER_HOUR = int(os.getenv("OTP_MAX_SENDS_PER_HOUR", "5"))
RESET_TOKEN_EXPIRE_MINUTES = int(os.getenv("RESET_TOKEN_EXPIRE_MINUTES", "10"))
IS_EMAIL_CONFIGURED = bool(BREVO_API_KEY and BREVO_SENDER_EMAIL)

ACCESS_COOKIE_NAME = os.getenv("ACCESS_COOKIE_NAME", "access_token").strip() or "access_token"
REFRESH_COOKIE_NAME = os.getenv("REFRESH_COOKIE_NAME", "refresh_token").strip() or "refresh_token"
COOKIE_SECURE = _parse_bool(os.getenv("COOKIE_SECURE"), IS_PRODUCTION)
# Cross-site Vercel (*.vercel.app) -> Render (*.onrender.com) requires SameSite=None + Secure=True in production.
_default_samesite = "none" if (IS_PRODUCTION and COOKIE_SECURE) else "lax"
COOKIE_SAMESITE = (os.getenv("COOKIE_SAMESITE", _default_samesite).strip().lower()) or _default_samesite
if COOKIE_SAMESITE not in {"lax", "strict", "none"}:
    COOKIE_SAMESITE = _default_samesite
COOKIE_DOMAIN = os.getenv("COOKIE_DOMAIN", "").strip() or None

ALLOWED_ORIGINS = _parse_origins(os.getenv("ALLOWED_ORIGINS"))
ALLOWED_ORIGIN_REGEX = os.getenv("ALLOWED_ORIGIN_REGEX", "").strip() or None

# Upload & RAG limits
MAX_UPLOAD_SIZE_MB = int(os.getenv("MAX_UPLOAD_SIZE_MB", "15"))
MAX_PDF_PAGES = int(os.getenv("MAX_PDF_PAGES", "150"))
MAX_CHUNKS_PER_PDF = int(os.getenv("MAX_CHUNKS_PER_PDF", "1000"))
MAX_PDFS_PER_USER = int(os.getenv("MAX_PDFS_PER_USER", "25"))
MAX_PDFS_PER_CHAT = int(os.getenv("MAX_PDFS_PER_CHAT", "10"))
MAX_USER_STORAGE_MB = int(os.getenv("MAX_USER_STORAGE_MB", "100"))
MAX_MESSAGE_LENGTH = int(os.getenv("MAX_MESSAGE_LENGTH", "2000"))
TOP_K_CHUNKS = int(os.getenv("TOP_K_CHUNKS", "5"))
MIN_SIMILARITY_SCORE = float(os.getenv("MIN_SIMILARITY_SCORE", "0.25"))
CHAT_HISTORY_LIMIT = int(os.getenv("CHAT_HISTORY_LIMIT", "10"))
MAX_CONTEXT_CHARS = int(os.getenv("MAX_CONTEXT_CHARS", "14000"))
MAX_HISTORY_CHARS = int(os.getenv("MAX_HISTORY_CHARS", "4000"))

_PLACEHOLDER_SECRET_MARKERS = (
    "replace-with",
    "change-me",
    "changeme",
    "your-secret",
    "example-secret",
    "placeholder",
    "dev-secret",
    "insecure",
)


def _looks_like_placeholder(value: str) -> bool:
    lowered = value.lower()
    return any(marker in lowered for marker in _PLACEHOLDER_SECRET_MARKERS)


def validate_production_config() -> None:
    """Fail fast on insecure/incomplete production settings without ever logging secret values."""
    if not IS_PRODUCTION:
        return

    invalid: list[str] = []

    if not MONGODB_URI:
        invalid.append("MONGODB_URI")

    if not JWT_SECRET_KEY or len(JWT_SECRET_KEY) < 32 or _looks_like_placeholder(JWT_SECRET_KEY):
        invalid.append("JWT_SECRET_KEY")

    if (
        not OTP_HASH_SECRET
        or len(OTP_HASH_SECRET) < 32
        or _looks_like_placeholder(OTP_HASH_SECRET)
        or OTP_HASH_SECRET == JWT_SECRET_KEY
    ):
        invalid.append("OTP_HASH_SECRET")

    if not ALLOWED_ORIGINS:
        invalid.append("ALLOWED_ORIGINS")
    else:
        for origin in ALLOWED_ORIGINS:
            lowered = origin.lower()
            parsed = urlsplit(origin)
            if (
                origin == "*"
                or lowered == "null"
                or parsed.scheme != "https"
                or not parsed.netloc
            ):
                invalid.append("ALLOWED_ORIGINS")
                break

    if ALLOWED_ORIGIN_REGEX and not validate_allowed_origin_regex(ALLOWED_ORIGIN_REGEX):
        invalid.append("ALLOWED_ORIGIN_REGEX")

    if COOKIE_SECURE is not True:
        invalid.append("COOKIE_SECURE")

    if COOKIE_SAMESITE not in {"lax", "strict", "none"}:
        invalid.append("COOKIE_SAMESITE")

    if invalid:
        unique_names = list(dict.fromkeys(invalid))
        raise RuntimeError(
            "Invalid production configuration for environment variable(s): "
            + ", ".join(unique_names)
        )

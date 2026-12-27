import os
import secrets
from pathlib import Path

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


def _parse_origins(value: str | None) -> list[str]:
    if not value:
        return ["http://localhost:5173", "http://127.0.0.1:5173"]
    return [origin.strip().rstrip("/") for origin in value.split(",") if origin.strip()]


ENVIRONMENT = os.getenv("ENVIRONMENT", "development").strip().lower() or "development"
IS_PRODUCTION = ENVIRONMENT == "production"

MISTRAL_API_KEY = os.getenv("MISTRAL_API_KEY", "").strip()
MISTRAL_CHAT_MODEL = os.getenv("MISTRAL_CHAT_MODEL", "mistral-small-latest").strip() or "mistral-small-latest"
MISTRAL_EMBED_MODEL = os.getenv("MISTRAL_EMBED_MODEL", "mistral-embed").strip() or "mistral-embed"
MISTRAL_TIMEOUT_SECONDS = float(os.getenv("MISTRAL_TIMEOUT_SECONDS", "30"))
MISTRAL_MAX_RETRIES = int(os.getenv("MISTRAL_MAX_RETRIES", "2"))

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
MAX_USER_STORAGE_MB = int(os.getenv("MAX_USER_STORAGE_MB", "100"))
MAX_MESSAGE_LENGTH = int(os.getenv("MAX_MESSAGE_LENGTH", "2000"))
TOP_K_CHUNKS = int(os.getenv("TOP_K_CHUNKS", "5"))
MIN_SIMILARITY_SCORE = float(os.getenv("MIN_SIMILARITY_SCORE", "0.25"))
CHAT_HISTORY_LIMIT = int(os.getenv("CHAT_HISTORY_LIMIT", "10"))
MAX_CONTEXT_CHARS = int(os.getenv("MAX_CONTEXT_CHARS", "14000"))
MAX_HISTORY_CHARS = int(os.getenv("MAX_HISTORY_CHARS", "4000"))

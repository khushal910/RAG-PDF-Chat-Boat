import logging
import re
import threading
import time
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import SlowAPIMiddleware

from src import config
from src.router.auth_router import auth_router
from src.router.upload_router import router
from src.utils.mongo_db import ping_db
from src.utils.rate_limit import limiter
from src.utils.validation import SAFE_REQUEST_ID_PATTERN

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s %(message)s",
)
logger = logging.getLogger("rag_pdf_chat")

_REQUEST_ID_RE = re.compile(SAFE_REQUEST_ID_PATTERN)

_HEALTH_CACHE_TTL_SECONDS = 15.0
_health_cache_lock = threading.Lock()
_health_cache: dict[str, object] = {"expires_at": 0.0, "mongo_ok": False}


def _resolve_request_id(raw_value: str | None) -> str:
    if raw_value and _REQUEST_ID_RE.fullmatch(raw_value.strip()):
        return raw_value.strip()
    return uuid.uuid4().hex


def _apply_security_headers(response, request_id: str) -> None:
    response.headers["X-Request-ID"] = request_id
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Cache-Control"] = "no-store"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    response.headers["Content-Security-Policy"] = "default-src 'none'; frame-ancestors 'none'"
    if config.IS_PRODUCTION:
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"


def _is_upload_path(path: str) -> bool:
    if path in {"/api/upload", "/api/chats/upload"}:
        return True
    return path.startswith("/api/chats/") and path.endswith("/pdfs")


def _max_body_bytes_for_path(path: str) -> int:
    if _is_upload_path(path):
        return (config.MAX_UPLOAD_SIZE_MB * config.MAX_PDFS_PER_CHAT + 2) * 1024 * 1024
    return config.MAX_JSON_BODY_BYTES


class _BodyTooLargeError(Exception):
    pass


class BodySizeLimitMiddleware:
    """Enforce request body size caps before parsing, covering both Content-Length and chunked bodies."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        method = scope.get("method", "").upper()
        if method not in {"POST", "PUT", "PATCH", "DELETE"}:
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "")
        limit = _max_body_bytes_for_path(path)
        headers = {k.lower(): v for k, v in scope.get("headers", [])}
        request_id = _resolve_request_id(
            headers.get(b"x-request-id", b"").decode("latin-1", errors="ignore")
        )

        content_length_raw = headers.get(b"content-length")
        if content_length_raw is not None:
            try:
                content_length = int(content_length_raw.decode("ascii"))
            except (ValueError, UnicodeDecodeError):
                response = JSONResponse(
                    status_code=400,
                    content={"detail": "Invalid Content-Length header."},
                )
                _apply_security_headers(response, request_id)
                await response(scope, receive, send)
                return

            if content_length < 0:
                response = JSONResponse(
                    status_code=400,
                    content={"detail": "Invalid Content-Length header."},
                )
                _apply_security_headers(response, request_id)
                await response(scope, receive, send)
                return

            if content_length > limit:
                response = JSONResponse(
                    status_code=413,
                    content={"detail": "Request payload is too large."},
                )
                _apply_security_headers(response, request_id)
                await response(scope, receive, send)
                return

        bytes_seen = 0
        response_started = False

        async def limited_receive():
            nonlocal bytes_seen
            message = await receive()
            if message.get("type") == "http.request":
                body = message.get("body", b"")
                bytes_seen += len(body)
                if bytes_seen > limit:
                    raise _BodyTooLargeError()
            return message

        async def tracking_send(message):
            nonlocal response_started
            if message.get("type") == "http.response.start":
                response_started = True
            await send(message)

        try:
            await self.app(scope, limited_receive, tracking_send)
        except _BodyTooLargeError:
            if not response_started:
                response = JSONResponse(
                    status_code=413,
                    content={"detail": "Request payload is too large."},
                )
                _apply_security_headers(response, request_id)
                await response(scope, receive, send)
            return


@asynccontextmanager
async def lifespan(_app: FastAPI):
    config.validate_production_config()
    yield


app = FastAPI(
    title="RAG PDF Chat API",
    docs_url=None if config.IS_PRODUCTION else "/docs",
    redoc_url=None if config.IS_PRODUCTION else "/redoc",
    openapi_url=None if config.IS_PRODUCTION else "/openapi.json",
    lifespan=lifespan,
)

app.state.limiter = limiter
app.add_middleware(SlowAPIMiddleware)
app.add_middleware(BodySizeLimitMiddleware)

_validated_origin_regex: str | None = None
if config.ALLOWED_ORIGIN_REGEX:
    if config.validate_allowed_origin_regex(config.ALLOWED_ORIGIN_REGEX):
        _validated_origin_regex = config.ALLOWED_ORIGIN_REGEX
    else:
        logger.warning("Ignoring unsafe or invalid ALLOWED_ORIGIN_REGEX.")

allow_credentials = "*" not in config.ALLOWED_ORIGINS

app.add_middleware(
    CORSMiddleware,
    allow_origins=config.ALLOWED_ORIGINS,
    allow_origin_regex=_validated_origin_regex,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization", "X-Requested-With", "X-Request-ID"],
    expose_headers=["X-Request-ID", "Retry-After"],
    allow_credentials=allow_credentials,
)


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    request_id = getattr(request.state, "request_id", _resolve_request_id(None))
    errors = [
        {
            "loc": list(err.get("loc", ())),
            "msg": str(err.get("msg", "Invalid value.")),
        }
        for err in exc.errors()
    ]
    response = JSONResponse(status_code=422, content={"detail": errors})
    _apply_security_headers(response, request_id)
    return response


@app.exception_handler(RateLimitExceeded)
async def rate_limit_handler(request: Request, exc: RateLimitExceeded):
    request_id = getattr(request.state, "request_id", _resolve_request_id(None))
    response = JSONResponse(
        status_code=429,
        content={"detail": "Too many requests. Please slow down and try again shortly."},
    )
    view_limit = getattr(request.state, "view_rate_limit", None)
    if view_limit is not None:
        try:
            response = limiter._inject_headers(response, view_limit)
        except Exception:
            pass
    _apply_security_headers(response, request_id)
    return response


@app.middleware("http")
async def security_and_request_id_middleware(request: Request, call_next):
    request_id = _resolve_request_id(request.headers.get("X-Request-ID"))
    request.state.request_id = request_id
    start = time.perf_counter()

    try:
        response = await call_next(request)
    except Exception as exc:
        logger.error(
            "Unhandled error request_id=%s path=%s error_type=%s",
            request_id,
            request.url.path,
            type(exc).__name__,
        )
        response = JSONResponse(
            status_code=500,
            content={"detail": "Internal server error.", "request_id": request_id},
        )
        _apply_security_headers(response, request_id)
        return response

    duration_ms = round((time.perf_counter() - start) * 1000, 1)
    _apply_security_headers(response, request_id)

    logger.info(
        "request_id=%s method=%s path=%s status=%s duration_ms=%s",
        request_id,
        request.method,
        request.url.path,
        response.status_code,
        duration_ms,
    )
    return response


@app.get("/")
def root():
    return {"status": "ok", "service": "rag-pdf-chat-api"}


@app.get("/health/live")
def health_live():
    return {"status": "ok"}


def _cached_mongo_ping() -> bool:
    if not config.MONGODB_URI:
        return False

    now = time.monotonic()
    with _health_cache_lock:
        if now < float(_health_cache["expires_at"]):
            return bool(_health_cache["mongo_ok"])

    mongo_ok = False
    try:
        mongo_ok = bool(ping_db())
    except Exception as exc:
        logger.error("Health check MongoDB failure: %s", type(exc).__name__)

    with _health_cache_lock:
        _health_cache["mongo_ok"] = mongo_ok
        _health_cache["expires_at"] = time.monotonic() + _HEALTH_CACHE_TTL_SECONDS

    return mongo_ok


@app.get("/health/ready")
@app.get("/health")
def health_ready():
    mongo_ok = _cached_mongo_ping()
    if mongo_ok:
        return JSONResponse(content={"status": "ok"}, status_code=200)
    return JSONResponse(content={"status": "degraded"}, status_code=503)


app.include_router(auth_router, prefix="/api")
app.include_router(router, prefix="/api")

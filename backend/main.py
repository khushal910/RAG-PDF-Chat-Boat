import logging
import time
import uuid

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import SlowAPIMiddleware

from src.config import (
    AI_PROVIDER,
    ALLOWED_ORIGINS,
    ALLOWED_ORIGIN_REGEX,
    IS_AI_CONFIGURED,
    IS_EMAIL_CONFIGURED,
    IS_PRODUCTION,
    JWT_SECRET_KEY,
    MONGODB_URI,
)
from src.router.auth_router import auth_router
from src.router.upload_router import router
from src.utils.mongo_db import check_vector_index_exists, ping_db
from src.utils.rate_limit import limiter

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s %(message)s",
)
logger = logging.getLogger("rag_pdf_chat")

app = FastAPI(
    title="RAG PDF Chat API",
    docs_url=None if IS_PRODUCTION else "/docs",
    redoc_url=None if IS_PRODUCTION else "/redoc",
    openapi_url=None if IS_PRODUCTION else "/openapi.json",
)

app.state.limiter = limiter
app.add_middleware(SlowAPIMiddleware)

allow_credentials = "*" not in ALLOWED_ORIGINS

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_origin_regex=ALLOWED_ORIGIN_REGEX,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization", "X-Requested-With", "X-Request-ID"],
    allow_credentials=allow_credentials,
)


@app.exception_handler(RateLimitExceeded)
async def rate_limit_handler(request: Request, exc: RateLimitExceeded):
    return JSONResponse(
        status_code=429,
        content={"detail": "Too many requests. Please slow down and try again shortly."},
    )


@app.middleware("http")
async def security_and_request_id_middleware(request: Request, call_next):
    request_id = request.headers.get("X-Request-ID") or str(uuid.uuid4())
    start = time.perf_counter()

    try:
        response = await call_next(request)
    except Exception:
        logger.exception("Unhandled error request_id=%s path=%s", request_id, request.url.path)
        return JSONResponse(
            status_code=500,
            content={"detail": "Internal server error.", "request_id": request_id},
            headers={"X-Request-ID": request_id},
        )

    duration_ms = round((time.perf_counter() - start) * 1000, 1)
    response.headers["X-Request-ID"] = request_id
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Cache-Control"] = "no-store"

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


@app.get("/health/ready")
@app.get("/health")
def health_ready():
    mongo_ok = False
    vector_index_ok = False
    if MONGODB_URI:
        try:
            mongo_ok = ping_db()
            if mongo_ok:
                vector_index_ok = check_vector_index_exists()
        except Exception as exc:
            logger.error("Health check MongoDB failure: %s", exc)

    jwt_ok = bool(JWT_SECRET_KEY and len(JWT_SECRET_KEY) >= 32)
    ai_ok = bool(IS_AI_CONFIGURED)

    payload = {
        "status": "ok" if (mongo_ok and ai_ok and jwt_ok) else "degraded",
        "mongodb_connected": mongo_ok,
        "vector_index_ready": vector_index_ok,
        "ai_provider": AI_PROVIDER,
        "ai_configured": ai_ok,
        "auth_configured": jwt_ok,
        "email_configured": IS_EMAIL_CONFIGURED,
    }
    status_code = 200 if mongo_ok else 503
    return JSONResponse(content=payload, status_code=status_code)


app.include_router(auth_router, prefix="/api")
app.include_router(router, prefix="/api")

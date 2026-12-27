from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from src.config import (
    ALLOWED_ORIGINS,
    ALLOWED_ORIGIN_REGEX,
    MISTRAL_API_KEY,
    MONGODB_URI,
)
from src.router.upload_router import router
from src.utils.mongo_db import ping_db

app = FastAPI(title="RAG PDF Chat API")

allow_credentials = "*" not in ALLOWED_ORIGINS

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_origin_regex=ALLOWED_ORIGIN_REGEX,
    allow_methods=["*"],
    allow_headers=["*"],
    allow_credentials=allow_credentials,
)


@app.get("/")
def root():
    return {"status": "ok", "service": "rag-pdf-chat-api"}


@app.get("/health")
def health():
    mongo_ok = False
    mongo_error = None
    if MONGODB_URI:
        try:
            mongo_ok = ping_db()
        except Exception as exc:
            mongo_error = str(exc)
    else:
        mongo_error = "MONGODB_URI is not configured"

    payload = {
        "status": "ok" if mongo_ok and bool(MISTRAL_API_KEY) else "degraded",
        "mongodb_connected": mongo_ok,
        "mistral_configured": bool(MISTRAL_API_KEY),
    }
    if mongo_error:
        payload["mongodb_error"] = mongo_error

    status_code = 200 if mongo_ok else 503
    return JSONResponse(content=payload, status_code=status_code)


app.include_router(router, prefix="/api")

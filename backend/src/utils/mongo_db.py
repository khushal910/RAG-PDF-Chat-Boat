from datetime import datetime, timezone
from typing import Any

import certifi
from pymongo import ASCENDING, DESCENDING, MongoClient
from pymongo.database import Database
from pymongo.errors import PyMongoError

from src.config import MONGODB_DB_NAME, MONGODB_URI, MONGODB_VECTOR_INDEX

_client: MongoClient | None = None
_indexes_initialized = False


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _uses_tls(uri: str) -> bool:
    lowered = uri.lower()
    return lowered.startswith("mongodb+srv://") or "tls=true" in lowered or "ssl=true" in lowered


def get_client() -> MongoClient:
    global _client
    if _client is None:
        if not MONGODB_URI:
            raise RuntimeError("MONGODB_URI environment variable is not set.")
        client_kwargs: dict[str, Any] = {
            "serverSelectionTimeoutMS": 10000,
            "connectTimeoutMS": 10000,
            "socketTimeoutMS": 25000,
            "maxPoolSize": 20,
            "minPoolSize": 1,
        }
        if _uses_tls(MONGODB_URI):
            client_kwargs["tlsCAFile"] = certifi.where()
        _client = MongoClient(MONGODB_URI, **client_kwargs)
    return _client


def get_db() -> Database:
    global _indexes_initialized
    db = get_client()[MONGODB_DB_NAME]
    if not _indexes_initialized:
        _ensure_indexes(db)
        _indexes_initialized = True
    return db


def _ensure_indexes(db: Database) -> None:
    # Users
    db["users"].create_index([("user_id", ASCENDING)], unique=True)
    db["users"].create_index([("email", ASCENDING)], unique=True)

    # Sessions (TTL index cleans up expired sessions automatically)
    db["sessions"].create_index([("session_id", ASCENDING)], unique=True)
    db["sessions"].create_index([("refresh_token_hash", ASCENDING)], unique=True)
    db["sessions"].create_index([("user_id", ASCENDING)])
    db["sessions"].create_index([("expires_at", ASCENDING)], expireAfterSeconds=0)

    # Password reset OTPs & single-use reset tokens (TTL indexes auto-clean expired entries)
    db["password_reset_otps"].create_index([("otp_id", ASCENDING)], unique=True)
    db["password_reset_otps"].create_index([("email", ASCENDING), ("created_at", DESCENDING)])
    db["password_reset_otps"].create_index([("user_id", ASCENDING)])
    db["password_reset_otps"].create_index([("expires_at", ASCENDING)], expireAfterSeconds=0)

    db["password_reset_tokens"].create_index([("token_hash", ASCENDING)], unique=True)
    db["password_reset_tokens"].create_index([("user_id", ASCENDING)])
    db["password_reset_tokens"].create_index([("expires_at", ASCENDING)], expireAfterSeconds=0)

    # Documents, chunks, messages (all scoped by user_id)
    db["documents"].create_index([("pdf_id", ASCENDING)], unique=True)
    db["documents"].create_index([("user_id", ASCENDING), ("updated_at", DESCENDING)])
    db["documents"].create_index([("user_id", ASCENDING), ("content_hash", ASCENDING)])
    db["chunks"].create_index([("pdf_id", ASCENDING), ("user_id", ASCENDING), ("chunk_index", ASCENDING)])
    db["messages"].create_index([("pdf_id", ASCENDING), ("user_id", ASCENDING), ("created_at", ASCENDING)])


def ping_db() -> bool:
    get_client().admin.command("ping")
    return True


def check_vector_index_exists() -> bool:
    try:
        db = get_db()
        indexes = list(db["chunks"].list_search_indexes(name=MONGODB_VECTOR_INDEX))
        return len(indexes) > 0
    except PyMongoError:
        return False


def _serialize_datetime(value: Any) -> str | None:
    if isinstance(value, datetime):
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.isoformat()
    return None


def _serialize_user(user: dict[str, Any]) -> dict[str, Any]:
    return {
        "user_id": user["user_id"],
        "email": user["email"],
        "name": user.get("name", ""),
        "created_at": _serialize_datetime(user.get("created_at")),
    }


def _serialize_document(
    doc: dict[str, Any],
    stats: dict[str, Any] | None = None,
) -> dict[str, Any]:
    last_message = ""
    if stats and stats.get("last_message"):
        compact = " ".join(str(stats["last_message"]).split())
        last_message = compact[:120] + ("…" if len(compact) > 120 else "")

    return {
        "pdf_id": doc["pdf_id"],
        "filename": doc.get("filename", "Untitled.pdf"),
        "size_bytes": doc.get("size_bytes", 0),
        "page_count": doc.get("page_count", 0),
        "chunk_count": doc.get("chunk_count", 0),
        "status": doc.get("status", "ready"),
        "message_count": int(stats.get("message_count", 0)) if stats else 0,
        "last_message": last_message,
        "last_message_role": stats.get("last_message_role", "") if stats else "",
        "last_message_at": _serialize_datetime(stats.get("last_message_at")) if stats else None,
        "created_at": _serialize_datetime(doc.get("created_at")),
        "updated_at": _serialize_datetime(doc.get("updated_at")),
    }


def _serialize_message(msg: dict[str, Any]) -> dict[str, Any]:
    return {
        "role": msg["role"],
        "content": msg["content"],
        "sources": msg.get("sources") or [],
        "created_at": _serialize_datetime(msg.get("created_at")),
    }


# ---------- Users ----------

def create_user(user_id: str, email: str, name: str, password_hash: str) -> dict[str, Any]:
    db = get_db()
    now = _utc_now()
    user_doc = {
        "user_id": user_id,
        "email": email,
        "name": name,
        "password_hash": password_hash,
        "created_at": now,
        "updated_at": now,
    }
    db["users"].insert_one(user_doc)
    return _serialize_user(user_doc)


def get_user_by_email(email: str) -> dict[str, Any] | None:
    db = get_db()
    return db["users"].find_one({"email": email}, {"_id": 0})


def get_user_by_id(user_id: str) -> dict[str, Any] | None:
    db = get_db()
    user = db["users"].find_one({"user_id": user_id}, {"_id": 0, "password_hash": 0})
    return _serialize_user(user) if user else None


def update_user_password_hash(user_id: str, password_hash: str) -> None:
    db = get_db()
    db["users"].update_one(
        {"user_id": user_id},
        {"$set": {"password_hash": password_hash, "updated_at": _utc_now()}},
    )


# ---------- Sessions (7-day persistent login) ----------

def create_session(
    session_id: str,
    user_id: str,
    refresh_token_hash: str,
    expires_at: datetime,
    user_agent: str = "",
    ip_address: str = "",
) -> dict[str, Any]:
    db = get_db()
    now = _utc_now()
    session_doc = {
        "session_id": session_id,
        "user_id": user_id,
        "refresh_token_hash": refresh_token_hash,
        "user_agent": (user_agent or "")[:250],
        "ip_address": (ip_address or "")[:64],
        "revoked": False,
        "created_at": now,
        "last_used_at": now,
        "expires_at": expires_at,
    }
    db["sessions"].insert_one(session_doc)
    return session_doc


def get_session_by_id(session_id: str) -> dict[str, Any] | None:
    db = get_db()
    return db["sessions"].find_one({"session_id": session_id}, {"_id": 0})


def get_session_by_refresh_hash(refresh_token_hash: str) -> dict[str, Any] | None:
    db = get_db()
    return db["sessions"].find_one({"refresh_token_hash": refresh_token_hash}, {"_id": 0})


def rotate_session_refresh_token(session_id: str, new_refresh_hash: str) -> bool:
    db = get_db()
    result = db["sessions"].update_one(
        {"session_id": session_id, "revoked": False},
        {"$set": {"refresh_token_hash": new_refresh_hash, "last_used_at": _utc_now()}},
    )
    return result.modified_count == 1


def revoke_session(session_id: str, user_id: str | None = None) -> bool:
    db = get_db()
    query: dict[str, Any] = {"session_id": session_id}
    if user_id:
        query["user_id"] = user_id
    result = db["sessions"].update_one(query, {"$set": {"revoked": True, "last_used_at": _utc_now()}})
    return result.modified_count == 1


def revoke_all_user_sessions(user_id: str) -> int:
    db = get_db()
    result = db["sessions"].update_many(
        {"user_id": user_id, "revoked": False},
        {"$set": {"revoked": True, "last_used_at": _utc_now()}},
    )
    return result.modified_count


# ---------- Password Reset OTPs & Tokens ----------

def count_recent_otps(email: str, since: datetime) -> int:
    db = get_db()
    return db["password_reset_otps"].count_documents(
        {"email": email, "created_at": {"$gte": since}}
    )


def get_latest_otp(email: str) -> dict[str, Any] | None:
    db = get_db()
    return db["password_reset_otps"].find_one(
        {"email": email},
        {"_id": 0},
        sort=[("created_at", DESCENDING)],
    )


def get_active_password_reset_otp(email: str) -> dict[str, Any] | None:
    db = get_db()
    return db["password_reset_otps"].find_one(
        {"email": email, "used": False},
        {"_id": 0},
        sort=[("created_at", DESCENDING)],
    )


def create_password_reset_otp(
    otp_id: str,
    user_id: str,
    email: str,
    otp_hash: str,
    expires_at: datetime,
    ip_address: str = "",
) -> dict[str, Any]:
    db = get_db()
    now = _utc_now()
    # Invalidate any older unused OTPs for this account so only the latest code works
    db["password_reset_otps"].update_many(
        {"user_id": user_id, "used": False},
        {"$set": {"used": True, "invalidated_at": now}},
    )
    doc = {
        "otp_id": otp_id,
        "user_id": user_id,
        "email": email,
        "otp_hash": otp_hash,
        "attempts": 0,
        "used": False,
        "ip_address": (ip_address or "")[:64],
        "created_at": now,
        "expires_at": expires_at,
    }
    db["password_reset_otps"].insert_one(doc)
    return doc


def delete_password_reset_otp(otp_id: str) -> None:
    db = get_db()
    db["password_reset_otps"].delete_one({"otp_id": otp_id})


def increment_otp_attempts(otp_id: str, max_attempts: int) -> int:
    db = get_db()
    updated = db["password_reset_otps"].find_one_and_update(
        {"otp_id": otp_id, "used": False},
        {"$inc": {"attempts": 1}},
        projection={"_id": 0, "attempts": 1},
        return_document=True,
    )
    attempts = int(updated.get("attempts", 0)) if updated else max_attempts
    if attempts >= max_attempts:
        db["password_reset_otps"].update_one(
            {"otp_id": otp_id},
            {"$set": {"used": True, "locked_at": _utc_now()}},
        )
    return attempts


def consume_password_reset_otp(otp_id: str) -> dict[str, Any] | None:
    db = get_db()
    return db["password_reset_otps"].find_one_and_update(
        {"otp_id": otp_id, "used": False},
        {"$set": {"used": True, "verified_at": _utc_now()}},
        projection={"_id": 0},
        return_document=True,
    )


def create_password_reset_token(
    user_id: str,
    token_hash: str,
    expires_at: datetime,
) -> None:
    db = get_db()
    now = _utc_now()
    db["password_reset_tokens"].update_many(
        {"user_id": user_id, "used": False},
        {"$set": {"used": True, "invalidated_at": now}},
    )
    db["password_reset_tokens"].insert_one(
        {
            "user_id": user_id,
            "token_hash": token_hash,
            "used": False,
            "created_at": now,
            "expires_at": expires_at,
        }
    )


def consume_password_reset_token(token_hash: str, now: datetime) -> dict[str, Any] | None:
    db = get_db()
    return db["password_reset_tokens"].find_one_and_update(
        {"token_hash": token_hash, "used": False, "expires_at": {"$gt": now}},
        {"$set": {"used": True, "consumed_at": now}},
        projection={"_id": 0},
        return_document=True,
    )


# ---------- Documents, Chunks & Messages (strictly user-scoped) ----------

def get_user_storage_usage(user_id: str) -> tuple[int, int]:
    """Returns (document_count, total_size_bytes) for a user."""
    db = get_db()
    pipeline = [
        {"$match": {"user_id": user_id}},
        {"$group": {"_id": None, "count": {"$sum": 1}, "total_bytes": {"$sum": "$size_bytes"}}},
    ]
    rows = list(db["documents"].aggregate(pipeline))
    if not rows:
        return 0, 0
    return int(rows[0].get("count", 0)), int(rows[0].get("total_bytes", 0))


def find_document_by_hash(user_id: str, content_hash: str) -> dict[str, Any] | None:
    db = get_db()
    doc = db["documents"].find_one(
        {"user_id": user_id, "content_hash": content_hash, "status": "ready"},
        {"_id": 0},
    )
    return _serialize_document(doc) if doc else None


def store_document_and_chunks(
    user_id: str,
    pdf_id: str,
    filename: str,
    size_bytes: int,
    page_count: int,
    content_hash: str,
    chunk_records: list[dict[str, Any]],
    embeddings: list[list[float]],
) -> dict[str, Any]:
    db = get_db()
    now = _utc_now()

    document = {
        "user_id": user_id,
        "pdf_id": pdf_id,
        "filename": filename,
        "size_bytes": size_bytes,
        "page_count": page_count,
        "chunk_count": len(chunk_records),
        "content_hash": content_hash,
        "status": "processing",
        "created_at": now,
        "updated_at": now,
    }
    db["documents"].insert_one(document)

    try:
        chunk_docs = [
            {
                "user_id": user_id,
                "pdf_id": pdf_id,
                "chunk_index": record["chunk_index"],
                "page_number": record["page_number"],
                "text": record["text"],
                "embedding": embedding,
            }
            for record, embedding in zip(chunk_records, embeddings)
        ]
        if chunk_docs:
            db["chunks"].insert_many(chunk_docs)

        db["documents"].update_one(
            {"pdf_id": pdf_id, "user_id": user_id},
            {"$set": {"status": "ready", "updated_at": _utc_now()}},
        )
        document["status"] = "ready"
    except Exception:
        # Roll back partial document/chunks so no broken 0-chunk record remains in History
        db["chunks"].delete_many({"pdf_id": pdf_id, "user_id": user_id})
        db["documents"].delete_one({"pdf_id": pdf_id, "user_id": user_id})
        raise

    return _serialize_document(document)


def list_documents(user_id: str, limit: int = 50, search: str = "") -> list[dict[str, Any]]:
    db = get_db()
    safe_limit = max(1, min(limit, 100))
    query: dict[str, Any] = {"user_id": user_id, "status": "ready"}
    clean_search = (search or "").strip()
    if clean_search:
        import re
        query["filename"] = {"$regex": re.escape(clean_search), "$options": "i"}

    docs = list(
        db["documents"]
        .find(query, {"_id": 0})
        .sort("updated_at", DESCENDING)
        .limit(safe_limit)
    )
    if not docs:
        return []

    pdf_ids = [doc["pdf_id"] for doc in docs]
    message_stats: dict[str, dict[str, Any]] = {}
    pipeline = [
        {"$match": {"user_id": user_id, "pdf_id": {"$in": pdf_ids}}},
        {"$sort": {"created_at": DESCENDING}},
        {
            "$group": {
                "_id": "$pdf_id",
                "message_count": {"$sum": 1},
                "last_message": {"$first": "$content"},
                "last_message_role": {"$first": "$role"},
                "last_message_at": {"$first": "$created_at"},
            }
        },
    ]
    for row in db["messages"].aggregate(pipeline):
        message_stats[row["_id"]] = row

    return [_serialize_document(doc, message_stats.get(doc["pdf_id"])) for doc in docs]


def get_document(pdf_id: str, user_id: str) -> dict[str, Any] | None:
    db = get_db()
    doc = db["documents"].find_one({"pdf_id": pdf_id, "user_id": user_id}, {"_id": 0})
    if not doc:
        return None
    message_count = db["messages"].count_documents({"pdf_id": pdf_id, "user_id": user_id})
    return _serialize_document(doc, {"message_count": message_count})


def rename_document(pdf_id: str, user_id: str, filename: str) -> dict[str, Any] | None:
    db = get_db()
    doc = db["documents"].find_one_and_update(
        {"pdf_id": pdf_id, "user_id": user_id},
        {"$set": {"filename": filename}},
        projection={"_id": 0},
        return_document=True,
    )
    if not doc:
        return None
    message_count = db["messages"].count_documents({"pdf_id": pdf_id, "user_id": user_id})
    return _serialize_document(doc, {"message_count": message_count})


def clear_document_messages(pdf_id: str, user_id: str) -> int | None:
    db = get_db()
    existing = db["documents"].find_one({"pdf_id": pdf_id, "user_id": user_id}, {"_id": 1})
    if not existing:
        return None
    result = db["messages"].delete_many({"pdf_id": pdf_id, "user_id": user_id})
    return result.deleted_count


def delete_document(pdf_id: str, user_id: str) -> bool:
    db = get_db()
    existing = db["documents"].find_one({"pdf_id": pdf_id, "user_id": user_id}, {"_id": 1})
    if not existing:
        return False

    # Delete child records first so a crash mid-delete cannot leave orphan chunks eating storage
    db["chunks"].delete_many({"pdf_id": pdf_id, "user_id": user_id})
    db["messages"].delete_many({"pdf_id": pdf_id, "user_id": user_id})
    result = db["documents"].delete_one({"pdf_id": pdf_id, "user_id": user_id})
    return result.deleted_count == 1


def save_message_pair(
    user_id: str,
    pdf_id: str,
    user_content: str,
    assistant_content: str,
    sources: list[dict[str, Any]] | None = None,
) -> None:
    db = get_db()
    now = _utc_now()
    docs = [
        {
            "user_id": user_id,
            "pdf_id": pdf_id,
            "role": "user",
            "content": user_content,
            "sources": [],
            "created_at": now,
        },
        {
            "user_id": user_id,
            "pdf_id": pdf_id,
            "role": "assistant",
            "content": assistant_content,
            "sources": sources or [],
            "created_at": datetime.fromtimestamp(now.timestamp() + 0.001, tz=timezone.utc),
        },
    ]
    db["messages"].insert_many(docs)
    db["documents"].update_one(
        {"pdf_id": pdf_id, "user_id": user_id},
        {"$set": {"updated_at": now}},
    )


def get_messages(pdf_id: str, user_id: str, limit: int | None = None) -> list[dict[str, Any]]:
    db = get_db()
    query = db["messages"].find({"pdf_id": pdf_id, "user_id": user_id}, {"_id": 0})
    if limit is not None and limit > 0:
        docs = list(query.sort("created_at", DESCENDING).limit(limit))
        docs.reverse()
    else:
        docs = list(query.sort("created_at", ASCENDING))
    return [_serialize_message(doc) for doc in docs]

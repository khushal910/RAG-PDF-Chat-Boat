import logging
import math
import threading
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urlsplit

import certifi
import gridfs
from pymongo import ASCENDING, DESCENDING, MongoClient, ReturnDocument
from pymongo.database import Database
from pymongo.errors import DuplicateKeyError, PyMongoError

from src.config import IS_PRODUCTION, MONGODB_DB_NAME, MONGODB_URI, MONGODB_VECTOR_INDEX

logger = logging.getLogger(__name__)

_client: MongoClient | None = None
_client_lock = threading.Lock()
_indexes_initialized = False
_legacy_migrated_users: set[str] = set()
_legacy_migration_lock = threading.Lock()
_MAX_MIGRATED_CACHE_SIZE = 5000
_DEFAULT_MESSAGES_LIMIT = 200
_MAX_MESSAGES_LIMIT = 500
_UTC_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _ensure_utc(value: Any) -> datetime | None:
    if not isinstance(value, datetime):
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _normalize_email(email: str) -> str:
    return (email or "").strip().lower()


def _uses_tls(uri: str) -> bool:
    lowered = uri.lower()
    return lowered.startswith("mongodb+srv://") or "tls=true" in lowered or "ssl=true" in lowered


def _is_local_or_internal_uri(uri: str) -> bool:
    try:
        # Handle comma-separated replica set hosts by inspecting the authority portion
        authority = uri.split("://", 1)[1].split("/", 1)[0].split("?", 1)[0]
        hosts_part = authority.rsplit("@", 1)[-1]
        for entry in hosts_part.split(","):
            host = urlsplit(f"//{entry.strip()}").hostname or ""
            host_lower = host.lower()
            if not host_lower:
                continue
            if host_lower in {"localhost", "127.0.0.1", "::1"}:
                continue
            if host_lower.endswith((".internal", ".local")) or "." not in host_lower:
                continue
            return False
        return True
    except Exception:
        return False


def get_client() -> MongoClient:
    global _client
    if _client is None:
        with _client_lock:
            if _client is None:
                if not MONGODB_URI:
                    raise RuntimeError("MONGODB_URI environment variable is not set.")
                if IS_PRODUCTION and not _uses_tls(MONGODB_URI) and not _is_local_or_internal_uri(MONGODB_URI):
                    logger.warning(
                        "MONGODB_URI does not enable TLS in production. Use mongodb+srv:// or tls=true."
                    )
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
        with _client_lock:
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

    # Login brute-force lockout & OTP send rate limits (TTL auto-cleanup)
    db["login_attempts"].create_index([("expires_at", ASCENDING)], expireAfterSeconds=0)
    db["otp_rate_limits"].create_index([("expires_at", ASCENDING)], expireAfterSeconds=0)

    # Documents, chats, chunks, messages (all strictly scoped by user_id + chat_ids membership)
    db["documents"].create_index([("pdf_id", ASCENDING)], unique=True)
    db["documents"].create_index([("user_id", ASCENDING), ("chat_id", ASCENDING)])
    db["documents"].create_index([("user_id", ASCENDING), ("chat_ids", ASCENDING)])
    db["documents"].create_index([("user_id", ASCENDING), ("updated_at", DESCENDING)])
    db["documents"].create_index([("user_id", ASCENDING), ("content_hash", ASCENDING)])
    db["chats"].create_index([("chat_id", ASCENDING)], unique=True)
    db["chats"].create_index([("user_id", ASCENDING), ("updated_at", DESCENDING)])
    db["chunks"].create_index([("pdf_id", ASCENDING), ("user_id", ASCENDING), ("chunk_index", ASCENDING)])
    db["chunks"].create_index([("user_id", ASCENDING), ("chat_ids", ASCENDING), ("pdf_id", ASCENDING)])
    db["messages"].create_index([("pdf_id", ASCENDING), ("user_id", ASCENDING), ("created_at", ASCENDING)])
    db["messages"].create_index([("chat_id", ASCENDING), ("user_id", ASCENDING), ("created_at", ASCENDING)])
    db["pdf_files.files"].create_index(
        [("metadata.user_id", ASCENDING), ("metadata.chat_ids", ASCENDING), ("metadata.pdf_id", ASCENDING)]
    )


def _get_gridfs(db: Database) -> gridfs.GridFS:
    return gridfs.GridFS(db, collection="pdf_files")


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


def _extract_chat_ids(doc: dict[str, Any]) -> list[str]:
    raw_list = doc.get("chat_ids")
    if isinstance(raw_list, list):
        return list(dict.fromkeys([str(cid) for cid in raw_list if cid]))
    legacy_cid = doc.get("chat_id")
    if legacy_cid:
        return [str(legacy_cid)]
    return [doc["pdf_id"]] if doc.get("pdf_id") else []


def _chat_membership_clause(chat_id: str) -> dict[str, Any]:
    return {"$or": [{"chat_ids": chat_id}, {"chat_id": chat_id}]}


def _serialize_document(
    doc: dict[str, Any],
    stats: dict[str, Any] | None = None,
) -> dict[str, Any]:
    last_message = ""
    if stats and stats.get("last_message"):
        compact = " ".join(str(stats["last_message"]).split())
        last_message = compact[:120] + ("…" if len(compact) > 120 else "")
    chat_ids = _extract_chat_ids(doc)

    return {
        "pdf_id": doc["pdf_id"],
        "chat_id": doc.get("chat_id", chat_ids[0] if chat_ids else doc["pdf_id"]),
        "chat_ids": chat_ids,
        "shared_chat_count": len(chat_ids),
        "filename": doc.get("filename", "Untitled.pdf"),
        "size_bytes": doc.get("size_bytes", 0),
        "page_count": doc.get("page_count", 0),
        "chunk_count": doc.get("chunk_count", 0),
        "has_file": bool(doc.get("has_file", False)),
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
    normalized_email = _normalize_email(email)
    user_doc = {
        "user_id": user_id,
        "email": normalized_email,
        "name": name,
        "password_hash": password_hash,
        "created_at": now,
        "updated_at": now,
    }
    db["users"].insert_one(user_doc)
    return _serialize_user(user_doc)


def get_user_by_email(email: str) -> dict[str, Any] | None:
    db = get_db()
    return db["users"].find_one({"email": _normalize_email(email)}, {"_id": 0})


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


def update_user_profile(user_id: str, name: str) -> dict[str, Any] | None:
    """Updates editable profile fields only. Email is intentionally immutable."""
    db = get_db()
    user = db["users"].find_one_and_update(
        {"user_id": user_id},
        {"$set": {"name": name, "updated_at": _utc_now()}},
        projection={"_id": 0, "password_hash": 0},
        return_document=True,
    )
    return _serialize_user(user) if user else None


# ---------- Login Brute-Force Lockout ----------

def check_login_lockout(email: str) -> int:
    normalized = _normalize_email(email)
    if not normalized:
        return 0
    db = get_db()
    doc = db["login_attempts"].find_one({"_id": normalized}, {"locked_until": 1})
    if not doc:
        return 0
    locked_until = _ensure_utc(doc.get("locked_until"))
    if locked_until is None:
        return 0
    remaining = (locked_until - _utc_now()).total_seconds()
    return max(0, math.ceil(remaining)) if remaining > 0 else 0


def record_failed_login(
    email: str,
    max_attempts: int = 8,
    lockout_seconds: int = 900,
) -> int:
    normalized = _normalize_email(email)
    if not normalized:
        return 0
    db = get_db()
    now = _utc_now()
    window_seconds = 900
    window_cutoff = now - timedelta(seconds=window_seconds)
    default_expires = now + timedelta(seconds=window_seconds + 60)
    new_locked_until = now + timedelta(seconds=lockout_seconds)
    locked_expires = new_locked_until + timedelta(seconds=60)

    is_locked = {"$gt": [{"$ifNull": ["$locked_until", _UTC_EPOCH]}, now]}
    is_expired = {"$lte": [{"$ifNull": ["$window_start", _UTC_EPOCH]}, window_cutoff]}

    doc = None
    for _ in range(2):
        try:
            doc = db["login_attempts"].find_one_and_update(
                {"_id": normalized},
                [
                    {
                        "$set": {
                            "window_start": {
                                "$cond": [
                                    is_locked,
                                    "$window_start",
                                    {"$cond": [is_expired, now, "$window_start"]},
                                ]
                            },
                            "attempts": {
                                "$cond": [
                                    is_locked,
                                    {"$ifNull": ["$attempts", max_attempts]},
                                    {
                                        "$cond": [
                                            is_expired,
                                            1,
                                            {"$add": [{"$ifNull": ["$attempts", 0]}, 1]},
                                        ]
                                    },
                                ]
                            },
                            "locked_until": {
                                "$cond": [is_locked, "$locked_until", "$$REMOVE"]
                            },
                        }
                    },
                    {
                        "$set": {
                            "locked_until": {
                                "$cond": [
                                    is_locked,
                                    "$locked_until",
                                    {
                                        "$cond": [
                                            {"$gte": ["$attempts", max_attempts]},
                                            new_locked_until,
                                            "$$REMOVE",
                                        ]
                                    },
                                ]
                            },
                            "expires_at": {
                                "$cond": [
                                    is_locked,
                                    {"$ifNull": ["$expires_at", locked_expires]},
                                    {
                                        "$cond": [
                                            {"$gte": ["$attempts", max_attempts]},
                                            locked_expires,
                                            default_expires,
                                        ]
                                    },
                                ]
                            },
                            "updated_at": now,
                        }
                    },
                ],
                upsert=True,
                return_document=ReturnDocument.AFTER,
            )
            break
        except DuplicateKeyError:
            continue

    if not doc:
        return 0
    locked_until = _ensure_utc(doc.get("locked_until"))
    if locked_until is None:
        return 0
    remaining = (locked_until - now).total_seconds()
    return max(0, math.ceil(remaining)) if remaining > 0 else 0


def clear_login_attempts(email: str) -> None:
    normalized = _normalize_email(email)
    if not normalized:
        return
    db = get_db()
    db["login_attempts"].delete_one({"_id": normalized})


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


def rotate_session_refresh_token_atomic(
    session_id: str,
    old_refresh_token_hash: str,
    new_refresh_token_hash: str,
) -> str:
    db = get_db()
    now = _utc_now()
    result = db["sessions"].update_one(
        {
            "session_id": session_id,
            "refresh_token_hash": old_refresh_token_hash,
            "revoked": False,
            "expires_at": {"$gt": now},
        },
        {"$set": {"refresh_token_hash": new_refresh_token_hash, "last_used_at": now}},
    )
    if result.modified_count == 1:
        return "rotated"

    active_session = db["sessions"].find_one(
        {"session_id": session_id, "revoked": False, "expires_at": {"$gt": now}},
        {"_id": 1},
    )
    if active_session:
        db["sessions"].update_one(
            {"session_id": session_id},
            {"$set": {"revoked": True, "last_used_at": now}},
        )
        return "replay"

    return "invalid"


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

def check_and_record_otp_send(
    email: str,
    cooldown_seconds: int,
    max_per_hour: int,
) -> tuple[bool, int]:
    normalized = _normalize_email(email)
    if not normalized:
        return False, 60
    if max_per_hour <= 0:
        return False, 3600

    db = get_db()
    now = _utc_now()
    hour_seconds = 3600
    hour_cutoff = now - timedelta(seconds=hour_seconds)
    expires_at = now + timedelta(seconds=hour_seconds + 60)

    and_conditions: list[dict[str, Any]] = [
        {
            "$or": [
                {"window_start": {"$exists": False}},
                {"window_start": {"$lte": hour_cutoff}},
                {"hourly_count": {"$lt": max_per_hour}},
            ]
        }
    ]
    if cooldown_seconds > 0:
        cooldown_cutoff = now - timedelta(seconds=cooldown_seconds)
        and_conditions.append(
            {
                "$or": [
                    {"last_sent_at": {"$exists": False}},
                    {"last_sent_at": {"$lte": cooldown_cutoff}},
                ]
            }
        )

    is_window_expired = {"$lte": [{"$ifNull": ["$window_start", _UTC_EPOCH]}, hour_cutoff]}
    allowed_filter: dict[str, Any] = {"_id": normalized, "$and": and_conditions}

    for _ in range(2):
        try:
            db["otp_rate_limits"].find_one_and_update(
                allowed_filter,
                [
                    {
                        "$set": {
                            "window_start": {"$cond": [is_window_expired, now, "$window_start"]},
                            "hourly_count": {
                                "$cond": [
                                    is_window_expired,
                                    1,
                                    {"$add": [{"$ifNull": ["$hourly_count", 0]}, 1]},
                                ]
                            },
                            "last_sent_at": now,
                            "expires_at": expires_at,
                        }
                    }
                ],
                upsert=True,
                return_document=ReturnDocument.AFTER,
            )
            return True, 0
        except DuplicateKeyError:
            existing = db["otp_rate_limits"].find_one({"_id": normalized})
            if not existing:
                continue
            retry_after = 0
            last_sent_at = _ensure_utc(existing.get("last_sent_at"))
            if cooldown_seconds > 0 and last_sent_at is not None:
                cd_rem = cooldown_seconds - (now - last_sent_at).total_seconds()
                if cd_rem > 0:
                    retry_after = max(retry_after, math.ceil(cd_rem))
            window_start = _ensure_utc(existing.get("window_start"))
            hourly_count = int(existing.get("hourly_count", 0))
            if (
                window_start is not None
                and (now - window_start).total_seconds() < hour_seconds
                and hourly_count >= max_per_hour
            ):
                hr_rem = hour_seconds - (now - window_start).total_seconds()
                if hr_rem > 0:
                    retry_after = max(retry_after, math.ceil(hr_rem))
            if retry_after > 0:
                return False, retry_after

    return False, max(1, cooldown_seconds)


def count_recent_otps(email: str, since: datetime) -> int:
    db = get_db()
    return db["password_reset_otps"].count_documents(
        {"email": _normalize_email(email), "created_at": {"$gte": since}}
    )


def get_latest_otp(email: str) -> dict[str, Any] | None:
    db = get_db()
    return db["password_reset_otps"].find_one(
        {"email": _normalize_email(email)},
        {"_id": 0},
        sort=[("created_at", DESCENDING)],
    )


def get_active_password_reset_otp(email: str) -> dict[str, Any] | None:
    db = get_db()
    return db["password_reset_otps"].find_one(
        {"email": _normalize_email(email), "used": False},
        {"_id": 0},
        sort=[("created_at", DESCENDING)],
    )


def create_password_reset_otp(
    email: str,
    user_id: str,
    otp_hash: str,
    expires_at: datetime,
    ip_address: str = "",
    otp_id: str | None = None,
    invalidate_previous: bool = True,
) -> str:
    db = get_db()
    now = _utc_now()
    normalized_email = _normalize_email(email)
    resolved_otp_id = otp_id or str(uuid.uuid4())
    if invalidate_previous:
        db["password_reset_otps"].update_many(
            {"email": normalized_email, "used": False},
            {"$set": {"used": True, "invalidated_at": now}},
        )
    doc = {
        "otp_id": resolved_otp_id,
        "user_id": user_id,
        "email": normalized_email,
        "otp_hash": otp_hash,
        "attempts": 0,
        "used": False,
        "ip_address": (ip_address or "")[:64],
        "created_at": now,
        "expires_at": expires_at,
    }
    db["password_reset_otps"].insert_one(doc)
    return resolved_otp_id


def invalidate_other_password_reset_otps(email: str, keep_otp_id: str) -> None:
    db = get_db()
    now = _utc_now()
    db["password_reset_otps"].update_many(
        {
            "email": _normalize_email(email),
            "otp_id": {"$ne": keep_otp_id},
            "used": False,
        },
        {"$set": {"used": True, "invalidated_at": now}},
    )


def delete_password_reset_otp(otp_id: str) -> None:
    db = get_db()
    db["password_reset_otps"].delete_one({"otp_id": otp_id})


def increment_otp_attempts(otp_id: str, max_attempts: int) -> dict[str, Any] | None:
    db = get_db()
    now = _utc_now()
    return db["password_reset_otps"].find_one_and_update(
        {
            "otp_id": otp_id,
            "used": False,
            "expires_at": {"$gt": now},
            "attempts": {"$lt": max_attempts},
        },
        [
            {"$set": {"attempts": {"$add": [{"$ifNull": ["$attempts", 0]}, 1]}}},
            {
                "$set": {
                    "used": {"$gte": ["$attempts", max_attempts]},
                    "locked_at": {
                        "$cond": [{"$gte": ["$attempts", max_attempts]}, now, "$$REMOVE"]
                    },
                }
            },
        ],
        projection={"_id": 0},
        return_document=ReturnDocument.AFTER,
    )


def consume_password_reset_otp(otp_id: str, max_attempts: int | None = None) -> dict[str, Any] | None:
    db = get_db()
    now = _utc_now()
    query: dict[str, Any] = {
        "otp_id": otp_id,
        "used": False,
        "expires_at": {"$gt": now},
    }
    if max_attempts is not None:
        query["attempts"] = {"$lte": max_attempts}
    return db["password_reset_otps"].find_one_and_update(
        query,
        {"$set": {"used": True, "verified_at": now}},
        projection={"_id": 0},
        return_document=ReturnDocument.AFTER,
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


def find_document_by_hash(
    user_id: str,
    content_hash: str,
    chat_id: str | None = None,
) -> dict[str, Any] | None:
    """Finds an existing ready PDF uploaded by this user so we can reuse its embeddings without duplicating."""
    db = get_db()
    query: dict[str, Any] = {
        "user_id": user_id,
        "content_hash": content_hash,
        "status": "ready",
    }
    doc = db["documents"].find_one(query, {"_id": 0})
    return _serialize_document(doc) if doc else None


def store_pdf_file_gridfs(
    user_id: str,
    chat_id: str,
    pdf_id: str,
    filename: str,
    file_bytes: bytes,
):
    """Uploads raw PDF bytes into GridFS so it can run in parallel with embeddings."""
    db = get_db()
    fs = _get_gridfs(db)
    return fs.put(
        file_bytes,
        filename=filename,
        content_type="application/pdf",
        metadata={
            "user_id": user_id,
            "chat_id": chat_id,
            "chat_ids": [chat_id],
            "pdf_id": pdf_id,
            "filename": filename,
        },
    )


def delete_gridfs_by_id(gridfs_id: Any) -> None:
    if gridfs_id is None:
        return
    try:
        db = get_db()
        _get_gridfs(db).delete(gridfs_id)
    except Exception:
        pass


def store_document_and_chunks(
    user_id: str,
    pdf_id: str,
    filename: str,
    size_bytes: int,
    page_count: int,
    content_hash: str,
    chunk_records: list[dict[str, Any]],
    embeddings: list[list[float]],
    chat_id: str | None = None,
    file_bytes: bytes | None = None,
    gridfs_id: Any = None,
) -> dict[str, Any]:
    db = get_db()
    now = _utc_now()
    scoped_chat_id = (chat_id or pdf_id).strip()
    stored_gridfs_id = gridfs_id
    has_file = gridfs_id is not None

    document = {
        "user_id": user_id,
        "chat_id": scoped_chat_id,
        "chat_ids": [scoped_chat_id],
        "pdf_id": pdf_id,
        "filename": filename,
        "size_bytes": size_bytes,
        "page_count": page_count,
        "chunk_count": len(chunk_records),
        "content_hash": content_hash,
        "has_file": has_file,
        "status": "ready" if not file_bytes else "processing",
        "legacy_chat_migrated": True,
        "created_at": now,
        "updated_at": now,
    }
    db["documents"].insert_one(document)

    try:
        if file_bytes and stored_gridfs_id is None:
            stored_gridfs_id = store_pdf_file_gridfs(
                user_id, scoped_chat_id, pdf_id, filename, file_bytes
            )
            has_file = True
            document["has_file"] = True

        chunk_docs = [
            {
                "user_id": user_id,
                "chat_id": scoped_chat_id,
                "chat_ids": [scoped_chat_id],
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

        if document["status"] != "ready":
            db["documents"].update_one(
                {"pdf_id": pdf_id, "user_id": user_id},
                {"$set": {"status": "ready", "has_file": has_file, "updated_at": _utc_now()}},
            )
            document["status"] = "ready"
    except Exception:
        # Roll back partial document/chunks/GridFS file so no broken record remains
        if stored_gridfs_id is not None and gridfs_id is None:
            delete_gridfs_by_id(stored_gridfs_id)
        db["chunks"].delete_many({"pdf_id": pdf_id, "user_id": user_id})
        db["documents"].delete_one({"pdf_id": pdf_id, "user_id": user_id})
        raise

    return _serialize_document(document)


def get_pdf_file_grid_out(user_id: str, chat_id: str, pdf_id: str):
    """Returns a GridOut stream strictly owned by user_id and linked to chat_id."""
    db = get_db()
    doc = db["documents"].find_one(
        {
            "user_id": user_id,
            "pdf_id": pdf_id,
            "status": "ready",
            **_chat_membership_clause(chat_id),
        },
        {"_id": 0, "filename": 1, "has_file": 1},
    )
    if not doc:
        return None, None
    fs = _get_gridfs(db)
    grid_file = fs.find_one(
        {
            "metadata.user_id": user_id,
            "metadata.pdf_id": pdf_id,
            "$or": [
                {"metadata.chat_ids": chat_id},
                {"metadata.chat_id": chat_id},
            ],
        }
    )
    if grid_file is None:
        return None, doc.get("filename", "document.pdf")
    return grid_file, doc.get("filename", "document.pdf")


def _delete_gridfs_matching(db: Database, query: dict[str, Any]) -> None:
    fs = _get_gridfs(db)
    for grid_file in fs.find(query):
        fs.delete(grid_file._id)


def delete_pdf_file(user_id: str, chat_id: str, pdf_id: str) -> None:
    db = get_db()
    _delete_gridfs_matching(
        db,
        {
            "metadata.user_id": user_id,
            "metadata.pdf_id": pdf_id,
            "$or": [
                {"metadata.chat_ids": chat_id},
                {"metadata.chat_id": chat_id},
            ],
        },
    )


def delete_chat_pdf_files(user_id: str, chat_id: str) -> None:
    db = get_db()
    _delete_gridfs_matching(
        db,
        {
            "metadata.user_id": user_id,
            "$or": [
                {"metadata.chat_ids": chat_id},
                {"metadata.chat_id": chat_id},
            ],
        },
    )


def list_documents(
    user_id: str,
    limit: int = 50,
    search: str = "",
    chat_id: str = "",
) -> list[dict[str, Any]]:
    _ensure_legacy_chats_for_user(user_id)
    db = get_db()
    safe_limit = max(1, min(limit, 100))
    query: dict[str, Any] = {"user_id": user_id, "status": "ready"}
    if chat_id:
        query.update(_chat_membership_clause(chat_id))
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
        {"$set": {"filename": filename, "updated_at": _utc_now()}},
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
    _delete_gridfs_matching(
        db,
        {"metadata.user_id": user_id, "metadata.pdf_id": pdf_id},
    )
    db["chunks"].delete_many({"pdf_id": pdf_id, "user_id": user_id})
    db["messages"].delete_many({"pdf_id": pdf_id, "user_id": user_id, "chat_id": {"$exists": False}})
    db["chats"].update_many(
        {"user_id": user_id, "pdf_ids": pdf_id},
        {"$pull": {"pdf_ids": pdf_id}, "$set": {"updated_at": _utc_now()}},
    )
    result = db["documents"].delete_one({"pdf_id": pdf_id, "user_id": user_id})
    return result.deleted_count == 1


# ---------- Multi-PDF Chats ----------

def _serialize_chat(
    chat: dict[str, Any],
    docs_map: dict[str, dict[str, Any]] | None = None,
    stats: dict[str, Any] | None = None,
) -> dict[str, Any]:
    pdf_ids = list(chat.get("pdf_ids") or [])
    attached_docs: list[dict[str, Any]] = []
    if docs_map is not None:
        attached_docs = [docs_map[pid] for pid in pdf_ids if pid in docs_map]
    total_pages = sum(int(d.get("page_count", 0)) for d in attached_docs)
    total_size = sum(int(d.get("size_bytes", 0)) for d in attached_docs)

    last_message = ""
    if stats and stats.get("last_message"):
        compact = " ".join(str(stats["last_message"]).split())
        last_message = compact[:120] + ("…" if len(compact) > 120 else "")

    return {
        "chat_id": chat["chat_id"],
        "title": chat.get("title", "Untitled chat"),
        "pdf_ids": pdf_ids,
        "pdf_count": len(attached_docs) if docs_map is not None else len(pdf_ids),
        "pdf_names": [d.get("filename", "Untitled.pdf") for d in attached_docs],
        "page_count": total_pages,
        "size_bytes": total_size,
        "message_count": int(stats.get("message_count", 0)) if stats else 0,
        "last_message": last_message,
        "last_message_role": stats.get("last_message_role", "") if stats else "",
        "last_message_at": _serialize_datetime(stats.get("last_message_at")) if stats else None,
        "created_at": _serialize_datetime(chat.get("created_at")),
        "updated_at": _serialize_datetime(chat.get("updated_at")),
    }


def _ensure_legacy_chats_for_user(user_id: str) -> None:
    """Lazily promotes pre-existing single-PDF documents into `chats` once per user without resurrecting deleted chats."""
    with _legacy_migration_lock:
        if user_id in _legacy_migrated_users:
            return
    db = get_db()
    legacy_docs = list(
        db["documents"].find(
            {
                "user_id": user_id,
                "status": "ready",
                "legacy_chat_migrated": {"$ne": True},
            },
            {"_id": 0},
        )
    )
    for doc in legacy_docs:
        pdf_id = doc["pdf_id"]
        exists = db["chats"].find_one({"chat_id": pdf_id, "user_id": user_id}, {"_id": 1})
        if not exists:
            now = doc.get("created_at") or _utc_now()
            updated = doc.get("updated_at") or now
            db["chats"].insert_one(
                {
                    "chat_id": pdf_id,
                    "user_id": user_id,
                    "title": doc.get("filename", "Untitled.pdf"),
                    "pdf_ids": [pdf_id],
                    "created_at": now,
                    "updated_at": updated,
                }
            )
        # Backfill chat_id onto legacy documents, chunks, and messages so isolation is always strict
        db["chunks"].update_many(
            {"user_id": user_id, "pdf_id": pdf_id, "chat_id": {"$exists": False}},
            {"$set": {"chat_id": pdf_id}},
        )
        db["messages"].update_many(
            {"user_id": user_id, "pdf_id": pdf_id, "chat_id": {"$exists": False}},
            {"$set": {"chat_id": pdf_id}},
        )
        doc_update: dict[str, Any] = {"legacy_chat_migrated": True}
        if not doc.get("chat_id"):
            doc_update["chat_id"] = pdf_id
        db["documents"].update_one(
            {"pdf_id": pdf_id, "user_id": user_id},
            {"$set": doc_update},
        )
    with _legacy_migration_lock:
        if len(_legacy_migrated_users) >= _MAX_MIGRATED_CACHE_SIZE:
            _legacy_migrated_users.clear()
        _legacy_migrated_users.add(user_id)


def _get_documents_map(
    user_id: str,
    pdf_ids: list[str],
    chat_id: str | None = None,
) -> dict[str, dict[str, Any]]:
    if not pdf_ids:
        return {}
    db = get_db()
    query: dict[str, Any] = {
        "user_id": user_id,
        "pdf_id": {"$in": pdf_ids},
        "status": "ready",
    }
    if chat_id:
        query.update(_chat_membership_clause(chat_id))
    docs = db["documents"].find(query, {"_id": 0})
    return {doc["pdf_id"]: _serialize_document(doc) for doc in docs}


def list_available_pdfs_for_chat(
    user_id: str,
    chat_id: str,
    search: str = "",
    limit: int = 50,
) -> list[dict[str, Any]]:
    """Lists this user's PDFs from other chats (not yet added to `chat_id`) for zero-re-embed reuse."""
    _ensure_legacy_chats_for_user(user_id)
    db = get_db()
    safe_limit = max(1, min(limit, 100))
    query: dict[str, Any] = {
        "user_id": user_id,
        "status": "ready",
        "chat_ids": {"$ne": chat_id},
        "chat_id": {"$ne": chat_id},
    }
    clean_search = (search or "").strip()
    if clean_search:
        import re
        query["filename"] = {"$regex": re.escape(clean_search), "$options": "i"}

    cursor = db["documents"].find(query, {"_id": 0}).sort("updated_at", DESCENDING).limit(safe_limit)
    results = []
    for doc in cursor:
        if chat_id in _extract_chat_ids(doc):
            continue
        results.append(_serialize_document(doc))
    return results


def _link_pdf_to_chat_docs(db: Database, user_id: str, chat_id: str, pdf_id: str) -> None:
    """Adds `chat_id` into `chat_ids[]` on document, all its chunks, and GridFS metadata (no re-embedding)."""
    existing_doc = db["documents"].find_one(
        {"user_id": user_id, "pdf_id": pdf_id},
        {"_id": 0, "chat_id": 1, "chat_ids": 1},
    )
    if not existing_doc:
        return

    # Preserve legacy single chat_id inside chat_ids[] when upgrading in place
    seed_ids = _extract_chat_ids(existing_doc)
    merged_ids = list(dict.fromkeys([*seed_ids, chat_id]))

    db["documents"].update_one(
        {"user_id": user_id, "pdf_id": pdf_id},
        {
            "$addToSet": {"chat_ids": {"$each": merged_ids}},
            "$set": {"legacy_chat_migrated": True},
        },
    )
    db["chunks"].update_many(
        {"user_id": user_id, "pdf_id": pdf_id},
        {"$addToSet": {"chat_ids": {"$each": merged_ids}}},
    )
    db["pdf_files.files"].update_many(
        {"metadata.user_id": user_id, "metadata.pdf_id": pdf_id},
        {"$addToSet": {"metadata.chat_ids": {"$each": merged_ids}}},
    )


def _unlink_pdf_from_chat_docs(db: Database, user_id: str, chat_id: str, pdf_id: str) -> bool:
    """Atomically removes `chat_id` from a PDF's references. Deletes the PDF ONLY if `chat_ids` becomes empty."""
    # Seed chat_ids[] on legacy single-chat documents that haven't been upgraded yet
    db["documents"].update_one(
        {"user_id": user_id, "pdf_id": pdf_id, "chat_ids": {"$exists": False}},
        [
            {
                "$set": {
                    "chat_ids": {
                        "$cond": [{"$ifNull": ["$chat_id", False]}, ["$chat_id"], []]
                    }
                }
            }
        ],
    )

    updated_doc = db["documents"].find_one_and_update(
        {"user_id": user_id, "pdf_id": pdf_id},
        [
            {
                "$set": {
                    "chat_ids": {
                        "$filter": {
                            "input": {"$ifNull": ["$chat_ids", []]},
                            "as": "cid",
                            "cond": {"$ne": ["$$cid", chat_id]},
                        }
                    },
                    "legacy_chat_migrated": True,
                }
            },
            {"$set": {"chat_id": {"$arrayElemAt": ["$chat_ids", 0]}}},
        ],
        projection={"_id": 0, "chat_ids": 1},
        return_document=ReturnDocument.AFTER,
    )
    if not updated_doc:
        return False

    # Conditional atomic delete: succeeds ONLY if no concurrent attach added a chat_id in between
    deleted_doc = db["documents"].find_one_and_delete(
        {"user_id": user_id, "pdf_id": pdf_id, "chat_ids": {"$size": 0}},
        projection={"_id": 1},
    )
    if deleted_doc:
        _delete_gridfs_matching(
            db,
            {"metadata.user_id": user_id, "metadata.pdf_id": pdf_id},
        )
        db["chunks"].delete_many({"user_id": user_id, "pdf_id": pdf_id})
        return True

    remaining = updated_doc.get("chat_ids") or []
    if not remaining:
        current = db["documents"].find_one(
            {"user_id": user_id, "pdf_id": pdf_id},
            {"_id": 0, "chat_ids": 1},
        )
        remaining = (current or {}).get("chat_ids") or []
    new_primary = remaining[0] if remaining else None

    db["chunks"].update_many(
        {"user_id": user_id, "pdf_id": pdf_id},
        {"$pull": {"chat_ids": chat_id}},
    )
    db["pdf_files.files"].update_many(
        {"metadata.user_id": user_id, "metadata.pdf_id": pdf_id},
        {"$pull": {"metadata.chat_ids": chat_id}},
    )
    if new_primary:
        db["chunks"].update_many(
            {"user_id": user_id, "pdf_id": pdf_id, "chat_id": chat_id},
            {"$set": {"chat_id": new_primary}},
        )
        db["pdf_files.files"].update_many(
            {"metadata.user_id": user_id, "metadata.pdf_id": pdf_id, "metadata.chat_id": chat_id},
            {"$set": {"metadata.chat_id": new_primary}},
        )
    return False


def create_chat(
    chat_id: str,
    user_id: str,
    title: str,
    pdf_ids: list[str] | None = None,
) -> dict[str, Any]:
    db = get_db()
    now = _utc_now()
    unique_pdf_ids = list(dict.fromkeys([pid for pid in (pdf_ids or []) if pid]))
    chat_doc = {
        "chat_id": chat_id,
        "user_id": user_id,
        "title": title,
        "pdf_ids": unique_pdf_ids,
        "created_at": now,
        "updated_at": now,
    }
    db["chats"].insert_one(chat_doc)
    docs_map = _get_documents_map(user_id, unique_pdf_ids, chat_id=chat_id)
    return _serialize_chat(chat_doc, docs_map, {"message_count": 0})


def list_chats(user_id: str, limit: int = 50, search: str = "") -> list[dict[str, Any]]:
    _ensure_legacy_chats_for_user(user_id)
    db = get_db()
    safe_limit = max(1, min(limit, 100))
    query: dict[str, Any] = {"user_id": user_id}
    clean_search = (search or "").strip()
    if clean_search:
        import re
        query["title"] = {"$regex": re.escape(clean_search), "$options": "i"}

    chats = list(
        db["chats"]
        .find(query, {"_id": 0})
        .sort("updated_at", DESCENDING)
        .limit(safe_limit)
    )
    if not chats:
        return []

    all_pdf_ids = list({pid for c in chats for pid in (c.get("pdf_ids") or [])})
    docs_map = _get_documents_map(user_id, all_pdf_ids)
    docs_by_chat: dict[str, dict[str, dict[str, Any]]] = {}
    for c in chats:
        cid = c["chat_id"]
        chat_docs: dict[str, dict[str, Any]] = {}
        for pid in c.get("pdf_ids") or []:
            doc = docs_map.get(pid)
            if doc and cid in doc.get("chat_ids", []):
                chat_docs[pid] = doc
        docs_by_chat[cid] = chat_docs

    message_stats: dict[str, dict[str, Any]] = {}
    pipeline = [
        {"$match": {"user_id": user_id, "chat_id": {"$in": [c["chat_id"] for c in chats]}}},
        {"$sort": {"created_at": DESCENDING}},
        {
            "$group": {
                "_id": "$chat_id",
                "message_count": {"$sum": 1},
                "last_message": {"$first": "$content"},
                "last_message_role": {"$first": "$role"},
                "last_message_at": {"$first": "$created_at"},
            }
        },
    ]
    for row in db["messages"].aggregate(pipeline):
        message_stats[row["_id"]] = row

    return [
        _serialize_chat(c, docs_by_chat.get(c["chat_id"], {}), message_stats.get(c["chat_id"]))
        for c in chats
    ]


def get_chat(chat_id: str, user_id: str) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
    _ensure_legacy_chats_for_user(user_id)
    db = get_db()
    chat = db["chats"].find_one({"chat_id": chat_id, "user_id": user_id}, {"_id": 0})
    if not chat:
        return None, []
    pdf_ids = list(chat.get("pdf_ids") or [])
    docs_map = _get_documents_map(user_id, pdf_ids, chat_id=chat_id)
    attached_docs = [docs_map[pid] for pid in pdf_ids if pid in docs_map]
    message_count = db["messages"].count_documents({"chat_id": chat_id, "user_id": user_id})
    return _serialize_chat(chat, docs_map, {"message_count": message_count}), attached_docs


def rename_chat(chat_id: str, user_id: str, title: str) -> dict[str, Any] | None:
    _ensure_legacy_chats_for_user(user_id)
    db = get_db()
    chat = db["chats"].find_one_and_update(
        {"chat_id": chat_id, "user_id": user_id},
        {"$set": {"title": title, "updated_at": _utc_now()}},
        projection={"_id": 0},
        return_document=True,
    )
    if not chat:
        return None
    docs_map = _get_documents_map(user_id, list(chat.get("pdf_ids") or []), chat_id=chat_id)
    message_count = db["messages"].count_documents({"chat_id": chat_id, "user_id": user_id})
    return _serialize_chat(chat, docs_map, {"message_count": message_count})


def delete_chat(chat_id: str, user_id: str) -> bool:
    _ensure_legacy_chats_for_user(user_id)
    db = get_db()
    existing = db["chats"].find_one({"chat_id": chat_id, "user_id": user_id}, {"_id": 0, "pdf_ids": 1})
    if not existing:
        return False

    # Reference-counted cleanup: only delete PDFs/chunks/GridFS if no other chat uses them
    related_ids = set(existing.get("pdf_ids") or [])
    for doc in db["documents"].find(
        {"user_id": user_id, **_chat_membership_clause(chat_id)},
        {"_id": 0, "pdf_id": 1},
    ):
        related_ids.add(doc["pdf_id"])

    for pid in related_ids:
        _unlink_pdf_from_chat_docs(db, user_id, chat_id, pid)

    db["messages"].delete_many({"user_id": user_id, "chat_id": chat_id})
    result = db["chats"].delete_one({"chat_id": chat_id, "user_id": user_id})
    return result.deleted_count == 1


def add_pdf_ids_to_chat(
    chat_id: str,
    user_id: str,
    pdf_ids: list[str],
) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
    """Attaches existing PDFs owned by `user_id` into `chat_id` by adding `chat_id` to `chat_ids[]` (no re-embedding)."""
    _ensure_legacy_chats_for_user(user_id)
    db = get_db()
    chat_exists = db["chats"].find_one({"chat_id": chat_id, "user_id": user_id}, {"_id": 1})
    if not chat_exists:
        return None, []

    valid_map = _get_documents_map(user_id, pdf_ids)
    valid_ids = [pid for pid in dict.fromkeys(pdf_ids) if pid in valid_map]
    if not valid_ids:
        return get_chat(chat_id, user_id)

    for pid in valid_ids:
        _link_pdf_to_chat_docs(db, user_id, chat_id, pid)

    updated = db["chats"].find_one_and_update(
        {"chat_id": chat_id, "user_id": user_id},
        {
            "$addToSet": {"pdf_ids": {"$each": valid_ids}},
            "$set": {"updated_at": _utc_now()},
        },
        projection={"_id": 0},
        return_document=True,
    )
    if not updated:
        return None, []
    all_ids = list(updated.get("pdf_ids") or [])
    docs_map = _get_documents_map(user_id, all_ids, chat_id=chat_id)
    attached = [docs_map[pid] for pid in all_ids if pid in docs_map]
    message_count = db["messages"].count_documents({"chat_id": chat_id, "user_id": user_id})
    return _serialize_chat(updated, docs_map, {"message_count": message_count}), attached


def delete_pdf_from_chat(
    chat_id: str,
    user_id: str,
    pdf_id: str,
) -> tuple[dict[str, Any] | None, list[dict[str, Any]], bool, bool]:
    """Removes `chat_id` from a PDF. Deletes embeddings & GridFS file ONLY if no other chat uses it."""
    _ensure_legacy_chats_for_user(user_id)
    db = get_db()
    chat_exists = db["chats"].find_one({"chat_id": chat_id, "user_id": user_id}, {"_id": 1})
    if not chat_exists:
        return None, [], False, False

    doc_exists = db["documents"].find_one(
        {"user_id": user_id, "pdf_id": pdf_id, **_chat_membership_clause(chat_id)},
        {"_id": 1},
    )
    if not doc_exists:
        chat, attached = get_chat(chat_id, user_id)
        return chat, attached, False, False

    deleted_permanently = _unlink_pdf_from_chat_docs(db, user_id, chat_id, pdf_id)
    updated = db["chats"].find_one_and_update(
        {"chat_id": chat_id, "user_id": user_id},
        {
            "$pull": {"pdf_ids": pdf_id},
            "$set": {"updated_at": _utc_now()},
        },
        projection={"_id": 0},
        return_document=True,
    )
    if not updated:
        return None, [], True, deleted_permanently
    all_ids = list(updated.get("pdf_ids") or [])
    docs_map = _get_documents_map(user_id, all_ids, chat_id=chat_id)
    attached = [docs_map[pid] for pid in all_ids if pid in docs_map]
    message_count = db["messages"].count_documents({"chat_id": chat_id, "user_id": user_id})
    return _serialize_chat(updated, docs_map, {"message_count": message_count}), attached, True, deleted_permanently


def save_chat_message_pair(
    user_id: str,
    chat_id: str,
    user_content: str,
    assistant_content: str,
    sources: list[dict[str, Any]] | None = None,
) -> None:
    db = get_db()
    now = _utc_now()
    docs = [
        {
            "user_id": user_id,
            "chat_id": chat_id,
            "role": "user",
            "content": user_content,
            "sources": [],
            "created_at": now,
        },
        {
            "user_id": user_id,
            "chat_id": chat_id,
            "role": "assistant",
            "content": assistant_content,
            "sources": sources or [],
            "created_at": datetime.fromtimestamp(now.timestamp() + 0.001, tz=timezone.utc),
        },
    ]
    db["messages"].insert_many(docs)
    db["chats"].update_one(
        {"chat_id": chat_id, "user_id": user_id},
        {"$set": {"updated_at": now}},
    )


def get_chat_messages(chat_id: str, user_id: str, limit: int | None = None) -> list[dict[str, Any]]:
    db = get_db()
    effective_limit = (
        _DEFAULT_MESSAGES_LIMIT
        if limit is None or limit <= 0
        else min(limit, _MAX_MESSAGES_LIMIT)
    )
    docs = list(
        db["messages"]
        .find({"chat_id": chat_id, "user_id": user_id}, {"_id": 0})
        .sort("created_at", DESCENDING)
        .limit(effective_limit)
    )
    docs.reverse()
    return [_serialize_message(doc) for doc in docs]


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
    effective_limit = (
        _DEFAULT_MESSAGES_LIMIT
        if limit is None or limit <= 0
        else min(limit, _MAX_MESSAGES_LIMIT)
    )
    docs = list(
        db["messages"]
        .find({"pdf_id": pdf_id, "user_id": user_id}, {"_id": 0})
        .sort("created_at", DESCENDING)
        .limit(effective_limit)
    )
    docs.reverse()
    return [_serialize_message(doc) for doc in docs]

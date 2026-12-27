from datetime import datetime, timezone
from typing import Any

import certifi
from pymongo import ASCENDING, DESCENDING, MongoClient
from pymongo.database import Database

from src.config import MONGODB_DB_NAME, MONGODB_URI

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
    db["documents"].create_index([("pdf_id", ASCENDING)], unique=True)
    db["documents"].create_index([("updated_at", DESCENDING)])
    db["chunks"].create_index([("pdf_id", ASCENDING), ("chunk_index", ASCENDING)])
    db["messages"].create_index([("pdf_id", ASCENDING), ("created_at", ASCENDING)])


def ping_db() -> bool:
    get_client().admin.command("ping")
    return True


def _serialize_datetime(value: Any) -> str | None:
    if isinstance(value, datetime):
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.isoformat()
    return None


def _serialize_document(doc: dict[str, Any]) -> dict[str, Any]:
    return {
        "pdf_id": doc["pdf_id"],
        "filename": doc.get("filename", "Untitled.pdf"),
        "size_bytes": doc.get("size_bytes", 0),
        "page_count": doc.get("page_count", 0),
        "chunk_count": doc.get("chunk_count", 0),
        "created_at": _serialize_datetime(doc.get("created_at")),
        "updated_at": _serialize_datetime(doc.get("updated_at")),
    }


def _serialize_message(msg: dict[str, Any]) -> dict[str, Any]:
    return {
        "role": msg["role"],
        "content": msg["content"],
        "created_at": _serialize_datetime(msg.get("created_at")),
    }


def store_document_and_chunks(
    pdf_id: str,
    filename: str,
    size_bytes: int,
    page_count: int,
    chunks: list[str],
    embeddings: list[list[float]],
) -> dict[str, Any]:
    db = get_db()
    now = _utc_now()

    document = {
        "pdf_id": pdf_id,
        "filename": filename,
        "size_bytes": size_bytes,
        "page_count": page_count,
        "chunk_count": len(chunks),
        "created_at": now,
        "updated_at": now,
    }
    db["documents"].insert_one(document)

    chunk_docs = [
        {
            "pdf_id": pdf_id,
            "chunk_index": index,
            "text": chunk,
            "embedding": embedding,
        }
        for index, (chunk, embedding) in enumerate(zip(chunks, embeddings))
    ]
    if chunk_docs:
        db["chunks"].insert_many(chunk_docs)

    return _serialize_document(document)


def list_documents() -> list[dict[str, Any]]:
    db = get_db()
    cursor = db["documents"].find({}, {"_id": 0}).sort("updated_at", DESCENDING)
    return [_serialize_document(doc) for doc in cursor]


def get_document(pdf_id: str) -> dict[str, Any] | None:
    db = get_db()
    doc = db["documents"].find_one({"pdf_id": pdf_id}, {"_id": 0})
    return _serialize_document(doc) if doc else None


def delete_document(pdf_id: str) -> bool:
    db = get_db()
    result = db["documents"].delete_one({"pdf_id": pdf_id})
    if result.deleted_count == 0:
        return False
    db["chunks"].delete_many({"pdf_id": pdf_id})
    db["messages"].delete_many({"pdf_id": pdf_id})
    return True


def save_message(pdf_id: str, role: str, content: str) -> dict[str, Any]:
    db = get_db()
    now = _utc_now()
    message_doc = {
        "pdf_id": pdf_id,
        "role": role,
        "content": content,
        "created_at": now,
    }
    db["messages"].insert_one(message_doc)
    db["documents"].update_one({"pdf_id": pdf_id}, {"$set": {"updated_at": now}})
    return _serialize_message(message_doc)


def get_messages(pdf_id: str, limit: int | None = None) -> list[dict[str, Any]]:
    db = get_db()
    query = db["messages"].find({"pdf_id": pdf_id}, {"_id": 0})
    if limit is not None and limit > 0:
        docs = list(query.sort("created_at", DESCENDING).limit(limit))
        docs.reverse()
    else:
        docs = list(query.sort("created_at", ASCENDING))
    return [_serialize_message(doc) for doc in docs]

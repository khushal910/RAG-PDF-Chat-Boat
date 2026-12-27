import hashlib
import logging
import re
import uuid
from pathlib import Path

from fastapi import HTTPException, UploadFile, status
from pymongo.errors import PyMongoError

from src.config import MAX_PDFS_PER_USER, MAX_UPLOAD_SIZE_MB, MAX_USER_STORAGE_MB
from src.utils.embedding import EmbeddingServiceError, create_embeddings
from src.utils.mongo_db import (
    create_chat,
    find_document_by_hash,
    get_chat,
    get_user_storage_usage,
    store_document_and_chunks,
)
from src.utils.pdf_reader import extract_pages_from_pdf, is_valid_pdf_header
from src.utils.text_chunker import chunk_pages

logger = logging.getLogger(__name__)
_READ_CHUNK_BYTES = 1024 * 1024  # 1 MiB
_FILENAME_CLEAN_RE = re.compile(r"[\x00-\x1f\x7f<>:\"/\\|?*]+")


def _sanitize_filename(raw_name: str | None) -> str:
    base = Path(raw_name or "document.pdf").name
    cleaned = _FILENAME_CLEAN_RE.sub("_", base).strip(" ._")
    if not cleaned:
        cleaned = "document.pdf"
    if not cleaned.lower().endswith(".pdf"):
        cleaned = f"{cleaned}.pdf"
    return cleaned[:200]


def _read_upload_streaming(file: UploadFile, max_bytes: int) -> bytes:
    """Reads an UploadFile in bounded chunks so oversized uploads fail fast without OOM."""
    chunks: list[bytes] = []
    total = 0

    while True:
        chunk = file.file.read(_READ_CHUNK_BYTES)
        if not chunk:
            break
        if total == 0 and not is_valid_pdf_header(chunk[:5]):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Only valid PDF files are supported.",
            )
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail=f"PDF exceeds the {MAX_UPLOAD_SIZE_MB} MB upload limit.",
            )
        chunks.append(chunk)

    if total == 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The uploaded file is empty.",
        )

    return b"".join(chunks)


def process_single_pdf_upload(file: UploadFile, user_id: str) -> dict:
    """Validates, deduplicates, parses, embeds, and stores a single PDF for a user."""
    max_bytes = MAX_UPLOAD_SIZE_MB * 1024 * 1024
    file_bytes = _read_upload_streaming(file, max_bytes)
    content_hash = hashlib.sha256(file_bytes).hexdigest()

    # Check deduplication before quotas or embedding API calls
    try:
        existing_doc = find_document_by_hash(user_id, content_hash)
        if existing_doc:
            return {
                "message": "This PDF is already uploaded in your library.",
                "pdf_id": existing_doc["pdf_id"],
                "document": existing_doc,
                "deduplicated": True,
            }

        doc_count, total_bytes = get_user_storage_usage(user_id)
        if doc_count >= MAX_PDFS_PER_USER:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"You have reached the maximum of {MAX_PDFS_PER_USER} PDFs. Delete an old PDF to upload a new one.",
            )
        if total_bytes + len(file_bytes) > MAX_USER_STORAGE_MB * 1024 * 1024:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Storage quota ({MAX_USER_STORAGE_MB} MB) exceeded. Delete unused PDFs first.",
            )
    except HTTPException:
        raise
    except PyMongoError as exc:
        logger.error("Upload pre-check DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable. Please try again.",
        ) from exc

    try:
        pages, page_count = extract_pages_from_pdf(file_bytes)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    if not pages:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No selectable text found in this PDF. Scanned image-only PDFs are not supported yet.",
        )

    try:
        chunk_records = chunk_pages(pages)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    if not chunk_records:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Could not extract text chunks from this PDF.",
        )

    try:
        embeddings = create_embeddings([record["text"] for record in chunk_records])
    except RuntimeError as exc:
        logger.error("Embedding config error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="AI embedding service is misconfigured.",
        ) from exc
    except EmbeddingServiceError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail=exc.detail,
        ) from exc
    except Exception as exc:
        logger.error("Embedding generation error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Failed to process document embeddings. Please try again.",
        ) from exc

    pdf_id = str(uuid.uuid4())
    safe_filename = _sanitize_filename(file.filename)

    try:
        document = store_document_and_chunks(
            user_id=user_id,
            pdf_id=pdf_id,
            filename=safe_filename,
            size_bytes=len(file_bytes),
            page_count=page_count,
            content_hash=content_hash,
            chunk_records=chunk_records,
            embeddings=embeddings,
        )
    except PyMongoError as exc:
        logger.error("Upload DB store error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database error while saving PDF. Please try again.",
        ) from exc

    return {
        "message": "PDF processed and stored successfully.",
        "pdf_id": pdf_id,
        "document": document,
        "deduplicated": False,
    }


def upload_pdf_controller(file: UploadFile, current_user: dict) -> dict:
    user_id = current_user["user_id"]
    result = process_single_pdf_upload(file, user_id)
    pdf_id = result["pdf_id"]
    document = result["document"]

    # Ensure a matching single-PDF chat exists (chat_id = pdf_id for backwards compatibility)
    try:
        existing_chat, _ = get_chat(pdf_id, user_id)
        if not existing_chat:
            existing_chat = create_chat(
                chat_id=pdf_id,
                user_id=user_id,
                title=document.get("filename", "Untitled.pdf"),
                pdf_ids=[pdf_id],
            )
    except PyMongoError as exc:
        logger.error("Chat creation after upload DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="PDF saved, but could not initialize chat.",
        ) from exc

    return {
        **result,
        "chat_id": existing_chat["chat_id"],
        "chat": existing_chat,
    }

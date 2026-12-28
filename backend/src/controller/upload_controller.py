import hashlib
import logging
import re
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from fastapi import HTTPException, UploadFile, status
from pymongo.errors import PyMongoError

from src.config import MAX_PDFS_PER_USER, MAX_UPLOAD_SIZE_MB, MAX_USER_STORAGE_MB
from src.utils.embedding import EmbeddingServiceError, create_embeddings
from src.utils.mongo_db import (
    add_pdf_ids_to_chat,
    create_chat,
    delete_chat,
    delete_gridfs_by_id,
    find_document_by_hash,
    get_user_storage_usage,
    rename_chat,
    store_document_and_chunks,
    store_pdf_file_gridfs,
)
from src.utils.pdf_reader import extract_pages_from_pdf, is_valid_pdf_header
from src.utils.text_chunker import chunk_pages

logger = logging.getLogger(__name__)
_READ_CHUNK_BYTES = 1024 * 1024  # 1 MiB
_FILENAME_CLEAN_RE = re.compile(r"[\x00-\x1f\x7f<>:\"/\\|?*]+")
_LOG_CTRL_RE = re.compile(r"[\x00-\x1f\x7f]+")
_BLOCKED_MIME_TYPES = {
    "image/svg+xml",
    "text/html",
    "application/xhtml+xml",
    "application/javascript",
    "text/javascript",
    "text/xml",
    "application/xml",
}


def _log_safe(value: str | None) -> str:
    return _LOG_CTRL_RE.sub(" ", str(value or ""))[:200]


def _sanitize_filename(raw_name: str | None) -> str:
    base = Path(raw_name or "document.pdf").name
    cleaned = _FILENAME_CLEAN_RE.sub("_", base).strip(" ._")
    if not cleaned:
        cleaned = "document.pdf"
    if not cleaned.lower().endswith(".pdf"):
        cleaned = f"{cleaned}.pdf"
    return cleaned[:200]


def _validate_upload_metadata(file: UploadFile) -> None:
    content_type = (file.content_type or "").split(";", 1)[0].strip().lower()
    if content_type in _BLOCKED_MIME_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only valid PDF files are supported.",
        )
    if file.filename:
        suffix = Path(file.filename).suffix.lower()
        if suffix and suffix != ".pdf":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Only .pdf files are supported.",
            )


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


def process_single_pdf_upload(file: UploadFile, user_id: str, chat_id: str) -> dict:
    """Validates, deduplicates within this chat only, parses, embeds, and stores a single PDF."""
    _validate_upload_metadata(file)
    max_bytes = MAX_UPLOAD_SIZE_MB * 1024 * 1024
    file_bytes = _read_upload_streaming(file, max_bytes)
    file_size = len(file_bytes)
    content_hash = hashlib.sha256(file_bytes).hexdigest()

    # Check deduplication across this user's PDFs so existing embeddings are reused (no re-embedding!)
    try:
        existing_doc = find_document_by_hash(user_id, content_hash)
        if existing_doc:
            del file_bytes
            # Link this chat_id into the existing PDF's chat_ids[]
            add_pdf_ids_to_chat(chat_id, user_id, [existing_doc["pdf_id"]])
            return {
                "message": "Reused existing PDF embeddings in this chat.",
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
        if total_bytes + file_size > MAX_USER_STORAGE_MB * 1024 * 1024:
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

    pdf_id = str(uuid.uuid4())
    safe_filename = _sanitize_filename(file.filename)
    gridfs_id = None

    # Upload raw PDF to GridFS and generate Gemini embeddings IN PARALLEL to hide GridFS latency
    try:
        with ThreadPoolExecutor(max_workers=2) as executor:
            gridfs_future = executor.submit(
                store_pdf_file_gridfs, user_id, chat_id, pdf_id, safe_filename, file_bytes
            )
            embed_future = executor.submit(
                create_embeddings, [record["text"] for record in chunk_records]
            )
            try:
                embeddings = embed_future.result()
            except Exception:
                try:
                    delete_gridfs_by_id(gridfs_future.result())
                except Exception:
                    pass
                raise
            gridfs_id = gridfs_future.result()
        # Raw PDF bytes are persisted in GridFS; drop reference early to lower peak RAM usage
        del file_bytes
    except RuntimeError as exc:
        logger.error("Embedding config error (%s): %s", _log_safe(safe_filename), exc)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="AI embedding service is misconfigured.",
        ) from exc
    except EmbeddingServiceError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail=exc.detail,
        ) from exc
    except PyMongoError as exc:
        logger.error("GridFS upload error (%s): %s", _log_safe(safe_filename), exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database error while saving PDF file. Please try again.",
        ) from exc
    except Exception as exc:
        logger.error("Embedding generation error (%s): %s", _log_safe(safe_filename), exc)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Failed to process document embeddings. Please try again.",
        ) from exc

    try:
        document = store_document_and_chunks(
            user_id=user_id,
            pdf_id=pdf_id,
            filename=safe_filename,
            size_bytes=file_size,
            page_count=page_count,
            content_hash=content_hash,
            chunk_records=chunk_records,
            embeddings=embeddings,
            chat_id=chat_id,
            gridfs_id=gridfs_id,
        )
    except PyMongoError as exc:
        delete_gridfs_by_id(gridfs_id)
        logger.error("Upload DB store error (%s): %s", _log_safe(safe_filename), exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database error while saving PDF. Please try again.",
        ) from exc
    except Exception as exc:
        delete_gridfs_by_id(gridfs_id)
        logger.error("Upload store error (%s): %s", _log_safe(safe_filename), exc)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to save PDF. Please try again.",
        ) from exc

    return {
        "message": "PDF processed and stored successfully.",
        "pdf_id": pdf_id,
        "document": document,
        "deduplicated": False,
    }


def upload_pdf_controller(file: UploadFile, current_user: dict) -> dict:
    user_id = current_user["user_id"]
    new_chat_id = str(uuid.uuid4())

    # Create the chat record BEFORE processing so deduplicated uploads can link chat_ids[] cleanly
    try:
        create_chat(
            chat_id=new_chat_id,
            user_id=user_id,
            title="New PDF Chat",
            pdf_ids=[],
        )
    except PyMongoError as exc:
        logger.error("Chat initialization before upload DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Could not initialize chat. Please try again.",
        ) from exc

    try:
        result = process_single_pdf_upload(file, user_id, chat_id=new_chat_id)
    except Exception:
        try:
            delete_chat(new_chat_id, user_id)
        except Exception as cleanup_exc:
            logger.warning("Rollback delete_chat failed for %s: %s", new_chat_id, cleanup_exc)
        raise

    pdf_id = result["pdf_id"]
    document = result["document"]

    try:
        updated_chat, _ = add_pdf_ids_to_chat(new_chat_id, user_id, [pdf_id])
        renamed = rename_chat(new_chat_id, user_id, document.get("filename", "Untitled.pdf"))
        new_chat = renamed or updated_chat
    except PyMongoError as exc:
        logger.error("Chat finalization after upload DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="PDF saved, but could not finalize chat.",
        ) from exc

    if not new_chat:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="PDF saved, but could not load chat.",
        )

    return {
        **result,
        "chat_id": new_chat["chat_id"],
        "chat": new_chat,
    }

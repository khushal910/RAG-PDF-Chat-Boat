import logging
import re
import uuid

from fastapi import HTTPException, UploadFile, status
from pymongo.errors import PyMongoError

from src.config import MAX_PDFS_PER_CHAT
from src.controller.upload_controller import process_single_pdf_upload
from src.utils.mongo_db import (
    attach_pdfs_to_chat,
    create_chat,
    delete_chat,
    detach_pdf_from_chat,
    get_chat,
    get_chat_messages,
    list_chats,
    rename_chat,
)

logger = logging.getLogger(__name__)


def _sanitize_title(raw_title: str) -> str:
    cleaned = re.sub(r"[\x00-\x1f\x7f]+", " ", (raw_title or "").strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if not cleaned:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Chat title cannot be empty.",
        )
    return cleaned[:160]


def list_chats_controller(current_user: dict, limit: int = 50, search: str = "") -> dict:
    try:
        chats = list_chats(current_user["user_id"], limit=limit, search=search)
    except PyMongoError as exc:
        logger.error("List chats DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable.",
        ) from exc

    return {"chats": chats}


def create_chat_controller(
    current_user: dict,
    title: str = "",
    pdf_ids: list[str] | None = None,
) -> dict:
    user_id = current_user["user_id"]
    unique_ids = list(dict.fromkeys([pid.strip() for pid in (pdf_ids or []) if pid.strip()]))
    if len(unique_ids) > MAX_PDFS_PER_CHAT:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"A chat can attach at most {MAX_PDFS_PER_CHAT} PDFs.",
        )

    clean_title = _sanitize_title(title) if (title or "").strip() else "New PDF Chat"
    chat_id = str(uuid.uuid4())

    try:
        chat = create_chat(chat_id=chat_id, user_id=user_id, title=clean_title, pdf_ids=unique_ids)
        chat, attached_docs = get_chat(chat["chat_id"], user_id)
    except PyMongoError as exc:
        logger.error("Create chat DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable.",
        ) from exc

    return {"chat": chat, "documents": attached_docs, "messages": []}


def get_chat_detail_controller(chat_id: str, current_user: dict) -> dict:
    user_id = current_user["user_id"]
    try:
        chat, attached_docs = get_chat(chat_id, user_id)
        if not chat:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Chat not found.")
        messages = get_chat_messages(chat_id, user_id)
    except HTTPException:
        raise
    except PyMongoError as exc:
        logger.error("Get chat detail DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable.",
        ) from exc

    return {
        "chat": chat,
        "documents": attached_docs,
        "messages": messages,
    }


def rename_chat_controller(chat_id: str, title: str, current_user: dict) -> dict:
    clean_title = _sanitize_title(title)
    try:
        updated = rename_chat(chat_id, current_user["user_id"], clean_title)
    except PyMongoError as exc:
        logger.error("Rename chat DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable.",
        ) from exc

    if not updated:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Chat not found.")

    return {"chat": updated}


def delete_chat_controller(chat_id: str, current_user: dict) -> dict:
    try:
        deleted = delete_chat(chat_id, current_user["user_id"])
    except PyMongoError as exc:
        logger.error("Delete chat DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable.",
        ) from exc

    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Chat not found.")

    return {"message": "Chat deleted successfully. Your PDFs remain in your library.", "chat_id": chat_id}


def upload_pdfs_to_chat_controller(
    chat_id: str,
    files: list[UploadFile],
    current_user: dict,
) -> dict:
    user_id = current_user["user_id"]
    if not files:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please select at least one PDF file.",
        )

    try:
        chat, current_docs = get_chat(chat_id, user_id)
    except PyMongoError as exc:
        logger.error("Multi-upload chat lookup DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable.",
        ) from exc

    if not chat:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Chat not found.")

    existing_ids = set(chat.get("pdf_ids") or [])
    remaining_slots = max(0, MAX_PDFS_PER_CHAT - len(existing_ids))
    if remaining_slots == 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"This chat already has the maximum of {MAX_PDFS_PER_CHAT} PDFs.",
        )

    results: list[dict] = []
    to_attach: list[str] = []

    # Process files sequentially to stay well inside Render's 512 MB RAM cap
    for upload in files:
        filename = upload.filename or "document.pdf"
        if len(existing_ids | set(to_attach)) >= MAX_PDFS_PER_CHAT:
            results.append(
                {
                    "filename": filename,
                    "status": "error",
                    "error": f"Chat limit reached ({MAX_PDFS_PER_CHAT} PDFs max).",
                }
            )
            continue

        try:
            outcome = process_single_pdf_upload(upload, user_id)
            pid = outcome["pdf_id"]
            if pid not in existing_ids and pid not in to_attach:
                to_attach.append(pid)
            results.append(
                {
                    "filename": outcome["document"].get("filename", filename),
                    "pdf_id": pid,
                    "status": "attached" if outcome["deduplicated"] else "uploaded",
                    "deduplicated": outcome["deduplicated"],
                }
            )
        except HTTPException as exc:
            results.append(
                {
                    "filename": filename,
                    "status": "error",
                    "error": str(exc.detail),
                }
            )
        except Exception as exc:
            logger.error("Unexpected error uploading %s: %s", filename, exc)
            results.append(
                {
                    "filename": filename,
                    "status": "error",
                    "error": "Could not process this PDF.",
                }
            )

    if to_attach:
        chat, current_docs = attach_pdfs_to_chat(chat_id, user_id, to_attach)

    # Return 400 only if every single file failed
    any_success = any(item["status"] in {"uploaded", "attached"} for item in results)
    if not any_success and results:
        first_error = results[0].get("error") or "No PDFs could be uploaded."
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=first_error)

    return {
        "chat": chat,
        "documents": current_docs,
        "results": results,
    }


def upload_multiple_pdfs_new_chat_controller(
    files: list[UploadFile],
    current_user: dict,
    title: str = "",
) -> dict:
    """Creates a new chat from 1 or more uploaded PDFs in one request."""
    user_id = current_user["user_id"]
    if not files:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please select at least one PDF file.",
        )

    if len(files) > MAX_PDFS_PER_CHAT:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"You can upload at most {MAX_PDFS_PER_CHAT} PDFs into a single chat.",
        )

    uploaded_docs: list[dict] = []
    results: list[dict] = []

    for upload in files:
        filename = upload.filename or "document.pdf"
        try:
            outcome = process_single_pdf_upload(upload, user_id)
            doc = outcome["document"]
            if all(d["pdf_id"] != doc["pdf_id"] for d in uploaded_docs):
                uploaded_docs.append(doc)
            results.append(
                {
                    "filename": doc.get("filename", filename),
                    "pdf_id": doc["pdf_id"],
                    "status": "attached" if outcome["deduplicated"] else "uploaded",
                    "deduplicated": outcome["deduplicated"],
                }
            )
        except HTTPException as exc:
            results.append({"filename": filename, "status": "error", "error": str(exc.detail)})
        except Exception as exc:
            logger.error("Unexpected error uploading %s: %s", filename, exc)
            results.append({"filename": filename, "status": "error", "error": "Could not process this PDF."})

    if not uploaded_docs:
        first_error = results[0].get("error") if results else "No PDFs could be uploaded."
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=first_error)

    clean_title = (title or "").strip()
    if not clean_title:
        if len(uploaded_docs) == 1:
            clean_title = uploaded_docs[0].get("filename", "Untitled.pdf")
        else:
            clean_title = f"{uploaded_docs[0].get('filename', 'PDF')} + {len(uploaded_docs) - 1} more"

    chat_id = uploaded_docs[0]["pdf_id"] if len(uploaded_docs) == 1 else str(uuid.uuid4())
    try:
        # If single deduplicated PDF already has a legacy chat, reuse it so history stays intact
        if len(uploaded_docs) == 1:
            existing_chat, existing_docs = get_chat(chat_id, user_id)
            if existing_chat:
                return {
                    "chat_id": existing_chat["chat_id"],
                    "chat": existing_chat,
                    "documents": existing_docs,
                    "results": results,
                }

        chat = create_chat(
            chat_id=chat_id,
            user_id=user_id,
            title=clean_title[:160],
            pdf_ids=[d["pdf_id"] for d in uploaded_docs],
        )
        chat, attached_docs = get_chat(chat["chat_id"], user_id)
    except PyMongoError as exc:
        logger.error("Create multi-PDF chat DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="PDFs saved, but could not create chat.",
        ) from exc

    return {
        "chat_id": chat["chat_id"],
        "chat": chat,
        "documents": attached_docs,
        "results": results,
    }


def attach_pdfs_controller(chat_id: str, pdf_ids: list[str], current_user: dict) -> dict:
    user_id = current_user["user_id"]
    clean_ids = list(dict.fromkeys([pid.strip() for pid in pdf_ids if pid.strip()]))
    if not clean_ids:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Provide at least one pdf_id to attach.",
        )

    try:
        chat, _ = get_chat(chat_id, user_id)
        if not chat:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Chat not found.")

        combined_count = len(set(chat.get("pdf_ids") or []) | set(clean_ids))
        if combined_count > MAX_PDFS_PER_CHAT:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"A chat can attach at most {MAX_PDFS_PER_CHAT} PDFs.",
            )

        updated_chat, attached_docs = attach_pdfs_to_chat(chat_id, user_id, clean_ids)
    except HTTPException:
        raise
    except PyMongoError as exc:
        logger.error("Attach PDFs DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable.",
        ) from exc

    return {"chat": updated_chat, "documents": attached_docs}


def detach_pdf_controller(chat_id: str, pdf_id: str, current_user: dict) -> dict:
    try:
        updated_chat, attached_docs = detach_pdf_from_chat(chat_id, current_user["user_id"], pdf_id)
    except PyMongoError as exc:
        logger.error("Detach PDF DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable.",
        ) from exc

    if not updated_chat:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Chat not found.")

    return {"chat": updated_chat, "documents": attached_docs}

import uuid
from pathlib import Path

from fastapi import HTTPException, UploadFile

from src.config import MAX_UPLOAD_SIZE_MB
from src.utils.embedding import create_embeddings
from src.utils.mongo_db import store_document_and_chunks
from src.utils.pdf_reader import extract_text_from_pdf
from src.utils.text_chunker import chunk_text


def _is_pdf_upload(file: UploadFile) -> bool:
    filename = (file.filename or "").lower()
    content_type = (file.content_type or "").lower()
    return filename.endswith(".pdf") or content_type == "application/pdf"


async def upload_pdf_controller(file: UploadFile):
    if not _is_pdf_upload(file):
        raise HTTPException(status_code=400, detail="Only PDF files are supported.")

    file_bytes = await file.read()
    max_bytes = MAX_UPLOAD_SIZE_MB * 1024 * 1024
    if not file_bytes:
        raise HTTPException(status_code=400, detail="The uploaded file is empty.")
    if len(file_bytes) > max_bytes:
        raise HTTPException(
            status_code=413,
            detail=f"PDF exceeds the {MAX_UPLOAD_SIZE_MB} MB upload limit.",
        )

    try:
        text, page_count = extract_text_from_pdf(file_bytes)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if not text.strip():
        raise HTTPException(
            status_code=400,
            detail="No selectable text found in this PDF. Scanned image-only PDFs are not supported yet.",
        )

    chunks = chunk_text(text)
    if not chunks:
        raise HTTPException(status_code=400, detail="Could not extract text chunks from the PDF.")

    try:
        embeddings = create_embeddings(chunks)
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Embedding generation failed: {exc}") from exc

    pdf_id = str(uuid.uuid4())
    safe_filename = Path(file.filename or "document.pdf").name or "document.pdf"

    try:
        document = store_document_and_chunks(
            pdf_id=pdf_id,
            filename=safe_filename,
            size_bytes=len(file_bytes),
            page_count=page_count,
            chunks=chunks,
            embeddings=embeddings,
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Database error while storing PDF: {exc}") from exc

    return {
        "message": "PDF processed and stored successfully.",
        "pdf_id": pdf_id,
        "document": document,
    }

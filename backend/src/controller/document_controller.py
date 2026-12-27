from fastapi import HTTPException

from src.utils.mongo_db import delete_document, get_document, get_messages, list_documents


async def list_pdfs_controller():
    try:
        documents = list_documents()
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Database error: {exc}") from exc

    return {"documents": documents}


async def get_pdf_detail_controller(pdf_id: str):
    try:
        document = get_document(pdf_id)
        if not document:
            raise HTTPException(status_code=404, detail="PDF not found.")
        messages = get_messages(pdf_id)
    except HTTPException:
        raise
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Database error: {exc}") from exc

    return {
        "document": document,
        "messages": messages,
    }


async def delete_pdf_controller(pdf_id: str):
    try:
        deleted = delete_document(pdf_id)
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Database error: {exc}") from exc

    if not deleted:
        raise HTTPException(status_code=404, detail="PDF not found.")

    return {"message": "PDF and chat history deleted successfully.", "pdf_id": pdf_id}

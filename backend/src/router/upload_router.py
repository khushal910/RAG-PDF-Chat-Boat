from fastapi import APIRouter, File, UploadFile
from pydantic import BaseModel

from src.controller.chat_controller import chat_controller
from src.controller.document_controller import (
    delete_pdf_controller,
    get_pdf_detail_controller,
    list_pdfs_controller,
)
from src.controller.upload_controller import upload_pdf_controller

router = APIRouter()


@router.post("/upload")
async def get_pdf(file: UploadFile = File(...)):
    return await upload_pdf_controller(file)


class ChatRequest(BaseModel):
    message: str
    pdf_id: str


@router.post("/chat")
async def chat_with_pdf(request: ChatRequest):
    return await chat_controller(request)


@router.get("/pdfs")
async def list_pdfs():
    return await list_pdfs_controller()


@router.get("/pdfs/{pdf_id}")
async def get_pdf_detail(pdf_id: str):
    return await get_pdf_detail_controller(pdf_id)


@router.delete("/pdfs/{pdf_id}")
async def delete_pdf(pdf_id: str):
    return await delete_pdf_controller(pdf_id)

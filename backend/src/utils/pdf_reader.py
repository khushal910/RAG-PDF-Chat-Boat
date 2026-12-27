import io
import re

from pypdf import PdfReader
from pypdf.errors import PdfReadError

from src.config import MAX_PDF_PAGES

PDF_MAGIC_BYTES = b"%PDF-"
_CONTROL_CHARS_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def is_valid_pdf_header(header: bytes) -> bool:
    return header.startswith(PDF_MAGIC_BYTES)


def _clean_page_text(raw: str) -> str:
    cleaned = _CONTROL_CHARS_RE.sub("", raw or "")
    cleaned = re.sub(r"[ \t]+", " ", cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned)
    return cleaned.strip()


def extract_pages_from_pdf(file_bytes: bytes) -> tuple[list[tuple[int, str]], int]:
    if not is_valid_pdf_header(file_bytes[:5]):
        raise ValueError("The uploaded file is not a valid PDF.")

    try:
        pdf = PdfReader(io.BytesIO(file_bytes))
    except (PdfReadError, Exception) as exc:
        raise ValueError("Could not parse the PDF file. It may be corrupted.") from exc

    if pdf.is_encrypted:
        raise ValueError("Password-protected PDFs are not supported.")

    page_count = len(pdf.pages)
    if page_count == 0:
        raise ValueError("The uploaded PDF has no pages.")

    if page_count > MAX_PDF_PAGES:
        raise ValueError(f"PDF exceeds the {MAX_PDF_PAGES}-page limit.")

    pages: list[tuple[int, str]] = []
    for page_index, page in enumerate(pdf.pages, start=1):
        try:
            raw_text = page.extract_text() or ""
        except Exception:
            raw_text = ""
        cleaned = _clean_page_text(raw_text)
        if cleaned:
            pages.append((page_index, cleaned))

    return pages, page_count

import io

from pypdf import PdfReader
from pypdf.errors import PdfReadError


def extract_text_from_pdf(file_bytes: bytes) -> tuple[str, int]:
    try:
        pdf = PdfReader(io.BytesIO(file_bytes))
    except (PdfReadError, Exception) as exc:
        raise ValueError(f"Could not read PDF file: {exc}") from exc

    if pdf.is_encrypted:
        raise ValueError("Password-protected PDFs are not supported.")

    page_count = len(pdf.pages)
    if page_count == 0:
        raise ValueError("The uploaded PDF has no pages.")

    text_parts: list[str] = []
    for page in pdf.pages:
        page_text = page.extract_text() or ""
        if page_text.strip():
            text_parts.append(page_text)

    return "\n\n".join(text_parts), page_count

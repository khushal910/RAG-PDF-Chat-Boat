from typing import Any

from langchain_text_splitters import RecursiveCharacterTextSplitter

from src.config import MAX_CHUNKS_PER_PDF

MAX_PAGE_CHARS = 50_000

_splitter = RecursiveCharacterTextSplitter(
    chunk_size=900,
    chunk_overlap=150,
    separators=["\n\n", "\n", ". ", " ", ""],
)


def chunk_pages(pages: list[tuple[int, str]]) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    chunk_index = 0

    for page_number, page_text in pages:
        if len(page_text) > MAX_PAGE_CHARS:
            raise ValueError(
                f"Page {page_number} exceeds the maximum allowed text size ({MAX_PAGE_CHARS:,} characters)."
            )
        for chunk in _splitter.split_text(page_text):
            text = chunk.strip()
            if not text:
                continue
            records.append(
                {
                    "chunk_index": chunk_index,
                    "page_number": page_number,
                    "text": text,
                }
            )
            chunk_index += 1
            if chunk_index > MAX_CHUNKS_PER_PDF:
                raise ValueError(
                    f"PDF produces more than {MAX_CHUNKS_PER_PDF} text chunks. Please upload a shorter document."
                )

    return records

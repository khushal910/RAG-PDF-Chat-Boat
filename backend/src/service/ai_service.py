from typing import Any

from langchain_mistralai import ChatMistralAI

from src.config import MISTRAL_API_KEY, MISTRAL_CHAT_MODEL

_llm: ChatMistralAI | None = None


def _get_llm() -> ChatMistralAI:
    global _llm
    if _llm is None:
        if not MISTRAL_API_KEY:
            raise RuntimeError("MISTRAL_API_KEY environment variable is not set.")
        _llm = ChatMistralAI(
            model=MISTRAL_CHAT_MODEL,
            api_key=MISTRAL_API_KEY,
        )
    return _llm


def _format_history(history: list[dict[str, Any]] | None) -> str:
    if not history:
        return "None"
    lines: list[str] = []
    for item in history:
        role = "User" if item.get("role") == "user" else "Assistant"
        content = (item.get("content") or "").strip()
        if content:
            lines.append(f"{role}: {content}")
    return "\n".join(lines) if lines else "None"


def generate_ai_response(
    context: str,
    question: str,
    history: list[dict[str, Any]] | None = None,
) -> str:
    llm = _get_llm()
    history_text = _format_history(history)

    prompt = f"""You are a helpful PDF assistant.

Answer ONLY from the provided PDF context. Use the recent conversation only to resolve follow-up references (such as "it" or "that").

If the answer is not found in the provided context, say:
"I could not find this in the PDF."

PDF Context:
{context}

Recent Conversation:
{history_text}

Question:
{question}
"""

    response = llm.invoke(prompt)
    content = response.content
    if isinstance(content, list):
        return "".join(
            part.get("text", "") if isinstance(part, dict) else str(part)
            for part in content
        ).strip()
    return str(content).strip()

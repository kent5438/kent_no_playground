"""
Unified LLM REST client (Zero-Dependency stdlib) supporting Google Gemini & OpenAI-compatible APIs.
- Supports Gemini thinkingConfig.thinkingLevel ('minimal' | 'low' | 'medium' | 'high')
- Safely extracts answer text when thought parts ({'thought': True}) are present
- Gracefully retries without thinkingConfig if an older model rejects the field
"""
import json
import re
import urllib.error
import urllib.request
from typing import Any, Optional

from .config import Config

VALID_THINKING_LEVELS = {"minimal", "low", "medium", "high"}


def normalize_thinking_level(level: Optional[str] = None) -> str:
    val = str(level or Config.LLM_THINKING_LEVEL or "medium").strip().lower()
    if val in VALID_THINKING_LEVELS:
        return val
    return "medium"


def _extract_gemini_text(result: dict) -> str:
    candidates = result.get("candidates") or []
    if not candidates:
        return ""
    parts = (candidates[0].get("content") or {}).get("parts") or []
    answer_chunks = []
    fallback_chunks = []
    for part in parts:
        if not isinstance(part, dict):
            continue
        text = part.get("text")
        if not isinstance(text, str) or not text:
            continue
        if part.get("thought") is True:
            fallback_chunks.append(text)
        else:
            answer_chunks.append(text)
    if answer_chunks:
        return "".join(answer_chunks).strip()
    return "".join(fallback_chunks).strip()


def _strip_markdown_fences(text: str) -> str:
    cleaned = (text or "").strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    return cleaned.strip()


def call_llm_text(
    prompt: str,
    *,
    system_instruction: str = "",
    response_mime_type: Optional[str] = None,
    thinking_level: Optional[str] = None,
    temperature: Optional[float] = None,
    timeout: float = 35.0,
) -> Optional[str]:
    """Call configured LLM provider and return raw text response, or None on failure."""
    if not Config.has_valid_key(Config.LLM_API_KEY):
        return None

    provider = (Config.LLM_PROVIDER or "gemini").lower()
    model = Config.LLM_MODEL or ("gpt-4o-mini" if provider == "openai" else "gemini-4-hydrogen")

    if provider == "openai":
        try:
            url = "https://api.openai.com/v1/chat/completions"
            messages = []
            if system_instruction:
                messages.append({"role": "system", "content": system_instruction})
            messages.append({"role": "user", "content": prompt})
            payload: dict = {"model": model, "messages": messages}
            if temperature is not None:
                payload["temperature"] = temperature
            req = urllib.request.Request(
                url,
                data=json.dumps(payload).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "Authorization": f"Bearer {Config.LLM_API_KEY}",
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                result = json.loads(resp.read().decode("utf-8"))
                return (result["choices"][0]["message"]["content"] or "").strip()
        except Exception as exc:
            print(f"[LLM][openai/{model}] request failed: {exc}")
            return None

    # Default: Google Gemini REST API
    level = normalize_thinking_level(thinking_level)
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"

    def _build_payload(include_thinking: bool) -> dict:
        gen_cfg: dict = {}
        if response_mime_type:
            gen_cfg["responseMimeType"] = response_mime_type
        if temperature is not None:
            gen_cfg["temperature"] = temperature
        if include_thinking and level:
            gen_cfg["thinkingConfig"] = {"thinkingLevel": level}

        body: dict = {
            "contents": [{"parts": [{"text": prompt}]}],
        }
        if system_instruction:
            body["systemInstruction"] = {"parts": [{"text": system_instruction}]}
        if gen_cfg:
            body["generationConfig"] = gen_cfg
        return body

    for attempt_thinking in (True, False):
        try:
            payload = _build_payload(include_thinking=attempt_thinking)
            req = urllib.request.Request(
                url,
                data=json.dumps(payload).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "x-goog-api-key": Config.LLM_API_KEY,
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                result = json.loads(resp.read().decode("utf-8"))
                text = _extract_gemini_text(result)
                if text:
                    return text
                return None
        except urllib.error.HTTPError as exc:
            err_body = ""
            try:
                err_body = exc.read().decode("utf-8", errors="ignore")[:300]
            except Exception:
                pass
            if exc.code == 400 and attempt_thinking and "thinking" in err_body.lower():
                print(f"[LLM][gemini/{model}] thinkingLevel={level} unsupported, retrying without thinkingConfig")
                continue
            print(f"[LLM][gemini/{model}] HTTP {exc.code}: {err_body}")
            return None
        except Exception as exc:
            print(f"[LLM][gemini/{model}] request failed: {exc}")
            return None
    return None


def call_llm_json(
    prompt: str,
    *,
    system_instruction: str = "",
    thinking_level: Optional[str] = None,
    temperature: Optional[float] = None,
    timeout: float = 40.0,
) -> Optional[Any]:
    """Call LLM expecting JSON output and parse robustly."""
    text = call_llm_text(
        prompt,
        system_instruction=system_instruction,
        response_mime_type="application/json",
        thinking_level=thinking_level,
        temperature=temperature,
        timeout=timeout,
    )
    if not text:
        return None
    cleaned = _strip_markdown_fences(text)
    try:
        return json.loads(cleaned)
    except Exception:
        # Attempt to salvage first JSON array or object block
        for open_ch, close_ch in (("[", "]"), ("{", "}")):
            start = cleaned.find(open_ch)
            end = cleaned.rfind(close_ch)
            if start != -1 and end > start:
                try:
                    return json.loads(cleaned[start : end + 1])
                except Exception:
                    continue
        print(f"[LLM] JSON parse error, raw preview: {cleaned[:200]}")
        return None

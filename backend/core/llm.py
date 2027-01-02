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


def parse_json_from_text(text: str) -> Optional[Any]:
    """Robustly parse JSON object or array from LLM output (handles markdown fences and surrounding prose)."""
    if not text:
        return None
    cleaned = _strip_markdown_fences(text)
    try:
        return json.loads(cleaned)
    except Exception:
        # Attempt to salvage first JSON object or array block
        # Check whichever bracket appears earliest so nested arrays inside objects parse cleanly
        candidates = []
        for open_ch, close_ch in (("{", "}"), ("[", "]")):
            start = cleaned.find(open_ch)
            end = cleaned.rfind(close_ch)
            if start != -1 and end > start:
                candidates.append((start, end))
        candidates.sort(key=lambda pair: pair[0])
        for start, end in candidates:
            try:
                return json.loads(cleaned[start : end + 1])
            except Exception:
                continue
        print(f"[LLM] JSON parse error, raw preview: {cleaned[:200]}")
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
    return parse_json_from_text(text)


# ==============================================================================
# Gemini Interactions API (v1beta REST, Zero-Dependency)
# Supports direct multimodal conversations (e.g., YouTube video URI), built-in
# tools (url_context / google_search), background execution, and Managed Agents.
# ==============================================================================
INTERACTIONS_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/interactions"
INTERACTIONS_API_REVISION = "2026-05-20"


def is_gemini_configured() -> bool:
    """Return True when LLM_API_KEY is valid and provider is Gemini."""
    return Config.has_valid_key(Config.LLM_API_KEY) and (Config.LLM_PROVIDER or "gemini").lower() == "gemini"


def extract_interaction_text(result: dict) -> str:
    """
    Extract final model text from a Gemini Interactions API JSON response.
    Supports both canonical 2026-05-20 `steps` schema and legacy `outputs` schema.
    """
    if not isinstance(result, dict):
        return ""

    # Canonical `steps` schema: collect trailing consecutive model_output text chunks
    steps = result.get("steps")
    if isinstance(steps, list) and steps:
        trailing_texts = []
        all_model_texts = []
        for step in steps:
            if not isinstance(step, dict):
                continue
            if step.get("type") != "model_output":
                continue
            step_chunks = []
            for block in (step.get("content") or []):
                if isinstance(block, dict) and block.get("type") == "text":
                    t = block.get("text")
                    if isinstance(t, str) and t.strip():
                        step_chunks.append(t)
            if step_chunks:
                joined = "".join(step_chunks).strip()
                all_model_texts.append(joined)
        if all_model_texts:
            return all_model_texts[-1]
        for step in reversed(steps):
            if isinstance(step, dict) and step.get("type") == "thought":
                summary = step.get("summary")
                if isinstance(summary, str) and summary.strip():
                    trailing_texts.append(summary.strip())
                    break
        if trailing_texts:
            return trailing_texts[0]

    # Legacy `outputs` fallback
    outputs = result.get("outputs")
    if isinstance(outputs, list) and outputs:
        chunks = []
        for item in outputs:
            if isinstance(item, dict):
                t = item.get("text")
                if isinstance(t, str) and t.strip():
                    chunks.append(t)
        if chunks:
            return "\n".join(chunks).strip()

    return ""


def create_gemini_interaction(
    *,
    input_payload: Any,
    model: Optional[str] = None,
    agent: Optional[str] = None,
    environment: Optional[str] = None,
    system_instruction: str = "",
    tools: Optional[list] = None,
    thinking_level: Optional[str] = None,
    response_format: Optional[dict] = None,
    background: bool = False,
    timeout: float = 90.0,
) -> tuple[Optional[dict], Optional[str]]:
    """
    Create a Gemini Interaction via REST (POST /v1beta/interactions).
    Returns (response_dict, error_message).
    """
    if not is_gemini_configured():
        return None, "尚未設定有效的 Gemini API Key (LLM_API_KEY)"

    headers = {
        "Content-Type": "application/json",
        "x-goog-api-key": Config.LLM_API_KEY,
        "Api-Revision": INTERACTIONS_API_REVISION,
    }

    level = normalize_thinking_level(thinking_level) if thinking_level is not None else normalize_thinking_level()

    def _build_body(include_thinking: bool, include_response_format: bool) -> dict:
        body: dict = {"input": input_payload}
        if agent:
            body["agent"] = agent
            if environment:
                body["environment"] = environment
        else:
            body["model"] = model or Config.LLM_MODEL or "gemini-helium"

        if system_instruction:
            body["system_instruction"] = system_instruction
        if tools:
            body["tools"] = tools
        if background:
            body["background"] = True
        if include_response_format and response_format and not agent:
            body["response_format"] = response_format
        if include_thinking and not agent and level:
            body["generation_config"] = {"thinking_level": level}
        return body

    # Try full config first, gracefully dropping optional fields if a model rejects them with HTTP 400
    attempts = [(True, True), (False, True), (False, False)] if not agent else [(False, False)]
    last_error = "Gemini Interactions API 請求失敗"

    for inc_think, inc_fmt in attempts:
        try:
            body = _build_body(include_thinking=inc_think, include_response_format=inc_fmt)
            req = urllib.request.Request(
                INTERACTIONS_BASE_URL,
                data=json.dumps(body).encode("utf-8"),
                headers=headers,
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8")), None
        except urllib.error.HTTPError as exc:
            err_body = ""
            try:
                err_body = exc.read().decode("utf-8", errors="ignore")[:500]
            except Exception:
                pass
            last_error = f"HTTP {exc.code}: {err_body}"
            print(f"[LLM][interactions] {last_error}")
            # Retry on HTTP 400 when optional thinking_level or response_format may be unsupported
            if exc.code == 400 and (inc_think or inc_fmt):
                continue
            return None, last_error
        except Exception as exc:
            last_error = str(exc)
            print(f"[LLM][interactions] request failed: {exc}")
            return None, last_error

    return None, last_error


def get_gemini_interaction(interaction_id: str, *, timeout: float = 25.0) -> tuple[Optional[dict], Optional[str]]:
    """Poll a Gemini background interaction by ID (GET /v1beta/interactions/{id})."""
    if not is_gemini_configured():
        return None, "尚未設定有效的 Gemini API Key"
    if not interaction_id:
        return None, "缺少 interaction_id"

    url = f"{INTERACTIONS_BASE_URL}/{interaction_id}"
    req = urllib.request.Request(
        url,
        headers={
            "x-goog-api-key": Config.LLM_API_KEY,
            "Api-Revision": INTERACTIONS_API_REVISION,
        },
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8")), None
    except urllib.error.HTTPError as exc:
        err_body = ""
        try:
            err_body = exc.read().decode("utf-8", errors="ignore")[:400]
        except Exception:
            pass
        return None, f"HTTP {exc.code}: {err_body}"
    except Exception as exc:
        return None, str(exc)


def cancel_gemini_interaction(interaction_id: str, *, timeout: float = 15.0) -> bool:
    """Best-effort cancel for a running background interaction."""
    if not is_gemini_configured() or not interaction_id:
        return False
    url = f"{INTERACTIONS_BASE_URL}/{interaction_id}:cancel"
    req = urllib.request.Request(
        url,
        data=b"{}",
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": Config.LLM_API_KEY,
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout):
            return True
    except Exception:
        return False


def call_gemini_video_generate_content(
    *,
    video_uri: str,
    prompt: str,
    system_instruction: str = "",
    model: Optional[str] = None,
    thinking_level: Optional[str] = None,
    timeout: float = 90.0,
) -> tuple[Optional[str], Optional[str]]:
    """
    Fallback video understanding call via generateContent REST API using fileData.fileUri
    (for YouTube URLs when Interactions API is unavailable or rejected by a model).
    """
    if not is_gemini_configured():
        return None, "尚未設定有效的 Gemini API Key"

    target_model = model or Config.LLM_MODEL or "gemini-helium"
    level = normalize_thinking_level(thinking_level)
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{target_model}:generateContent"

    def _build_payload(include_thinking: bool) -> dict:
        gen_cfg: dict = {"responseMimeType": "application/json"}
        if include_thinking and level:
            gen_cfg["thinkingConfig"] = {"thinkingLevel": level}
        body: dict = {
            "contents": [
                {
                    "parts": [
                        {"fileData": {"fileUri": video_uri}},
                        {"text": prompt},
                    ]
                }
            ],
            "generationConfig": gen_cfg,
        }
        if system_instruction:
            body["systemInstruction"] = {"parts": [{"text": system_instruction}]}
        return body

    last_err = "generateContent 影片分析失敗"
    for attempt_thinking in (True, False):
        try:
            req = urllib.request.Request(
                url,
                data=json.dumps(_build_payload(attempt_thinking)).encode("utf-8"),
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
                    return text, None
                return None, "Gemini 回傳空白內容"
        except urllib.error.HTTPError as exc:
            err_body = ""
            try:
                err_body = exc.read().decode("utf-8", errors="ignore")[:400]
            except Exception:
                pass
            last_err = f"HTTP {exc.code}: {err_body}"
            if exc.code == 400 and attempt_thinking and "thinking" in err_body.lower():
                continue
            return None, last_err
        except Exception as exc:
            last_err = str(exc)
            return None, last_err
    return None, last_err


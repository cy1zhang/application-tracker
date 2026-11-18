import json
import logging
import traceback
from io import BytesIO
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request

import pytest

from app.domain.ai import EXTRACTION_JSON_SCHEMA, AiProvider
from app.services.ai_extraction import PromptInput
from app.services.ai_providers import (
    MAX_RESPONSE_BYTES,
    ProviderError,
    _NoRedirect,
    create_provider,
)
from app.services.ai_providers.anthropic_adapter import AnthropicProvider
from app.services.ai_providers.gemini_adapter import GeminiProvider
from app.services.ai_providers.openai_adapter import OpenAiProvider

KEY = "sk-synthetic-key-0123456789"
PROMPT = PromptInput(system="SYSTEM-SECRET-TEXT", user="USER-SECRET-TEXT", sections=())
EXTRACTION = {"company": "Acme", "evidence": {"company": "Acme"}}


class FakeResponse:
    def __init__(self, data: bytes) -> None:
        self._data = BytesIO(data)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def read(self, size=-1):
        return self._data.read(size)


class Stub:
    """Stub urlopen: returns the queued payload or raises the queued error."""

    def __init__(self, outcome) -> None:
        self.outcome = outcome
        self.requests: list[Request] = []
        self.timeouts: list[float] = []

    def __call__(self, request, *, timeout):
        self.requests.append(request)
        self.timeouts.append(timeout)
        if isinstance(self.outcome, BaseException):
            raise self.outcome
        data = self.outcome if isinstance(self.outcome, bytes) else json.dumps(self.outcome).encode()
        return FakeResponse(data)

    @property
    def headers(self) -> dict[str, str]:
        return {k.lower(): v for k, v in self.requests[0].header_items()}

    @property
    def body(self) -> dict:
        return json.loads(self.requests[0].data)


def http_error(code: int, body: dict | bytes = b"") -> HTTPError:
    data = body if isinstance(body, bytes) else json.dumps(body).encode()
    return HTTPError("https://provider.invalid/secret-path", code, "msg", {}, BytesIO(data))


def openai_ok(text: str | None = None) -> dict:
    text = json.dumps(EXTRACTION) if text is None else text
    return {
        "status": "completed",
        "output": [
            {"type": "reasoning", "summary": []},
            {
                "type": "message",
                "role": "assistant",
                "content": [{"type": "output_text", "text": text}],
            },
        ],
    }


def anthropic_ok(text: str | None = None) -> dict:
    text = json.dumps(EXTRACTION) if text is None else text
    return {
        "type": "message",
        "role": "assistant",
        "stop_reason": "end_turn",
        "content": [{"type": "thinking", "thinking": ""}, {"type": "text", "text": text}],
    }


def gemini_ok(text: str | None = None) -> dict:
    text = json.dumps(EXTRACTION) if text is None else text
    return {
        "candidates": [
            {
                "finishReason": "STOP",
                "content": {
                    "role": "model",
                    "parts": [{"text": "hidden", "thought": True}, {"text": text}],
                },
            }
        ]
    }


# name -> (provider class, response builder for a valid extraction)
ADAPTERS = {
    "openai": (OpenAiProvider, openai_ok),
    "anthropic": (AnthropicProvider, anthropic_ok),
    "gemini": (GeminiProvider, gemini_ok),
}


def make(name: str, outcome) -> tuple[object, Stub]:
    stub = Stub(outcome)
    return ADAPTERS[name][0](urlopen=stub), stub


def run(provider) -> dict:
    return provider.extract(KEY, "any-model-id", PROMPT)


def category(provider) -> str:
    with pytest.raises(ProviderError) as info:
        run(provider)
    return info.value.category


COMMON_ERRORS = [
    (http_error(401), "invalid_key"),
    (http_error(403), "provider_unavailable"),
    (http_error(429), "rate_limited"),
    (http_error(500), "provider_unavailable"),
    (http_error(503), "provider_unavailable"),
    (http_error(404), "provider_unavailable"),
    (http_error(400, {"error": {"message": "unknown model"}}), "provider_unavailable"),
    (http_error(302), "provider_unavailable"),
    (URLError("boom"), "provider_unavailable"),
    (TimeoutError("slow"), "provider_unavailable"),
    (ConnectionResetError("reset"), "provider_unavailable"),
    (b"not json at all", "invalid_output"),
    (b"[1, 2]", "invalid_output"),
    (b"x" * (MAX_RESPONSE_BYTES + 1), "invalid_output"),
]


@pytest.mark.parametrize("name", ADAPTERS)
@pytest.mark.parametrize(("outcome", "expected"), COMMON_ERRORS)
def test_common_error_mapping(name, outcome, expected) -> None:
    provider, _ = make(name, outcome)
    assert category(provider) == expected


@pytest.mark.parametrize("name", ADAPTERS)
def test_valid_response_returns_parsed_object(name) -> None:
    provider, stub = make(name, ADAPTERS[name][1]())
    assert run(provider) == EXTRACTION
    assert stub.timeouts == [20]


@pytest.mark.parametrize("name", ADAPTERS)
def test_non_object_and_non_json_model_output_is_invalid(name) -> None:
    for text in ("not json", "[1]", "null"):
        provider, _ = make(name, ADAPTERS[name][1](text))
        assert category(provider) == "invalid_output"


@pytest.mark.parametrize("name", ADAPTERS)
def test_factory_and_default_opener(name) -> None:
    assert isinstance(create_provider(AiProvider(name)), ADAPTERS[name][0])


def test_default_opener_refuses_redirects() -> None:
    handler = _NoRedirect()
    request = Request("https://api.openai.com/v1/responses", data=b"{}")
    assert (
        handler.redirect_request(request, BytesIO(), 302, "Found", {}, "https://evil.invalid/")
        is None
    )


@pytest.mark.parametrize("name", ADAPTERS)
def test_no_secrets_in_logs_or_exceptions(name, caplog) -> None:
    secret_body = {"error": {"message": f"echo {KEY} SYSTEM-SECRET-TEXT RESPONSE-SECRET"}}
    outcomes = [
        http_error(401, secret_body),
        http_error(400, secret_body),
        http_error(429, secret_body),
        http_error(500, secret_body),
        URLError(f"failed {KEY} SYSTEM-SECRET-TEXT"),
        b"RESPONSE-SECRET not json",
        json.dumps(["RESPONSE-SECRET"]).encode(),
        ADAPTERS[name][1]("RESPONSE-SECRET"),
    ]
    caplog.set_level(logging.DEBUG)
    for outcome in outcomes:
        provider, _ = make(name, outcome)
        with pytest.raises(ProviderError) as info:
            run(provider)
        rendered = "".join(traceback.format_exception(info.value))
        for text in (str(info.value), repr(info.value), rendered):
            for secret in (KEY, "SYSTEM-SECRET-TEXT", "USER-SECRET-TEXT", "RESPONSE-SECRET"):
                assert secret not in text
    for secret in (KEY, "SYSTEM-SECRET-TEXT", "USER-SECRET-TEXT", "RESPONSE-SECRET"):
        assert secret not in caplog.text


# --- OpenAI -----------------------------------------------------------------


def test_hugging_face_provider_can_be_created() -> None:
    assert callable(create_provider(AiProvider.HUGGING_FACE).extract)


def test_hugging_face_sends_schema_to_pinned_model_without_tools() -> None:
    stub = Stub({
        "choices": [{
            "finish_reason": "stop",
            "message": {"role": "assistant", "content": json.dumps(EXTRACTION)},
        }],
    })
    provider = create_provider(AiProvider.HUGGING_FACE)
    provider._urlopen = stub

    assert provider.extract(KEY, "Qwen/Qwen3-32B:nscale", PROMPT) == EXTRACTION
    url = urlparse(stub.requests[0].full_url)
    assert (url.scheme, url.netloc, url.path, url.query) == (
        "https", "router.huggingface.co", "/v1/chat/completions", "",
    )
    assert stub.requests[0].get_method() == "POST"
    assert stub.headers["authorization"] == f"Bearer {KEY}"
    assert KEY not in stub.requests[0].full_url
    assert KEY not in stub.requests[0].data.decode()
    assert stub.body == {
        "model": "Qwen/Qwen3-32B:nscale",
        "messages": [
            {"role": "system", "content": "SYSTEM-SECRET-TEXT"},
            {"role": "user", "content": "USER-SECRET-TEXT"},
        ],
        "max_tokens": 1024,
        "response_format": {
            "type": "json_schema",
            "json_schema": {
                "name": "application_extraction",
                "strict": True,
                "schema": EXTRACTION_JSON_SCHEMA,
            },
        },
    }
    assert stub.timeouts == [20]


@pytest.mark.parametrize("model", ["Qwen/Qwen3-32B", "Qwen/Qwen3-32B:fastest", "x:cheapest"])
def test_hugging_face_refuses_unpinned_routing(model) -> None:
    stub = Stub({"choices": []})
    provider = create_provider(AiProvider.HUGGING_FACE)
    provider._urlopen = stub
    with pytest.raises(ProviderError) as info:
        provider.extract(KEY, model, PROMPT)
    assert info.value.category == "provider_unavailable"
    assert stub.requests == []


@pytest.mark.parametrize("response", [
    {"choices": []},
    {"choices": [{"finish_reason": "length", "message": {"content": "{}"}}]},
    {"choices": [{"finish_reason": "stop", "message": {"content": "not json"}}]},
    {"choices": [{"finish_reason": "stop", "message": {"content": None}}]},
])
def test_hugging_face_unusable_response_stays_in_review(response) -> None:
    provider = create_provider(AiProvider.HUGGING_FACE)
    provider._urlopen = Stub(response)
    with pytest.raises(ProviderError) as info:
        provider.extract(KEY, "Qwen/Qwen3-32B:nscale", PROMPT)
    assert info.value.category == "invalid_output"


def test_openai_request_shape() -> None:
    provider, stub = make("openai", openai_ok())
    run(provider)
    url = urlparse(stub.requests[0].full_url)
    assert (url.scheme, url.netloc, url.path, url.query) == (
        "https", "api.openai.com", "/v1/responses", "",
    )
    assert stub.requests[0].get_method() == "POST"
    assert stub.headers["authorization"] == f"Bearer {KEY}"
    assert KEY not in stub.requests[0].full_url
    assert KEY not in stub.requests[0].data.decode()
    body = stub.body
    assert body["model"] == "any-model-id"
    assert body["instructions"] == "SYSTEM-SECRET-TEXT"
    assert body["input"] == [{"role": "user", "content": "USER-SECRET-TEXT"}]
    assert body["max_output_tokens"] == 1024
    assert body["store"] is False
    assert body["text"]["format"] == {
        "type": "json_schema",
        "name": "application_extraction",
        "strict": True,
        "schema": EXTRACTION_JSON_SCHEMA,
    }
    assert not {"tools", "tool_choice", "functions"} & body.keys()


@pytest.mark.parametrize(
    "response",
    [
        {"status": "incomplete", "incomplete_details": {"reason": "max_output_tokens"}, "output": []},
        {"status": "incomplete", "incomplete_details": {"reason": "content_filter"}, "output": []},
        {
            "status": "completed",
            "output": [
                {"type": "message", "content": [{"type": "refusal", "refusal": "REFUSAL-TEXT"}]}
            ],
        },
        {"status": "completed", "output": []},
        {"status": "completed", "output": [{"type": "message", "content": []}]},
        {"status": "completed"},
        {"status": "completed", "output": "oops"},
        {"status": "cancelled", "output": []},
    ],
)
def test_openai_unusable_generation_is_invalid_output(response) -> None:
    provider, _ = make("openai", response)
    assert category(provider) == "invalid_output"


def test_openai_failed_status_is_unavailable() -> None:
    provider, _ = make("openai", {"status": "failed", "error": {"message": "x"}})
    assert category(provider) == "provider_unavailable"


# --- Anthropic --------------------------------------------------------------


def test_anthropic_request_shape() -> None:
    provider, stub = make("anthropic", anthropic_ok())
    run(provider)
    url = urlparse(stub.requests[0].full_url)
    assert (url.scheme, url.netloc, url.path, url.query) == (
        "https", "api.anthropic.com", "/v1/messages", "",
    )
    assert stub.requests[0].get_method() == "POST"
    assert stub.headers["x-api-key"] == KEY
    assert stub.headers["anthropic-version"] == "2023-06-01"
    assert "authorization" not in stub.headers
    assert KEY not in stub.requests[0].full_url
    assert KEY not in stub.requests[0].data.decode()
    body = stub.body
    assert body["model"] == "any-model-id"
    assert body["max_tokens"] == 1024
    assert body["system"] == "SYSTEM-SECRET-TEXT"
    assert body["messages"] == [{"role": "user", "content": "USER-SECRET-TEXT"}]
    assert body["output_config"]["format"]["type"] == "json_schema"
    assert not {"tools", "tool_choice", "thinking"} & body.keys()


def _keys(node) -> set[str]:
    if isinstance(node, dict):
        return set(node) | {k for v in node.values() for k in _keys(v)}
    if isinstance(node, list):
        return {k for v in node for k in _keys(v)}
    return set()


def test_anthropic_schema_drops_only_numeric_bounds() -> None:
    provider, stub = make("anthropic", anthropic_ok())
    run(provider)
    sent = stub.body["output_config"]["format"]["schema"]
    assert not {"minimum", "maximum"} & _keys(sent)
    assert _keys(EXTRACTION_JSON_SCHEMA) - _keys(sent) == {"minimum", "maximum"}
    assert sent["properties"]["year"] == {"type": ["integer", "null"]}
    assert sent["required"] == EXTRACTION_JSON_SCHEMA["required"]
    assert sent["additionalProperties"] is False
    # The shared schema is not mutated.
    assert EXTRACTION_JSON_SCHEMA["properties"]["year"]["minimum"] == 2000


@pytest.mark.parametrize("stop_reason", ["refusal", "max_tokens", "tool_use", "pause_turn", None])
def test_anthropic_non_end_turn_is_invalid_output(stop_reason) -> None:
    response = anthropic_ok()
    response["stop_reason"] = stop_reason
    provider, _ = make("anthropic", response)
    assert category(provider) == "invalid_output"


@pytest.mark.parametrize(
    "content",
    [[], [{"type": "thinking", "thinking": ""}], "oops", [{"type": "text"}], None],
)
def test_anthropic_empty_or_malformed_content_is_invalid_output(content) -> None:
    response = anthropic_ok()
    response["content"] = content
    provider, _ = make("anthropic", response)
    assert category(provider) == "invalid_output"


def test_anthropic_overloaded_and_billing_are_unavailable() -> None:
    for status in (402, 413, 529):
        provider, _ = make("anthropic", http_error(status, {"type": "error"}))
        assert category(provider) == "provider_unavailable"


# --- Gemini -----------------------------------------------------------------


def test_gemini_request_shape_key_in_header_only() -> None:
    provider, stub = make("gemini", gemini_ok())
    run(provider)
    url = urlparse(stub.requests[0].full_url)
    assert (url.scheme, url.netloc, url.query) == (
        "https", "generativelanguage.googleapis.com", "",
    )
    assert url.path == "/v1beta/models/any-model-id:generateContent"
    assert stub.requests[0].get_method() == "POST"
    assert stub.headers["x-goog-api-key"] == KEY
    assert KEY not in stub.requests[0].full_url
    assert KEY not in stub.requests[0].data.decode()
    body = stub.body
    assert body["systemInstruction"] == {"parts": [{"text": "SYSTEM-SECRET-TEXT"}]}
    assert body["contents"] == [{"role": "user", "parts": [{"text": "USER-SECRET-TEXT"}]}]
    assert body["generationConfig"] == {
        "maxOutputTokens": 1024,
        "responseMimeType": "application/json",
        "responseJsonSchema": EXTRACTION_JSON_SCHEMA,
    }
    assert not {"tools", "toolConfig"} & body.keys()


def test_gemini_model_id_cannot_alter_the_url_path() -> None:
    stub = Stub(gemini_ok())
    GeminiProvider(urlopen=stub).extract(KEY, "x/../evil?k=1", PROMPT)
    url = urlparse(stub.requests[0].full_url)
    assert url.netloc == "generativelanguage.googleapis.com"
    assert url.query == ""
    assert url.path.endswith(":generateContent")
    assert url.path.count("/") == 3


def test_gemini_400_api_key_invalid_is_invalid_key() -> None:
    body = {
        "error": {
            "code": 400,
            "message": "API key not valid. Please pass a valid API key.",
            "status": "INVALID_ARGUMENT",
            "details": [{"@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": "API_KEY_INVALID"}],
        }
    }
    provider, _ = make("gemini", http_error(400, body))
    assert category(provider) == "invalid_key"


@pytest.mark.parametrize(
    "body",
    [b"not json", {"error": {"details": "x"}}, {"error": {"details": [{"reason": "OTHER"}]}}, []],
)
def test_gemini_other_400_is_unavailable(body) -> None:
    provider, _ = make("gemini", http_error(400, body))
    assert category(provider) == "provider_unavailable"


@pytest.mark.parametrize(
    "response",
    [
        {"promptFeedback": {"blockReason": "SAFETY"}},
        {"promptFeedback": {"blockReason": "PROHIBITED_CONTENT"}, "candidates": []},
        {"candidates": []},
        {},
        {"candidates": [{"finishReason": "SAFETY"}]},
        {"candidates": [{"finishReason": "MAX_TOKENS", "content": {"parts": [{"text": "{}"}]}}]},
        {"candidates": [{"finishReason": "RECITATION", "content": {"parts": [{"text": "{}"}]}}]},
        {"candidates": [{"finishReason": "STOP", "content": {"parts": []}}]},
        {"candidates": [{"finishReason": "STOP", "content": {}}]},
        {"candidates": [{"finishReason": "STOP", "content": {"parts": [{"text": "x", "thought": True}]}}]},
        {"candidates": "oops"},
    ],
)
def test_gemini_blocked_or_unusable_generation_is_invalid_output(response) -> None:
    provider, _ = make("gemini", response)
    assert category(provider) == "invalid_output"


def test_gemini_service_disabled_403_is_unavailable(caplog):
    body = {"error": {
        "status": "PERMISSION_DENIED",
        "message": "SYNTHETIC-PRIVATE-RESPONSE",
        "details": [{"reason": "SERVICE_DISABLED"}],
    }}
    provider, _ = make("gemini", http_error(403, body))
    assert category(provider) == "provider_unavailable"
    assert "SYNTHETIC-PRIVATE-RESPONSE" not in caplog.text


@pytest.mark.parametrize("name", ADAPTERS)
def test_unexplained_403_does_not_invalidate_key(name):
    provider, _ = make(name, http_error(403))
    assert category(provider) == "provider_unavailable"


def test_gemini_explicit_invalid_key_403_is_invalid_key():
    body = {"error": {"details": [{"reason": "API_KEY_INVALID"}]}}
    provider, _ = make("gemini", http_error(403, body))
    assert category(provider) == "invalid_key"

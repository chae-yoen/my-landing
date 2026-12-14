"""실제 Anthropic SDK 로 요청을 만들어 로컬 가짜 서버에 보내 요청 형식/응답 처리를 검증한다(과금 없음)."""
import json
import os
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.setdefault("KKAEBI_DATA_DIR", tempfile.mkdtemp(prefix="kkaebi_gen_"))

import anthropic  # noqa: E402

from kkaebi.ai.generator import AIError, CommentGenerator  # noqa: E402
from kkaebi.config import Settings  # noqa: E402

REQUESTS = []
RESPONSES = []


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_POST(self):
        n = int(self.headers.get("content-length", 0))
        REQUESTS.append({"path": self.path, "headers": dict(self.headers), "body": json.loads(self.rfile.read(n))})
        status, payload = RESPONSES.pop(0)
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def _msg(text, model="claude-opus-5-5", stop="end_turn"):
    return 200, {
        "id": "msg_1", "type": "message", "role": "assistant", "model": model,
        "content": [{"type": "text", "text": text}], "stop_reason": stop, "stop_sequence": None,
        "usage": {"input_tokens": 2500, "output_tokens": 400, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0},
    }


def _gen(model="claude-opus-5-5"):
    srv = HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    s = Settings(model=model)
    g = CommentGenerator("sk-ant-test", s)
    g._client = anthropic.Anthropic(api_key="sk-ant-test", base_url=f"http://127.0.0.1:{srv.server_port}", max_retries=0)
    return g, srv


GOOD = {"candidate_1": "옥수수 감자채전에 수란을 톡 터뜨려 먹으면 넘 맛있겠어용ㅎㅎ 진미채랑 크림치즈 조합도 신선하네요 😋",
        "mentioned_details": ["옥수수 감자채전", "수란"]}


def test_request_shape_and_parse():
    REQUESTS.clear()
    RESPONSES[:] = [_msg(json.dumps(GOOD, ensure_ascii=False))]
    g, srv = _gen()
    res = g.generate("성수동 감자전", "본문 내용 " * 10, ["예전 댓글 😊"])
    srv.shutdown()
    req = REQUESTS[0]
    body = req["body"]
    assert req["path"].startswith("/v1/messages")
    assert body["model"] == "claude-opus-5-5"
    assert body["fallbacks"] == "default"
    assert "server-side-fallback-2026-07-01" in req["headers"].get("anthropic-beta", "")
    assert body["output_config"]["format"]["type"] == "json_schema"
    assert body["output_config"]["effort"] == "low"
    assert "thinking" not in body and "temperature" not in body
    assert "<post>" in body["messages"][0]["content"] and "예전 댓글" in body["messages"][0]["content"]
    assert "데이터" in body["system"][0]["text"]
    assert [c.text for c in res.candidates] == [GOOD["candidate_1"]]  # 댓글 1개만
    schema = body["output_config"]["format"]["schema"]
    assert schema["required"] == ["candidate_1", "mentioned_details"] and "candidate_2" not in schema["properties"]
    assert "1개" in body["messages"][0]["content"]
    assert all(not [w for w in c.warnings if not w.startswith("참고:")] for c in res.candidates), res.candidates
    assert len(res.usage) == 1 and abs(res.usage[0].cost_usd - (2500 * 4 + 400 * 20) / 1e6) < 1e-9


def test_haiku_no_fallback_and_auto_regenerate():
    REQUESTS.clear()
    bad = {"candidate_1": "정말 맛있어 보입니다ㅋㅋㅋ", "mentioned_details": []}
    RESPONSES[:] = [_msg(json.dumps(bad, ensure_ascii=False), "claude-haiku-5-5"),
                    _msg(json.dumps(GOOD, ensure_ascii=False), "claude-haiku-5-5")]
    g, srv = _gen("claude-haiku-5-5")
    res = g.generate("t", "본문 " * 20, [])
    srv.shutdown()
    assert len(REQUESTS) == 2
    assert "fallbacks" not in REQUESTS[0]["body"]
    assert "revision_note" in REQUESTS[1]["body"]["messages"][0]["content"]
    assert res.candidates[0].text == GOOD["candidate_1"]


def test_refusal_and_auth_errors():
    RESPONSES[:] = [_msg("", stop="refusal")]
    g, srv = _gen()
    try:
        g.generate("t", "b" * 50, [])
        raise AssertionError("should fail")
    except AIError as e:
        assert "거절" in str(e)
    RESPONSES[:] = [(401, {"type": "error", "error": {"type": "authentication_error", "message": "invalid x-api-key"}})]
    try:
        g.generate("t", "b" * 50, [])
        raise AssertionError("should fail")
    except AIError as e:
        assert "API 키" in str(e)
    srv.shutdown()


def _fast_msg():
    st, p = _msg(json.dumps(GOOD, ensure_ascii=False))
    p["usage"]["speed"] = "fast"
    return st, p


def test_fast_mode_sends_speed_and_bills_fast_price():
    import kkaebi.ai.generator as gm

    gm._fast_off_until = 0.0
    REQUESTS.clear()
    RESPONSES[:] = [_fast_msg()]
    g, srv = _gen()
    g.settings.ai_fast_mode = True
    res = g.generate("t", "본문 " * 20, [])
    srv.shutdown()
    body = REQUESTS[0]["body"]
    assert body["speed"] == "fast" and body["fallbacks"] == "default"
    assert res.usage[0].model == "claude-opus-5-5:fast"
    assert abs(res.usage[0].cost_usd - (2500 * 8 + 400 * 40) / 1e6) < 1e-9


def test_fast_mode_limit_falls_back_to_standard_speed():
    import kkaebi.ai.generator as gm

    gm._fast_off_until = 0.0
    REQUESTS.clear()
    RESPONSES[:] = [(429, {"type": "error", "error": {"type": "rate_limit_error", "message": "fast limit"}}),
                    _msg(json.dumps(GOOD, ensure_ascii=False))]
    g, srv = _gen()
    g.settings.ai_fast_mode = True
    res = g.generate("t", "본문 " * 20, [])
    assert REQUESTS[0]["body"].get("speed") == "fast" and "speed" not in REQUESTS[1]["body"]
    assert res.usage[0].model == "claude-opus-5-5"
    assert abs(res.usage[0].cost_usd - (2500 * 4 + 400 * 20) / 1e6) < 1e-9
    # 빠른 모드를 받지 않는 계정(400)이면 다음부터는 바로 보통 속도로
    REQUESTS.clear()
    RESPONSES[:] = [(400, {"type": "error", "error": {"type": "invalid_request_error", "message": "speed not allowed"}}),
                    _msg(json.dumps(GOOD, ensure_ascii=False)), _msg(json.dumps(GOOD, ensure_ascii=False))]
    g.generate("t", "본문 " * 20, [])
    g.generate("t", "본문 " * 20, [])
    srv.shutdown()
    assert [("speed" in r["body"]) for r in REQUESTS] == [True, False, False]
    gm._fast_off_until = 0.0


def test_fast_mode_ignored_for_other_models():
    REQUESTS.clear()
    RESPONSES[:] = [_msg(json.dumps(GOOD, ensure_ascii=False), "claude-sonnet-5-5")]
    g, srv = _gen("claude-sonnet-5-5")
    g.settings.ai_fast_mode = True
    g.generate("t", "본문 " * 20, [])
    srv.shutdown()
    assert "speed" not in REQUESTS[0]["body"]


def _reset_auto():
    import kkaebi.ai.generator as gm

    gm._speed.clear()
    gm._speed_n.clear()
    gm._off_until.clear()
    return gm


def test_auto_uses_fastest_model_first_and_reports_it():
    gm = _reset_auto()
    REQUESTS.clear()
    RESPONSES[:] = [_msg(json.dumps(GOOD, ensure_ascii=False), "claude-haiku-5-5")]
    g, srv = _gen("auto")
    res = g.generate("t", "본문 " * 20, [])
    srv.shutdown()
    body = REQUESTS[0]["body"]
    assert body["model"] == "claude-haiku-5-5" and "fallbacks" not in body and "speed" not in body
    assert res.model == "claude-haiku-5-5" and res.seconds >= 0
    assert abs(res.usage[0].cost_usd - (2500 * 0.10 + 400 * 0.50) / 1e6) < 1e-9
    assert gm._speed_n["claude-haiku-5-5"] == 1


def test_auto_moves_on_when_fast_model_is_busy_and_remembers():
    gm = _reset_auto()
    REQUESTS.clear()
    RESPONSES[:] = [(529, {"type": "error", "error": {"type": "overloaded_error", "message": "busy"}}),
                    _msg(json.dumps(GOOD, ensure_ascii=False), "claude-sonnet-5-5"),
                    _msg(json.dumps(GOOD, ensure_ascii=False), "claude-sonnet-5-5")]
    g, srv = _gen("auto")
    res = g.generate("t", "본문 " * 20, [])
    assert [r["body"]["model"] for r in REQUESTS] == ["claude-haiku-5-5", "claude-sonnet-5-5"]
    assert res.model == "claude-sonnet-5-5" and len(res.usage) == 1
    # 바쁜 모델은 잠깐 뒤로 → 다음 댓글은 바로 다음으로 빠른 모델로
    REQUESTS.clear()
    g.generate("t", "본문 " * 20, [])
    srv.shutdown()
    assert [r["body"]["model"] for r in REQUESTS] == ["claude-sonnet-5-5"]
    assert gm.auto_order()[-1] == "claude-haiku-5-5"


def test_auto_refusal_tries_next_model_without_penalty():
    gm = _reset_auto()
    REQUESTS.clear()
    RESPONSES[:] = [_msg("", "claude-haiku-5-5", stop="refusal"),
                    _msg(json.dumps(GOOD, ensure_ascii=False), "claude-sonnet-5-5")]
    g, srv = _gen("auto")
    res = g.generate("t", "본문 " * 20, [])
    srv.shutdown()
    assert res.model == "claude-sonnet-5-5"
    assert len(res.usage) == 2  # 거절된 응답 요금도 기록
    # 이 글에서만 생긴 거절이라 빠른 모델을 쉬게 하거나 느린 모델로 기록하지 않음
    assert "claude-haiku-5-5" not in gm._off_until and "claude-haiku-5-5" not in gm._speed


def test_auto_bad_key_stops_immediately():
    _reset_auto()
    REQUESTS.clear()
    RESPONSES[:] = [(401, {"type": "error", "error": {"type": "authentication_error", "message": "invalid x-api-key"}})]
    g, srv = _gen("auto")
    try:
        g.generate("t", "본문 " * 20, [])
        raise AssertionError("should fail")
    except AIError as e:
        assert "API 키" in str(e)
    srv.shutdown()
    assert len(REQUESTS) == 1

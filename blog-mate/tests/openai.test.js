// GPT 글쓰기 연결 테스트 (실제 OpenAI 대신 가짜 OpenAI 서버 사용)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';

const calls = [];
let mode = 'ok';
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const json = body ? JSON.parse(body) : null;
    calls.push({ url: req.url, auth: req.headers.authorization, body: json });
    res.setHeader('content-type', 'application/json');
    if (req.url.startsWith('/v1/models')) {
      return res.end(JSON.stringify({ object: 'list', data: [
        { id: 'gpt-test-new', object: 'model', created: 300 },
        { id: 'gpt-test-old', object: 'model', created: 100 },
        { id: 'gpt-test-audio', object: 'model', created: 400 },
        { id: 'text-embedding-x', object: 'model', created: 500 },
      ] }));
    }
    if (mode === 'auth') { res.statusCode = 401; return res.end(JSON.stringify({ error: { message: 'bad key', type: 'invalid_request_error' } })); }
    if (mode === 'noschema' && json.response_format?.type === 'json_schema') {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: { message: "Invalid parameter: 'response_format' of type 'json_schema' is not supported with this model.", type: 'invalid_request_error' } }));
    }
    res.end(JSON.stringify({
      id: 'c1', object: 'chat.completion', created: 1, model: json.model,
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ titles: ['GPT가 쓴 제목 하나', '두 번째 제목'] }), refusal: null } }],
      usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
    }));
  });
});
const PORT = 5351;
let server;
before(async () => {
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${fake.address().port}/v1`;
  server = spawn('node', ['server/index.js'], { env: { ...process.env, PORT: String(PORT), ANTHROPIC_API_KEY: '', OPENAI_API_KEY: 'sk-test', OPENAI_BASE_URL: base }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve) => server.stdout.on('data', (d) => String(d).includes('블로그 메이트') && resolve()));
});
after(() => { server.kill(); fake.close(); });

const post = { input: { name: '골드참치', titleKeywords: ['길동 맛집'], bodyKeywords: [] }, photos: [], sections: [] };
const call = (body) => fetch(`http://127.0.0.1:${PORT}/api/titles`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ post, style: {}, ...body }) }).then(async (r) => ({ status: r.status, json: await r.json() }));

test('상태: OpenAI 키가 있으면 GPT 사용 가능으로 표시', async () => {
  const h = await (await fetch(`http://127.0.0.1:${PORT}/api/health`)).json();
  assert.equal(h.providers.openai, true);
  assert.equal(h.configured, false, 'Claude 키는 없음');
});

test('모델 목록: 글쓰기용 대화 모델만 최신순', async () => {
  const r = await (await fetch(`http://127.0.0.1:${PORT}/api/openai/models`)).json();
  assert.deepEqual(r.models.map((m) => m.id), ['gpt-test-new', 'gpt-test-old']);
});

test('writer=gpt → 같은 프롬프트·스키마를 GPT로 (구조화 출력 strict)', async () => {
  calls.length = 0;
  mode = 'ok';
  const r = await call({ writer: 'gpt', gptModel: 'gpt-test-new' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.writer, 'gpt');
  assert.deepEqual(r.json.result.titles, ['GPT가 쓴 제목 하나', '두 번째 제목']);
  assert.deepEqual(r.json.usage, { model: 'gpt-test-new', input: 120, output: 30, webSearches: 0 });
  const c = calls.find((x) => x.url.startsWith('/v1/chat/completions'));
  assert.equal(c.auth, 'Bearer sk-test');
  assert.equal(c.body.model, 'gpt-test-new');
  assert.equal(c.body.response_format.type, 'json_schema');
  assert.equal(c.body.response_format.json_schema.strict, true);
  assert.equal(c.body.messages[0].role, 'system');
  assert.ok(c.body.messages[0].content.includes('깨비'), '깨비 문체 규칙이 그대로 들어감');
  assert.ok(c.body.messages[1].content.includes('길동 맛집'));
});

test('구조화 출력 미지원 모델 → JSON 모드로 다시 시도', async () => {
  calls.length = 0;
  mode = 'noschema';
  const r = await call({ writer: 'gpt', gptModel: 'gpt-test-old' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const cc = calls.filter((x) => x.url.startsWith('/v1/chat/completions'));
  assert.equal(cc.length, 2);
  assert.equal(cc[1].body.response_format.type, 'json_object');
  assert.ok(cc[1].body.messages[1].content.includes('JSON 스키마'));
});

test('오류 안내: 키 오류, 모델 미선택, Claude 쪽은 그대로', async () => {
  mode = 'auth';
  const bad = await call({ writer: 'gpt', gptModel: 'gpt-test-new' });
  assert.equal(bad.status, 401);
  assert.match(bad.json.error.message, /OpenAI API 키가 올바르지 않아요/);
  const noModel = await call({ writer: 'gpt' });
  assert.match(noModel.json.error.message, /GPT 모델을 골라 주세요/);
  const claude = await call({ writer: 'claude' });
  assert.match(claude.json.error.message, /Claude API 키가 설정되지 않았어요/, 'writer 가 claude 면 Claude 로');
  mode = 'ok';
});

// 휴대폰에서 다른 앱으로 넘어가도 요청 결과를 잃지 않게:
// 화면이 'x-bg-id' 머리글을 붙여 보낸 요청은 서버가 끝까지 처리하고 결과를 잠시 보관해 둬요.
// 휴대폰이 요청 도중 멈춰서(앱 전환·화면 꺼짐) 응답을 못 받았으면, 앱으로 돌아왔을 때 GET /api/bg/:id 로 결과를 받아 가요.
// (Express는 접속이 끊겨도 처리를 멈추지 않아서, 저장·AI 호출 같은 작업은 서버에서 그대로 끝나요)
const KEEP_MS = 60 * 60 * 1000; // 1시간 보관
const MAX = 500;
const store = new Map(); // id → { who, status: 'running'|'done', code, body, at }

const ID_RE = /^[A-Za-z0-9-]{8,64}$/;

function prune() {
  const now = Date.now();
  for (const [k, v] of store) if (now - v.at > KEEP_MS) store.delete(k);
  while (store.size > MAX) store.delete(store.keys().next().value);
}

/** 미들웨어: x-bg-id가 붙은 (GET이 아닌) 요청의 JSON 응답을 보관 */
export function bgRequestMiddleware(whoOf) {
  return (req, res, next) => {
    const id = req.get('x-bg-id');
    if (!id || req.method === 'GET' || !ID_RE.test(id)) return next();
    const who = whoOf(req);
    const prev = store.get(id);
    if (prev) {
      // 같은 요청이 또 왔으면(재전송) 다시 실행하지 않음
      if (prev.who !== who) return res.status(409).json({ error: '요청 ID가 겹쳐요. 다시 시도해 주세요.' });
      if (prev.status === 'done') return res.status(prev.code).json(prev.body);
      return res.status(202).json({ pending: true, bgId: id });
    }
    prune();
    const rec = { who, status: 'running', code: 0, body: null, at: Date.now() };
    store.set(id, rec);
    const json = res.json.bind(res);
    res.json = (body) => {
      Object.assign(rec, { status: 'done', code: res.statusCode || 200, body, at: Date.now() });
      return json(body);
    };
    // JSON이 아닌 응답(파일 등)으로 끝났으면 결과 없이 끝난 것으로 표시
    res.on('finish', () => { if (rec.status === 'running') Object.assign(rec, { status: 'done', code: res.statusCode || 200, body: { ok: res.statusCode < 400 }, at: Date.now() }); });
    next();
  };
}

/** 보관된 결과 조회: { status: 'running' } 또는 { status: 'done', code, body }, 없으면 null */
export function bgResult(id, who) {
  const r = store.get(id);
  if (!r || r.who !== who) return null;
  return r.status === 'done' ? { status: 'done', code: r.code, body: r.body } : { status: 'running' };
}

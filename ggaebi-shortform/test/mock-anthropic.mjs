// 테스트 전용: Anthropic Messages API 흉내 서버 (요청 형식 검증 + 그럴듯한 JSON 응답)
// 실제 Claude 품질을 검증하는 것이 아니라, 프로그램의 요청/응답 처리 코드가 동작하는지 확인하는 용도.
import http from 'node:http';
import fs from 'node:fs';
import sharp from 'sharp';
import { spawnSync } from 'node:child_process';

const PORT = Number(process.argv[2] || 5299);
const LOG = process.argv[3] || 'test/tmp/mock-requests.jsonl';

function respondFor(body) {
  const text = JSON.stringify(body.messages?.[0]?.content || '');
  const schema = body.output_config?.format?.schema;
  const props = Object.keys(schema?.properties || {});
  if (props.includes('placeName') && props.includes('menus') && text.includes("'제품' 정보")) {
    return {
      title: '깨비 무선 이어폰 2', category: 'product', categoryLabel: '무선 이어폰', placeName: '깨비 무선 이어폰 2', region: null, address: null,
      visitPurpose: '출퇴근길에 쓰려고', menus: [{ name: '화이트', price: '129,000원', note: '공식몰 2026년 11월' }],
      features: ['노이즈 캔슬링', '케이스 포함 최대 30시간 재생', '무게 4.8g'], interior: '무광 화이트 마감', tasteImpressions: ['생각보다 엄청 가벼워요', '지하철에서도 조용했어요'],
      pros: ['가벼움', '배터리'], cons: ['케이스에 지문이 잘 묻어요'], recommendedFor: ['출퇴근 많이 하는 사람'], conclusion: '출퇴근용으로 만족해요', keywords: ['무선이어폰', '노캔'],
      sponsorship: { status: 'self_paid', evidence: '내돈내산' }, highlights: ['가벼운 무게', '노이즈 캔슬링'], evidence: ['무게 4.8g'], musicMood: ['경쾌한'],
    };
  }
  if (props.includes('placeName') && props.includes('menus')) {
    return {
      title: '[성수] 테스트식당 후기', category: 'restaurant', categoryLabel: '맛집', placeName: '테스트식당 성수점', region: '서울 성수동', address: '서울 성동구 성수이로 00길 12',
      visitPurpose: '결혼기념일 저녁', menus: [{ name: '트러플 크림 파스타', price: '24,000원', note: null }, { name: '한우 채끝 스테이크', price: '49,000원', note: null }],
      features: ['프라이빗 룸', '친절한 메뉴 설명'], interior: '따뜻한 조명과 원목 테이블의 아늑한 분위기', tasteImpressions: ['스테이크는 육즙이 많고 부드러웠어요', '파스타는 트러플 향이 진했어요'],
      pros: ['조용한 프라이빗 룸'], cons: ['주말엔 음식이 조금 늦게 나와요'], recommendedFor: ['기념일', '데이트'], conclusion: '기념일에 다시 오고 싶은 곳', keywords: ['성수맛집', '기념일', '트러플파스타'],
      sponsorship: { status: 'self_paid', evidence: '내돈내산' }, highlights: ['트러플 크림 파스타', '프라이빗 룸'], evidence: ['스테이크는 미디엄으로 구워져 나왔는데 육즙이 많고 부드러웠어요.'], musicMood: ['잔잔한', '고급스러운'],
    };
  }
  if (props.includes('results') && text.includes('장면 ID:')) {
    const blocks = text.split('장면 ID: ').slice(1);
    return { results: blocks.map((blk, i) => {
      const id = blk.match(/^((?:sc|cap)_[a-z0-9]+)/)[1];
      if (/사진 3장/.test(blk)) return { sceneId: id, verdict: 'partial', tone: 'natural', seen: '인테리어 2장, 음식 1장', reason: '3번째 사진은 음식이라 자막과 안 맞아요', fixedLines: [], fixedHighlight: [], offPhotos: [3] };
      if (i === 1) return { sceneId: id, verdict: 'mismatch', seen: '원목 테이블과 조명이 있는 실내', tone: 'natural', reason: '사진은 인테리어인데 자막은 메뉴 이야기예요', fixedLines: ['조명이 따뜻해서', '아늑하더라고요'], fixedHighlight: ['아늑'], offPhotos: [] };
      // 말투 점검: 규칙이 '딱딱함'으로 찍은 자막은 사진과 맞아도 자연스럽게 고침
      if (!/\(후킹\)/.test(blk.split('이 자막 동안')[0]) && /말투 점검 필요/.test(blk.split('이 자막 동안')[0])) return { sceneId: id, verdict: 'match', tone: 'stiff', seen: '사진 내용', reason: '광고 문구처럼 딱딱해요', fixedLines: ['이 분위기', '좀 보세요'], fixedHighlight: [], offPhotos: [] };
      return { sceneId: id, verdict: 'match', tone: 'natural', seen: '사진 내용', reason: '자막과 맞아요', fixedLines: [], fixedHighlight: [], offPhotos: [] };
    }) };
  }
  if (props.includes('results')) {
    const ids = [...text.matchAll(/사진 ID: (m_[a-f0-9]+(?:#s\d+)?)/g)].map((m) => m[1]);
    const cats = (text.match(/category: 다음 중 하나 → ([^\\]+)/)?.[1] || '').split(', ').filter(Boolean);
    const catList = cats.length && !cats.includes('음식 클로즈업') ? cats : ['음식 클로즈업', '메인 메뉴', '인테리어', '매장 외관', '메뉴판'];
    return { results: ids.map((id, i) => ({ id, action: id.includes('#') ? `테스트 동작 ${id.split('#')[1]}` : null, category: catList[i % Math.min(5, catList.length)], subject: '접시 위 음식', description: id.includes('#') ? `동영상 구간 ${id.split('#')[1]}` : '테스트 이미지', relevance: 0.8, appeal: 0.9 - i * 0.05, hookScore: 0.95 - i * 0.07, verticalScore: 0.8, sharpnessNote: null, composition: '중앙 구도', brightness: 'normal', colorTone: '따뜻한 톤', captionSpace: i % 2 ? 'top' : 'bottom', focusX: 0.5, focusY: 0.5, matchedBlogPoint: null })) };
  }
  if (props.includes('scenes') && props.includes('hooks')) {
    const ids = [...new Set([...text.matchAll(/\\"id\\":\\"(m_[a-f0-9]+(?:#s\d+)?)\\"/g)].map((m) => m[1]))];
    ids.sort((a, b) => b.includes('#') - a.includes('#')); // 테스트: 동영상 구간을 먼저 써서 구간 편집 경로를 확인
    return {
      styleId: 'premium', styleReason: '기념일 코스 레스토랑이라 프리미엄 스타일', concept: '기념일 저녁의 차분한 분위기',
      hooks: [{ text: '기념일 저녁, 어디 갈지 고민이라면', reason: '방문 목적 기반', basis: '결혼기념일' }, { text: '성수에서 조용히 식사하고 싶다면', reason: '프라이빗 룸', basis: '프라이빗 룸' }, { text: '트러플 향 가득한 파스타', reason: '메뉴', basis: '트러플 크림 파스타' }, { text: '역대급 맛집 발견', reason: 'x', basis: 'x' }, { text: '음식만큼 공간도 좋았던 곳', reason: '인테리어', basis: '인테리어' }],
      chosenHook: 0,
      scenes: ids.slice(0, 6).map((id, i) => ({ mediaId: id, mediaIds: i === 2 ? [id, ids[6], ids[7]].filter(Boolean) : i === 3 ? [id, ids[8]].filter(Boolean) : [id], purpose: ['후킹', '매장 소개', '분위기', '대표 메뉴', '음식 디테일', '마무리'][i], label: ['후킹장면', '매장외관', '인테리어', '대표메뉴', '음식클로즈업', '마무리'][i], captionLines: [['기념일 저녁', '어디 갈지 고민이라면'], ['테스트식당 성수점'], ['따뜻한 조명의', '아늑한 공간'], ['트러플 크림 파스타'], ['육즙 가득한 스테이크'], ['기념일 데이트로', '추천해요']][i], highlight: i === 3 ? ['트러플'] : [], motion: ['focusZoom', 'zoomIn', 'panRight', 'zoomIn', 'focusZoom', 'zoomOut'][i], weight: i === 3 ? 1.4 : 1, sfx: i === 3 ? 'ding' : 'none', narration: /내레이션 사용/.test(text) ? ['기념일이라 여기 와봤어요', '성수에 있는 테스트식당이에요', '조명이 따뜻해서 분위기가 좋더라고요', '트러플 크림 파스타 꼭 드셔보세요', '스테이크 육즙이 정말 많았어요', '기념일 데이트로 추천해요'][i] : null, isHighlight: i === 3 })),
      infoCard: ['테스트식당 성수점', '서울 성수동', '트러플 크림 파스타 24,000원'], endingLines: ['기념일 데이트로 추천해요'], musicCategories: ['잔잔한 재즈', '세련된 라운지 음악'], unusedReason: '흐린 사진과 저화질 사진 제외',
      outro: { title: '기념일 데이트로 추천해요', sub: '테스트식당 · 성수', cta: '자세한 후기는 블로그에서' },
      cover: { mediaId: ids[3] || ids[0], title: '트러플 향 가득한 기념일 저녁', sub: '테스트식당 · 성수', design: 'box', reason: '가장 맛있어 보이는 대표 메뉴 컷' },
    };
  }
  if (props.includes('naverclip')) {
    return {
      naverclip: { title: '성수 기념일 레스토랑', description: '결혼기념일에 다녀왔어요.', placeName: '테스트식당 성수점', region: '서울 성수동', placeTag: '테스트식당 성수점', hashtags: ['성수맛집', '기념일'], disclosure: null },
      reels: { hook: '기념일 저녁 고민이라면', body: '프라이빗 룸에서 조용히 식사했어요.', keyPoints: ['트러플 크림 파스타 24,000원'], location: '서울 성동구', saveCta: '저장해두세요', hashtags: ['성수맛집'], disclosure: null },
      shorts: { titles: ['성수 기념일 레스토랑'], description: '테스트', hashtags: ['Shorts'], keywords: ['성수 맛집'] },
    };
  }
  if (props.includes('lines') && text.includes('내레이션 대본')) {
    const ids = [...text.matchAll(/- ((?:cap_[a-z0-9_]+)|outro) \//g)].map((m) => m[1]);
    const say = ['요즘 기념일 장소 고민 많으시죠', '조명이 따뜻해서 아늑하더라고요', '여기 인테리어 진짜 예뻐요', '트러플 파스타가 대표 메뉴예요', '스테이크 육즙이 엄청 많았어요', '데이트하기 딱 좋은 곳이에요', '자세한 후기는 블로그에 남겨둘게요'];
    return { lines: ids.map((id, i) => ({ id, text: id === 'outro' ? '자세한 후기는 블로그에 남겨둘게요' : say[i % say.length] })) };
  }
  if (props.includes('options')) return { options: [{ captionLines: ['트러플 향이', '진했던 파스타'], highlight: ['트러플'], narration: null, why: '맛 감상 기반' }] };
  return {};
}

// MOCK_DELAY_MS: 실제 Claude처럼 응답에 시간이 걸리게 (속도 개선 측정용, Claude 요청에만)
const DELAY = Number(process.env.MOCK_DELAY_MS || 0);
http.createServer((req, res) => {
  let data = '';
  req.on('data', (d) => { data += d; });
  req.on('end', () => setTimeout(() => handle(req, res, data), DELAY && req.url.startsWith('/v1/messages') ? DELAY : 0));
}).listen(PORT, () => console.log(`mock anthropic on ${PORT}`));

function handle(req, res, data) {
  {
    // ---- Google TTS 흉내 ----
    if (req.method === 'GET' && req.url.startsWith('/v1/voices')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ voices: [
        { name: 'ko-KR-Neural2-A', languageCodes: ['ko-KR'], ssmlGender: 'FEMALE' }, { name: 'ko-KR-Neural2-B', languageCodes: ['ko-KR'], ssmlGender: 'FEMALE' },
        { name: 'ko-KR-Neural2-C', languageCodes: ['ko-KR'], ssmlGender: 'MALE' }, { name: 'ko-KR-Wavenet-A', languageCodes: ['ko-KR'], ssmlGender: 'FEMALE' },
        { name: 'ko-KR-Wavenet-B', languageCodes: ['ko-KR'], ssmlGender: 'FEMALE' }, { name: 'ko-KR-Wavenet-D', languageCodes: ['ko-KR'], ssmlGender: 'MALE' },
        { name: 'ko-KR-Chirp3-HD-Aoede', languageCodes: ['ko-KR'], ssmlGender: 'FEMALE' }, { name: 'ko-KR-Chirp3-HD-Charon', languageCodes: ['ko-KR'], ssmlGender: 'MALE' },
      ] }));
    }
    if (req.method === 'POST' && req.url.startsWith('/v1/text:synthesize')) {
      const body = JSON.parse(data);
      const len = Math.max(0.6, (body.input?.text || '').length * 0.16 / (body.audioConfig?.speakingRate || 1));
      fs.appendFileSync(LOG, `${JSON.stringify({ tts: body.voice?.name, rate: body.audioConfig?.speakingRate, pitch: body.audioConfig?.pitch, text: body.input?.text })}\n`);
      const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', `sine=frequency=330:duration=${len.toFixed(2)}`, '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '64k', '-f', 'mp3', 'pipe:1']);
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ audioContent: r.stdout.toString('base64') }));
    }
    // ---- Gemini 이미지 생성 흉내 ----
    if (req.method === 'GET' && req.url.startsWith('/v1beta/models?')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ models: [{ name: 'models/gemini-mock-text', supportedGenerationMethods: ['generateContent'] }, { name: 'models/gemini-mock-image', supportedGenerationMethods: ['generateContent'] }] }));
    }
    if (req.method === 'POST' && /\/v1beta\/models\/gemini-mock-image:generateContent/.test(req.url)) {
      const body = JSON.parse(data);
      fs.appendFileSync(LOG, `${JSON.stringify({ gemini: true, aspect: body.generationConfig?.imageConfig?.aspectRatio, prompt: body.contents?.[0]?.parts?.[0]?.text?.slice(0, 80) })}\n`);
      // 2x2 보라색 PNG
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="90" height="160"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3a2a4a"/><stop offset="1" stop-color="#c9a27a"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><circle cx="30" cy="50" r="14" fill="#fff" opacity=".25"/></svg>';
      sharp(Buffer.from(svg)).png().toBuffer().then((buf) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: buf.toString('base64') } }] } }] }));
      });
      return;
    }
    if (req.method === 'GET' && req.url.startsWith('/v1/models/')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ type: 'model', id: req.url.split('/').pop(), display_name: 'Mock Model', created_at: '2026-01-01T00:00:00Z' }));
    }
    const body = JSON.parse(data || '{}');
    const ptxt = JSON.stringify(body.messages?.[0]?.content || '');
    const voiceRule = ptxt.includes('직접 다녀와서 경험한 것처럼') ? 'first' : ptxt.includes('전하는 말투로.') ? 'relay' : null;
    fs.appendFileSync(LOG, `${JSON.stringify({ voiceRule, narrationVoice: ptxt.includes('AI가 쓴 대본'), productRules: ptxt.includes('제품 리뷰 영상 — 이 규칙이') || undefined, productTruth: String(body.system || '').includes('(제품 리뷰)') || undefined, url: req.url, headers: { 'anthropic-beta': req.headers['anthropic-beta'], 'x-api-key': req.headers['x-api-key'] ? 'set' : null }, model: body.model, stream: body.stream, fallbacks: body.fallbacks, output_config: { effort: body.output_config?.effort, formatType: body.output_config?.format?.type }, contentTypes: (body.messages?.[0]?.content || []).map?.((c) => c.type) })}\n`);
    // ---- 웹 검색 조사 흉내: 첫 요청은 검색 후 pause_turn, 이어서 보내면 최종 보고서 (+인용) ----
    if (body.tools?.some((t) => String(t.type).startsWith('web_search'))) {
      const first = body.messages.length === 1;
      const q = String(body.messages[0].content).match(/가게 이름: (.+)/)?.[1] || '가게';
      const pq = String(body.messages[0].content).match(/제품 이름: (.+)/)?.[1];
      fs.appendFileSync(LOG, `${JSON.stringify({ research: true, tools: body.tools.map((t) => t.type), round: body.messages.length, fallbacks: body.fallbacks })}\n`);
      const blocks = first ? [
        { type: 'text', text: '찾아볼게요.' },
        { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: `${q} 성수 메뉴` } },
        { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', content: [
          { type: 'web_search_result', url: 'https://map.example.com/place/123', title: `${q} - 지도`, page_age: '2026-10-02', encrypted_content: 'x' },
          { type: 'web_search_result', url: 'https://blog.example.com/review/9', title: `${q} 다녀온 후기`, page_age: '2026-09-11', encrypted_content: 'y' },
        ] },
      ] : pq ? [
        { type: 'server_tool_use', id: 'srvtoolu_2', name: 'web_search', input: { query: `${pq} 스펙` } },
        { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_2', content: [{ type: 'web_search_result', url: 'https://shop.example.com/p/77', title: `${pq} 공식몰`, page_age: '2026-11-01', encrypted_content: 'z' }] },
        { type: 'text', text: `## 확인한 제품\n이름: ${pq}\n브랜드: 깨비전자\n제품 종류: 무선 이어폰\n확신도: 높음 — 공식몰 모델명이 일치해요\n## 옵션과 가격\n- 화이트: 129,000원 (2026년 11월 공식몰)\n## 구성품\n- 이어폰, 충전 케이스, USB-C 케이블\n## 핵심 스펙과 특징\n- 노이즈 캔슬링, 케이스 포함 최대 30시간, 한쪽 4.8g\n## 사용 후기에서 많이 나온 말\n- 좋았던 점: 가볍다는 말이 많아요\n- 아쉬운 점: 케이스에 지문이 잘 묻어요\n## 알아두면 좋은 점\n- 앱으로 이퀄라이저 조절\n## 제품 이야기\n- 확인 못 함\n## 확인 못 한 것\n- 방수 등급`, citations: [{ type: 'web_search_result_location', url: 'https://shop.example.com/p/77', title: `${pq} 공식몰`, cited_text: '4.8g', encrypted_index: 'c' }] },
      ] : [
        { type: 'server_tool_use', id: 'srvtoolu_2', name: 'web_search', input: { query: `${q} 후기` } },
        { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_2', content: [{ type: 'web_search_result', url: 'https://insta.example.com/p/1', title: `${q} 공식 계정`, page_age: null, encrypted_content: 'z' }] },
        { type: 'text', text: `## 확인한 가게\n이름: ${q} 성수점\n주소: 서울 성동구 성수이로 00길 12\n업종: 맛집\n확신도: 높음 — 지도 주소와 위치가 일치해요\n## 메뉴와 가격\n- 트러플 크림 파스타: 24,000원 (2026년 10월)\n- 한우 채끝 스테이크: 49,000원 (2026년 10월)\n## 특징과 분위기\n` },
        { type: 'text', text: '- 따뜻한 조명과 원목 테이블, 프라이빗 룸이 있어요', citations: [{ type: 'web_search_result_location', url: 'https://map.example.com/place/123', title: `${q} - 지도`, cited_text: '프라이빗 룸', encrypted_index: 'a' }] },
        { type: 'text', text: '\n## 방문자 후기에서 많이 나온 말\n- 좋았던 점: 파스타 트러플 향이 진하다는 후기가 많아요\n- 아쉬운 점: 주말 저녁엔 음식이 늦게 나온다는 말이 있어요\n## 알아두면 좋은 점\n- 주차 2대 가능\n## 가게 이야기\n- 확인 못 함\n## 확인 못 한 것\n- 영업시간', citations: [{ type: 'web_search_result_location', url: 'https://blog.example.com/review/9', title: `${q} 다녀온 후기`, cited_text: '트러플 향', encrypted_index: 'b' }] },
      ];
      const msg = { id: 'msg_mock', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5000, output_tokens: 0 } };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const ev = (type, obj) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...obj })}\n\n`);
      ev('message_start', { message: msg });
      blocks.forEach((b, i) => {
        if (b.type === 'text') {
          ev('content_block_start', { index: i, content_block: { type: 'text', text: '', ...(b.citations ? { citations: [] } : {}) } });
          for (const c of b.citations || []) ev('content_block_delta', { index: i, delta: { type: 'citations_delta', citation: c } });
          ev('content_block_delta', { index: i, delta: { type: 'text_delta', text: b.text } });
        } else if (b.type === 'server_tool_use') {
          ev('content_block_start', { index: i, content_block: { ...b, input: {} } });
          ev('content_block_delta', { index: i, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } });
        } else {
          ev('content_block_start', { index: i, content_block: b });
        }
        ev('content_block_stop', { index: i });
      });
      ev('message_delta', { delta: { stop_reason: first ? 'pause_turn' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 800, server_tool_use: { web_search_requests: first ? 1 : 1 } } });
      ev('message_stop', {});
      return res.end();
    }
    const out = JSON.stringify(respondFor(body));
    const msg = { id: 'msg_mock', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1234, output_tokens: 0 } };
    if (!body.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ...msg, content: [{ type: 'text', text: out }], stop_reason: 'end_turn', usage: { input_tokens: 1234, output_tokens: 456 } }));
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const ev = (type, obj) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...obj })}\n\n`);
    ev('message_start', { message: msg });
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    for (let i = 0; i < out.length; i += 200) ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: out.slice(i, i + 200) } });
    ev('content_block_stop', { index: 0 });
    ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 456 } });
    ev('message_stop', {});
    res.end();
  }
}

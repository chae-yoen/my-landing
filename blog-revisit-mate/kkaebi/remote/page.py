"""휴대폰 리모컨 화면 (HTML 한 장, 외부 파일·외부 서버 없이 PC 에서 바로 보냄)."""

PAGE_HTML = r"""<!doctype html>
<html lang="ko"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#03C75A">
<title>깨비 답방 리모컨</title>
<style>
:root{--g:#03C75A;--gd:#02a94c;--gl:#E8F9EF;--t:#1f2328;--m:#6b7280;--b:#e5e7eb;--o:#f59e0b;--r:#ef4444}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{margin:0;font-family:-apple-system,'Noto Sans KR','Malgun Gothic',sans-serif;background:#f6f7f9;color:var(--t);font-size:16px}
header{position:sticky;top:0;z-index:5;background:#fff;border-bottom:1px solid var(--b);padding:10px 14px 8px}
.top{display:flex;align-items:center;gap:8px}
.top h1{font-size:17px;margin:0;flex:1}.top h1 b{color:var(--g)}
.chip{font-size:12px;padding:3px 9px;border-radius:99px;background:#eef0f3;color:var(--m);white-space:nowrap}
.chip.on{background:var(--gl);color:var(--gd)}.chip.off{background:#fee2e2;color:var(--r)}
.sub{display:flex;align-items:center;gap:8px;margin-top:6px;font-size:13px;color:var(--m)}
.sub span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
main{padding:12px 12px 120px}
.card{background:#fff;border:1px solid var(--b);border-radius:16px;padding:14px;margin-bottom:12px}
.who{font-weight:700;font-size:17px}.who small{font-weight:400;color:var(--m);font-size:13px;margin-left:4px}
.title{display:block;margin:6px 0 2px;color:var(--t);font-size:15px;line-height:1.45;text-decoration:none;border-bottom:1px dashed #cbd5e1}
.pill{display:inline-block;font-size:12px;padding:2px 9px;border-radius:99px;color:#fff;background:#9ca3af;margin-left:6px;vertical-align:2px}
.pill.review{background:#3b82f6}.pill.approved{background:var(--o)}.pill.generating,.pill.analyzing{background:#8b5cf6}
details{margin:8px 0 2px;font-size:14px;color:#4b5563}details p{white-space:pre-wrap;line-height:1.55;margin:6px 0 0;max-height:220px;overflow:auto}
.cand{border:2px solid var(--b);border-radius:14px;padding:10px;margin-top:10px;transition:border-color .15s}
.cand.sel{border-color:var(--g);background:#fbfffc}
.cand .h{display:flex;align-items:center;gap:6px;font-size:13px;color:var(--m);margin-bottom:6px}
.cand .h i{width:18px;height:18px;border-radius:50%;border:2px solid #cbd5e1;display:inline-block}
.cand.sel .h i{border:6px solid var(--g)}
textarea{width:100%;border:none;resize:none;font:inherit;font-size:16px;line-height:1.5;outline:none;background:transparent;color:var(--t);min-height:48px}
.warn{color:#b45309;font-size:13px;margin-top:4px}
.btns{display:flex;gap:8px;margin-top:10px}.btns button{flex:1}
button{font:inherit;font-size:15px;border-radius:12px;border:1px solid var(--b);background:#fff;padding:12px 10px;color:var(--t)}
button:active{transform:scale(.98)}button:disabled{opacity:.45}
.primary{background:var(--g);border-color:var(--g);color:#fff;font-weight:700;font-size:17px;padding:15px}
.ghost{background:#f3f4f6;border-color:#f3f4f6}
.bar{position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:1px solid var(--b);padding:10px 12px calc(10px + env(safe-area-inset-bottom));z-index:6}
.bar .primary{width:100%}
.msg{font-size:14px;color:#14532d;background:var(--gl);border-radius:10px;padding:9px 11px;margin-top:10px;line-height:1.5}
.msg.o{background:#fff7ed;color:#9a3412}
.final{white-space:pre-wrap;line-height:1.55;background:#f9fafb;border-radius:12px;padding:10px;margin-top:10px}
h2{font-size:14px;color:var(--m);margin:16px 4px 8px;font-weight:600}
.row{display:flex;align-items:center;gap:8px;background:#fff;border:1px solid var(--b);border-radius:12px;padding:11px 12px;margin-bottom:6px}
.row.cur{border-color:var(--g)}.row b{flex:0 0 auto}.row span{flex:1;color:var(--m);font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.empty{text-align:center;color:var(--m);padding:28px 10px;line-height:1.7}
#toast{position:fixed;left:50%;bottom:96px;transform:translateX(-50%);background:#111827;color:#fff;padding:10px 16px;border-radius:12px;font-size:14px;opacity:0;transition:opacity .2s;pointer-events:none;max-width:90%;z-index:9;text-align:center}
#toast.show{opacity:.94}
</style></head><body>
<header>
  <div class="top"><h1>깨비 답방 <b>리모컨</b></h1><span id="conn" class="chip">연결 중…</span></div>
  <div class="sub"><span id="summary">불러오는 중…</span><button id="runBtn" class="ghost" style="padding:6px 10px;font-size:13px" hidden></button></div>
</header>
<main>
  <div id="card"></div>
  <div id="lists"></div>
</main>
<div class="bar" id="bar" hidden></div>
<div id="toast"></div>
<script>
const $ = s => document.querySelector(s);
let S = null, sel = null, lastCardSig = '', lastListSig = '', lastBarSig = '';
const edits = {}, chosen = {}, opened = {};
let forceFor = null, waitUntil = 0, polling = false, lastOk = 0, prevItems = {};

function esc(t){return (t||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function toast(t, ms){const e=$('#toast');e.textContent=t;e.classList.add('show');clearTimeout(e._t);e._t=setTimeout(()=>e.classList.remove('show'),ms||2600)}
function copyText(t){
  // http 주소에서는 navigator.clipboard 를 못 쓰는 휴대폰이 많아 예전 방식도 같이 쓴다
  try{const a=document.createElement('textarea');a.value=t;a.setAttribute('readonly','');a.style.position='fixed';a.style.top='-1000px';
      document.body.appendChild(a);a.select();a.setSelectionRange(0,t.length);const ok=document.execCommand('copy');a.remove();if(ok)return true}catch(e){}
  try{if(navigator.clipboard&&window.isSecureContext){navigator.clipboard.writeText(t);return true}}catch(e){}
  return false
}
async function api(payload){
  const r = await fetch('/api/act',{method:'POST',headers:{'Content-Type':'application/json','X-Kkaebi':'1'},body:JSON.stringify(payload)});
  if(r.status===401){location.reload();return {ok:false}}
  return r.json()
}
async function poll(){
  if(polling) return; polling = true;
  try{
    const r = await fetch('/api/state',{cache:'no-store'});
    if(r.status===401){$('#conn').className='chip off';$('#conn').textContent='다시 QR 찍기';polling=false;return}
    S = await r.json(); lastOk = Date.now(); render();
  }catch(e){ if(Date.now()-lastOk>6000){$('#conn').className='chip off';$('#conn').textContent='PC 연결 끊김'} }
  polling = false;
}
function curItem(){ return S && S.items.find(i=>i.id===sel) }
function pickSel(){
  const items = S.items;
  const still = items.find(i=>i.id===sel && (i.status==='review'||i.status==='approved'));
  if(still) return;
  // 방금 보던 항목이 완료됐으면 알려 주기
  if(sel && prevItems[sel] && S.done_recent.some(d=>d.id===sel)) toast('✅ '+prevItems[sel]+'님 답방 완료! 다음 이웃으로 넘어갈게요');
  const nxt = items.find(i=>i.status==='approved') || items.find(i=>i.status==='review');
  sel = nxt ? nxt.id : null;
}
function render(){
  const pc = S.pc;
  $('#conn').className = 'chip on'; $('#conn').textContent = 'PC 연결됨' + (pc.mode!=='실제'?' · '+pc.mode:'');
  const c = S.counts || {};
  let sum = S.run ? `검토 대기 ${c.review||0} · 확인 대기 ${c.approved||0} · 분석 남음 ${c.queue||0} · 오늘 ${S.today.approved}/${S.today.limit}` : 'PC 에서 작업(게시글 주소)을 먼저 골라 주세요';
  if(!pc.logged_in && pc.mode!=='데모') sum = '⚠ PC 에서 네이버 로그인이 필요해요';
  $('#summary').textContent = sum;
  const rb = $('#runBtn');
  if(S.run && (pc.engine!=='idle' || (c.queue||0)>0)){
    rb.hidden=false; rb.textContent = pc.engine==='running' ? '⏸ 분석 일시정지' : (pc.engine==='paused' ? '⏵ 분석 재개' : '▶ 분석 시작');
    rb.dataset.act = pc.engine==='running' ? 'pause' : (pc.engine==='paused' ? 'resume' : 'start');
  } else rb.hidden = true;
  const names = {}; S.items.forEach(i=>names[i.id]=i.nick);
  pickSel(); prevItems = names;
  const it = curItem();
  const cardSig = JSON.stringify([it, S.notes[sel], S.pc.mode, forceFor, waitUntil>Date.now()]);
  if(cardSig !== lastCardSig){ lastCardSig = cardSig; renderCard(it) }
  const listSig = JSON.stringify([S.items.map(i=>[i.id,i.status,i.nick,i.title]), sel, S.done_recent]);
  if(listSig !== lastListSig){ lastListSig = listSig; renderLists() }
}
function renderCard(it){
  const card = $('#card'), bar = $('#bar');
  if(!it){
    const busy = S.items.filter(i=>i.status==='generating'||i.status==='analyzing').length;
    card.innerHTML = `<div class="card empty">${busy||S.pc.engine==='running' ? '⏳ 이웃 글을 읽고 AI 댓글을 만드는 중이에요.<br>준비되면 여기에 바로 나타나요.' : (S.run ? '🎉 지금은 검토할 이웃이 없어요.<br>분석할 이웃이 남았다면 위의 [▶ 분석 시작]을 눌러 주세요.' : 'PC 프로그램에서 내 게시글 주소를 넣고<br>[댓글 작성자 불러오기]를 먼저 해 주세요.')}</div>`;
    bar.hidden = true; return;
  }
  const head = `<div class="who">${esc(it.nick)}<small>${esc(it.blog_id)}</small><span class="pill ${it.status}">${esc(it.label)}</span></div>
    ${it.post_url?`<a class="title" href="${esc(it.post_url)}" target="_blank" rel="noopener">${esc(it.title||'(제목 없음)')} ↗</a>`:''}
    ${it.preview?`<details><summary>글 내용 미리보기</summary><p>${esc(it.preview)}</p></details>`:''}`;
  const note = S.notes[it.id];
  if(it.status==='review'){
    if(chosen[it.id]===undefined) chosen[it.id]=0;
    const cands = it.cands.map((c,i)=>{
      const t = (edits[it.id]&&edits[it.id][i]!==undefined) ? edits[it.id][i] : c.text;
      return `<div class="cand ${chosen[it.id]===i?'sel':''}" data-i="${i}"><div class="h"><i></i>${it.cands.length>1?'후보 '+(i+1):'AI 댓글'}${edits[it.id]&&edits[it.id][i]!==undefined?' · 고침':''}</div>
        <textarea data-i="${i}" rows="3">${esc(t)}</textarea>${c.warnings&&c.warnings.length?`<div class="warn">⚠ ${esc(c.warnings.join(' / '))}</div>`:''}</div>`}).join('');
    card.innerHTML = `<div class="card">${head}${cands}
      <div class="btns"><button id="regen">🔄 다시 생성</button><button id="skip">⏭ 건너뛰기</button></div>
      ${it.error?`<div class="msg o">${esc(it.error)}</div>`:''}${note?`<div class="msg">${esc(note)}</div>`:''}</div>`;
    const wait = Math.max(0, Math.ceil((waitUntil-Date.now())/1000));
    bar.innerHTML = `<button class="primary" id="go" ${wait?'disabled':''}>${wait?`⏳ ${wait}초 뒤에 열 수 있어요`:(forceFor===it.id?'⚠ 그래도 복사하고 댓글 창 열기':'📋 복사하고 댓글 창 열기')}</button>`;
    bar.hidden = false;
    card.querySelectorAll('.cand').forEach(el=>el.addEventListener('click',()=>{chosen[it.id]=+el.dataset.i;card.querySelectorAll('.cand').forEach(x=>x.classList.toggle('sel',x===el))}));
    card.querySelectorAll('textarea').forEach(ta=>{grow(ta);ta.addEventListener('input',()=>{(edits[it.id]=edits[it.id]||{})[+ta.dataset.i]=ta.value;grow(ta)});
      ta.addEventListener('focus',()=>{chosen[it.id]=+ta.dataset.i;card.querySelectorAll('.cand').forEach(x=>x.classList.toggle('sel',+x.dataset.i===chosen[it.id]))})});
    $('#regen').onclick = async()=>{ delete edits[it.id]; const r=await api({action:'regen',id:it.id}); toast(r.ok?'🔄 새 댓글을 만들고 있어요':(r.error||'실패')); poll() };
    $('#skip').onclick = async()=>{ if(!confirm(it.nick+'님은 이번에 건너뛸까요?'))return; const r=await api({action:'skip',id:it.id}); if(r.ok){sel=null;toast('⏭ 건너뛰었어요')} poll() };
    $('#go').onclick = ()=>approve(it);
  } else if(it.status==='approved'){
    card.innerHTML = `<div class="card">${head}<div class="final">${esc(it.comment_text)}</div>
      <div class="msg">휴대폰 네이버에서 붙여넣기 → [등록] 해 주세요.<br>등록하면 PC 가 알아서 확인하고 다음 이웃으로 넘어가요.</div>
      ${note?`<div class="msg ${/못|아직/.test(note)?'o':''}">${esc(note)}</div>`:''}
      <div class="btns"><button id="reopen">📋 다시 복사하고 열기</button><button id="undo">↩ 승인 취소</button></div></div>`;
    bar.innerHTML = `<button class="primary" id="check">✅ 등록했어요 (바로 확인)</button>`; bar.hidden = false;
    $('#reopen').onclick = ()=>{ copyText(it.comment_text); window.open(it.comment_url,'_blank'); opened[it.id]=Date.now(); toast('📋 복사했어요. 댓글 칸에 붙여넣어 주세요') };
    $('#undo').onclick = async()=>{ const r=await api({action:'unapprove',id:it.id}); toast(r.ok?'↩ 승인을 취소했어요':(r.error||'실패')); poll() };
    $('#check').onclick = ()=>verify(it, true);
  } else {
    card.innerHTML = `<div class="card">${head}<div class="msg">⏳ ${esc(it.label)}…</div></div>`; bar.hidden = true;
  }
}
function grow(ta){ta.style.height='auto';ta.style.height=(ta.scrollHeight+2)+'px'}
function renderLists(){
  const rv = S.items.filter(i=>i.status==='review'), ap = S.items.filter(i=>i.status==='approved');
  const row = i=>`<div class="row ${i.id===sel?'cur':''}" data-id="${i.id}"><b>${esc(i.nick)}</b><span>${esc(i.title||'')}</span></div>`;
  let h = '';
  if(ap.length) h += `<h2>등록 확인 대기 ${ap.length}</h2>`+ap.map(row).join('');
  if(rv.length) h += `<h2>검토 대기 ${rv.length}</h2>`+rv.map(row).join('');
  const gen = S.items.filter(i=>i.status==='generating'||i.status==='analyzing');
  if(gen.length) h += `<h2>준비 중 ${gen.length}</h2>`+gen.map(i=>`<div class="row"><b>${esc(i.nick)}</b><span>${esc(i.label)}…</span></div>`).join('');
  if(S.done_recent.length) h += `<h2>방금 완료</h2>`+S.done_recent.map(d=>`<div class="row"><b>✅ ${esc(d.nick)}</b><span>${esc(d.title||'')}</span></div>`).join('');
  $('#lists').innerHTML = h;
  $('#lists').querySelectorAll('.row[data-id]').forEach(el=>el.onclick=()=>{sel=+el.dataset.id;lastCardSig='';render();window.scrollTo({top:0,behavior:'smooth'})});
}
async function approve(it){
  const i = chosen[it.id]||0;
  const text = (edits[it.id]&&edits[it.id][i]!==undefined) ? edits[it.id][i] : (it.cands[i]||{}).text;
  if(!text||!text.trim()){toast('댓글 내용이 비어 있어요');return}
  copyText(text);                       // 누른 그 순간에 복사해야 휴대폰이 허락해 줌
  const win = window.open('about:blank','_blank');  // 새 창도 누른 그 순간에 열어 둠
  const r = await api({action:'approve',id:it.id,text:text,force:forceFor===it.id});
  if(r.ok){
    forceFor = null; opened[it.id] = Date.now();
    if(r.test){ if(win)win.close(); toast('테스트 모드: 실제 등록 없이 완료로 기록했어요'); poll(); return }
    if(win){ win.location.href = r.url } else { location.href = r.url }
    toast('📋 복사했어요! 댓글 칸에 붙여넣고 [등록]만 눌러 주세요', 3500);
    poll(); return;
  }
  if(win) win.close();
  if(r.confirm){ forceFor = it.id; lastCardSig=''; alert('확인해 주세요:\n- '+r.confirm.join('\n- ')+'\n\n괜찮으면 버튼을 한 번 더 눌러 주세요.'); render(); return }
  if(r.wait){ waitUntil = Date.now()+r.wait*1000; lastCardSig=''; render(); toast('스팸으로 보이지 않게 '+r.wait+'초만 기다려 주세요'); tick(); return }
  toast(r.error||'실패했어요', 3500);
}
function tick(){ if(waitUntil>Date.now()){ lastCardSig=''; if(S)render(); setTimeout(tick,1000) } else { lastCardSig=''; if(S)render() } }
async function verify(it, manual){
  if(manual) toast('🔍 확인하고 있어요…');
  const r = await api({action:'verify',id:it.id});
  if(!r.ok && manual) toast(r.error||'확인 실패');
  setTimeout(poll, 400);
}
$('#runBtn').onclick = async()=>{ const a=$('#runBtn').dataset.act; const r=await api({action:a}); toast(r.ok?(a==='pause'?'⏸ 일시정지했어요':'▶ 분석을 시작했어요'):(r.error||'실패'),3500); poll() };
// 네이버에서 등록하고 돌아오면 바로 확인
document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState!=='visible') return;
  poll().then(()=>{ const it=curItem(); if(it&&it.status==='approved'&&opened[it.id]&&Date.now()-opened[it.id]<15*60*1000) verify(it,false) });
});
function loop(){ poll(); setTimeout(loop, document.visibilityState==='visible'?2500:10000) }
loop();
</script></body></html>"""

import React, { useEffect, useState } from 'react';
import { Card, useApp } from '../components/common.jsx';
import { listPosts } from '../lib/db.js';
import { keywordReport, bodyCharCount } from '../lib/compose.js';
import { countChars, countKeyword, lintText, DEFAULT_BANNED } from '../lib/text.js';

export default function KeywordPage() {
  const { style, go } = useApp();
  const [posts, setPosts] = useState([]);
  const [sel, setSel] = useState('');
  const [text, setText] = useState('');
  const [kws, setKws] = useState('');

  useEffect(() => {
    listPosts().then((ps) => setPosts(ps.filter((p) => p.sections?.length).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))));
  }, []);

  const post = posts.find((p) => p.id === sel);
  const report = post ? keywordReport(post, style.keywordDefaultCount) : null;
  const kwList = kws.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
  const cc = countChars(text);
  const issues = text ? lintText(text, { banned: DEFAULT_BANNED }) : [];

  return (
    <div>
      <h1>🔍 키워드 분석</h1>
      <p className="sub">작성한 원고의 키워드 사용 횟수를 영역별로 집계해요. 검색량 데이터는 연결되어 있지 않아 키워드별 검색량·노출 효과는 알려드릴 수 없어요</p>

      <Card title="포스팅별 키워드 현황">
        <select className="input" value={sel} onChange={(e) => setSel(e.target.value)}>
          <option value="">포스팅 선택</option>
          {posts.map((p) => (
            <option key={p.id} value={p.id}>
              {p.input.name} · {p.title || '제목 미정'}
            </option>
          ))}
        </select>
        {report && (
          <>
            <table className="tbl" style={{ marginTop: 10 }}>
              <thead>
                <tr>
                  <th>키워드</th><th>목표</th><th>제목</th><th>기본정보</th><th>본문</th><th>총평</th><th>추천</th><th>태그</th><th>충족</th>
                </tr>
              </thead>
              <tbody>
                {report.rows.map((r) => (
                  <tr key={r.kw}>
                    <td>{r.kw}</td>
                    <td className="num">{r.target}</td>
                    <td className="num">{r.counts.title}</td>
                    <td className="num">{r.counts.info}</td>
                    <td className="num"><b>{r.counts.body}</b></td>
                    <td className="num">{r.counts.closing}</td>
                    <td className="num">{r.counts.recommend}</td>
                    <td className="num">{r.counts.hashtags}</td>
                    <td className="num"><span className={`badge ${r.status === '충족' ? 'ok' : 'warn'}`}>{r.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!report.rows.length && <p className="small">이 포스팅에는 지정한 본문 키워드가 없어요</p>}
            <p className="small">본문 공백 제외 {bodyCharCount(post).withoutSpaces.toLocaleString()}자</p>
            <button className="btn sm" onClick={() => go(`/edit/${post.id}`)}>편집하러 가기</button>
          </>
        )}
      </Card>

      <Card title="원고 직접 검사" hint="다른 곳에서 쓴 글도 붙여넣어 검사할 수 있어요">
        <div className="grid2">
          <label className="field">
            <span>원고</span>
            <textarea className="input mobile" rows={12} value={text} onChange={(e) => setText(e.target.value)} data-testid="kw-text" />
          </label>
          <div className="col">
            <label className="field">
              <span>검사할 키워드 (쉼표 또는 줄바꿈)</span>
              <textarea className="input" rows={3} value={kws} onChange={(e) => setKws(e.target.value)} data-testid="kw-list" />
            </label>
            <table className="tbl" data-testid="kw-check">
              <tbody>
                <tr><td>공백 포함</td><td>{cc.withSpaces.toLocaleString()}자</td></tr>
                <tr><td>공백 제외</td><td>{cc.withoutSpaces.toLocaleString()}자</td></tr>
                {kwList.map((k) => (
                  <tr key={k}><td>{k}</td><td>{countKeyword(text, k)}회</td></tr>
                ))}
              </tbody>
            </table>
            {issues.length > 0 && (
              <div className="alert warn">
                {issues.slice(0, 12).map((i, j) => (
                  <div key={j}>· {i.type}: {i.text}</div>
                ))}
              </div>
            )}
          </div>
        </div>
      </Card>
    </div>
  );
}

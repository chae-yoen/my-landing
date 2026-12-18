import React from 'react';
import { Busy, Card, ErrorBox, useApp, useTask } from './common.jsx';
import { api } from '../lib/api.js';
import { emptyResearch } from '../lib/pipeline.js';
import { normalizeHashtags } from '../lib/text.js';

/** 네이버 지역 검색·카카오 로컬로 매장 공식 정보 확인 (Claude 없이도 동작) */
export function PlacesCard({ post, setPost }) {
  const { health } = useApp();
  const t = useTask();
  const st = health?.providers || {};
  const on = st.naverSearch || st.kakaoLocal;
  const data = post.officialPlaces || post.research?.officialPlaces;
  const run = () =>
    t.run('네이버·카카오 장소 정보 확인 중', async () => {
      const r = await api('places', { name: post.input.name, address: post.input.address });
      setPost((p) => ({ ...p, officialPlaces: r }));
    });
  const apply = (pl) =>
    setPost((p) => {
      const base = p.research || emptyResearch(p);
      const F = (value) => (value ? { value, source: `${pl.provider} (${new Date().toLocaleDateString('ko-KR')})` } : undefined);
      return {
        ...p,
        researchMode: p.researchMode || 'manual',
        research: {
          ...base,
          exactName: F(pl.name) || base.exactName,
          roadAddress: F(pl.roadAddress || pl.address) || base.roadAddress,
          phone: F(pl.phone) || base.phone,
          category: base.category || (pl.category || '').split('>').pop().trim(),
          sources: [...(base.sources || []), { title: `${pl.provider}: ${pl.name}`, url: pl.link, kind: pl.provider, verifiedBySearch: true }],
        },
      };
    });
  return (
    <Card
      title="📍 공식 장소 정보 (네이버·카카오)"
      id="places"
      hint={on ? [st.naverSearch && '네이버 검색 API', st.kakaoLocal && '카카오 로컬 API'].filter(Boolean).join(' · ') + ' 연결됨' : 'API 키를 넣으면 사용할 수 있어요 (환경 설정 참고)'}
      actions={
        <button className="btn sm primary" onClick={run} disabled={!on || !post.input.name || !!t.busy} data-testid="places-run">
          🔍 장소 정보 확인
        </button>
      }
    >
      <Busy label={t.busy} />
      <ErrorBox error={t.error} onRetry={t.retry} onClose={t.clearError} />
      {!on && <p className="small">네이버 검색 API(NAVER API HUB)나 카카오 로컬 API 키를 .env 에 넣으면, 매장명·도로명주소·전화번호·업종을 공식 데이터로 바로 확인할 수 있어요. 웹 검색 조사도 이 결과를 근거로 써요</p>}
      {data?.errors?.length > 0 && <div className="alert warn">{data.errors.join(' / ')}</div>}
      {data && !data.places?.length && !data.errors?.length && <p className="small">검색 결과가 없어요. 매장명을 확인해 주세요</p>}
      {data?.places?.length > 0 && (
        <table className="tbl" data-testid="places-table">
          <thead>
            <tr>
              <th>출처</th>
              <th>매장</th>
              <th>주소·전화</th>
              <th>일치</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {data.places.map((pl, i) => (
              <tr key={i}>
                <td className="small">{pl.provider}</td>
                <td>
                  {pl.name}
                  <div className="small">{pl.category}</div>
                </td>
                <td className="small">
                  {pl.roadAddress || pl.address}
                  <div>{pl.phone || '전화 정보 없음'}</div>
                </td>
                <td className="num">
                  <span className={`badge ${pl.match >= 0.6 ? 'ok' : 'warn'}`}>{Math.round(pl.match * 100)}%</span>
                </td>
                <td>
                  <button className="btn sm" onClick={() => apply(pl)}>
                    이 정보로 채우기
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data?.checkedAt && <p className="small">확인 시각 {new Date(data.checkedAt).toLocaleString('ko-KR')} · 일치도는 입력한 주소와 비교한 값이에요 (같은 이름의 다른 지점 구분용)</p>}
    </Card>
  );
}

/** 키워드·해시태그 월간 검색량 (네이버 검색광고 API) */
export function VolumeCard({ post, setPost }) {
  const { health } = useApp();
  const t = useTask();
  const on = health?.providers?.naverAd;
  const kws = [...(post.input.titleKeywords || []), ...(post.input.bodyKeywords || []).map((k) => k.kw)].filter(Boolean);
  const tags = normalizeHashtags(post.hashtags?.items || []).map((x) => x.slice(1));
  const all = [...new Set([...kws, ...tags])];
  const vol = post.volumes?.volumes || {};
  const run = () =>
    t.run('네이버 검색량 조회 중', async () => {
      const r = await api('keywords/volume', { keywords: all });
      setPost((p) => ({ ...p, volumes: r }));
    });
  const key = (k) => k.replace(/\s+/g, '');
  const rows = all.map((k) => ({ k, v: vol[key(k)] })).sort((a, b) => (b.v?.total || -1) - (a.v?.total || -1));
  const fmt = (v) => (v == null ? '-' : v.approx && v.total < 30 ? '10 미만' : v.total.toLocaleString());
  return (
    <Card
      title="📊 월간 검색량 (네이버 검색광고)"
      id="volumes"
      hint={on ? '실제 네이버 키워드 도구 데이터예요' : 'API 키를 넣으면 실제 검색량을 볼 수 있어요'}
      actions={
        <button className="btn sm primary" onClick={run} disabled={!on || !all.length || !!t.busy} data-testid="volume-run">
          📊 검색량 조회
        </button>
      }
    >
      <Busy label={t.busy} />
      <ErrorBox error={t.error} onRetry={t.retry} onClose={t.clearError} />
      {!on && <p className="small">네이버 검색광고 API(무료, 광고를 집행하지 않아도 발급 가능) 키를 넣으면 키워드와 해시태그의 월간 PC·모바일 검색량을 확인해서 더 많이 찾는 표현을 고를 수 있어요</p>}
      {on && post.volumes && (
        <div style={{ overflowX: 'auto' }}>
          <table className="tbl" data-testid="volume-table">
            <thead>
              <tr>
                <th>키워드·태그</th>
                <th>구분</th>
                <th>PC</th>
                <th>모바일</th>
                <th>합계</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ k, v }) => (
                <tr key={k}>
                  <td>{k}</td>
                  <td className="small">{kws.includes(k) ? '필수 키워드' : '해시태그'}</td>
                  <td className="num">{v ? (v.approx && v.pc < 10 ? '<10' : v.pc.toLocaleString()) : '-'}</td>
                  <td className="num">{v ? (v.approx && v.mobile < 10 ? '<10' : v.mobile.toLocaleString()) : '-'}</td>
                  <td className="num">
                    <b>{fmt(v)}</b>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="small">조회 {new Date(post.volumes.checkedAt).toLocaleString('ko-KR')} · 최근 한 달 기준 · 검색량은 띄어쓰기 없이 집계돼요 · 검색량이 많다고 노출이 보장되지는 않아요</p>
        </div>
      )}
    </Card>
  );
}

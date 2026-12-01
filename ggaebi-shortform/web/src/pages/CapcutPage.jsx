import React from 'react';
import { api, useAsync } from '../api.js';
import { Badge } from '../components/common.jsx';

const ST = { supported: ['ok', '공식 지원'], manual: ['neutral', '직접 가져오기로 가능'], unsupported: ['bad', '공식 지원 안 됨'] };

export default function CapcutPage() {
  const s = useAsync(() => api.get('/api/capcut/support'), []);
  const d = s.data;
  return (
    <div className="page">
      <div className="hero"><h1>캡컷 연동</h1><p>캡컷 공식 지원 범위를 확인한 결과와, 지금 가능한 가장 편한 편집 이어하기 방법이에요.</p></div>
      {d && (
        <>
          <section className="card">
            <h2>조사 결과 요약 <span className="small muted">({d.checkedAt} 기준)</span></h2>
            <p>{d.summary}</p>
            <div className="alert small">이 프로그램은 캡컷 아이디·비밀번호를 묻거나 저장하지 않고, 비공식 방법으로 계정에 접근하지 않아요. 로그인이 된다고 해서 프로젝트 전송까지 된다고 가정하지 않고 기능별로 따로 확인했어요.</div>
            <table className="mini-table full">
              <thead><tr><th>기능</th><th>지원 여부</th><th>내용</th></tr></thead>
              <tbody>
                {d.features.map((f) => (
                  <tr key={f.name}><td>{f.name}</td><td><Badge kind={ST[f.status][0]}>{ST[f.status][1]}</Badge></td><td className="small">{f.note}</td></tr>
                ))}
              </tbody>
            </table>
            <h3>출처</h3>
            <ul className="small">{d.sources.map((x) => <li key={x.url}><a href={x.url} target="_blank" rel="noreferrer">{x.title}</a></li>)}</ul>
            <p className="hint">캡컷이 공식 API를 공개하면 이 화면과 '캡컷 프로젝트로 보내기' 버튼을 업데이트할 수 있어요.</p>
          </section>
          <section className="card">
            <h2>그래서 이렇게 연결해요</h2>
            <ol>
              <li>영상 프로젝트의 <b>[10 캡컷 내보내기]</b>에서 <b>캡컷 편집용 ZIP</b>을 만들어요. 완성 영상·장면별 클립(01_후킹장면.mp4…)·SRT 자막·음악·효과음·라이선스·편집 정보가 한 번에 들어 있어요.</li>
              <li>캡컷 데스크톱/웹에서 장면 클립을 순서대로 넣고, <b>자막 가져오기(SRT)</b>로 자막을 불러와요 — SRT 가져오기는 캡컷 공식 도움말에서 지원하는 기능이에요.</li>
              <li>배경음악·효과음 파일을 오디오 트랙에 놓고 자유롭게 편집해요.</li>
            </ol>
            <div className="row gap-xs wrap">
              <a className="btn" href="https://www.capcut.com/" target="_blank" rel="noreferrer">✂️ 캡컷 공식 웹사이트 열기</a>
              <button className="btn" disabled title="공식 프로젝트 전송 API가 없어요">🚫 캡컷 프로젝트로 보내기 (지원 안 됨)</button>
            </div>
          </section>
        </>
      )}
    </div>
  );
}

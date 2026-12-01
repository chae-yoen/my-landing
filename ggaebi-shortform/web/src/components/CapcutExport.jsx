import React, { useState } from 'react';
import { api, fileUrl, fmtBytes, fmtDate } from '../api.js';
import { JobProgress, useJob } from './common.jsx';
import { CapcutButtons } from './RenderPanel.jsx';

export default function CapcutExport({ project, tl, toast, reload }) {
  const { job, run, cancel } = useJob();
  const [exportsList, setExports] = useState(project.exports || []);
  const latestRender = (project.renders || [])[0];
  const make = async () => {
    try {
      await api.put(`/api/projects/${project.id}/timeline`, { timeline: tl });
      await run(api.post(`/api/projects/${project.id}/export/capcut`));
      const p = await api.get(`/api/projects/${project.id}`);
      setExports(p.exports);
      reload();
      toast('캡컷 편집용 ZIP을 만들었어요');
    } catch (e) { if (!e.cancelled) toast(e.message, 'err'); }
  };
  return (
    <div className="grid-side">
      <section className="card">
        <h2>캡컷 편집용 소스 패키지 (ZIP)</h2>
        <div className="alert small">
          2026년 12월 기준 캡컷은 외부 프로그램이 편집 프로젝트를 만들거나 계정으로 보내는 <b>공식 API·OAuth를 제공하지 않아요.</b> 그래서 계정에 접근하지 않고, 캡컷에서 바로 불러올 수 있게 파일을 정리해 드려요. (<a href="#/capcut">조사 결과 자세히 보기</a>)
        </div>
        <p>ZIP 안에는 이런 파일이 들어가요:</p>
        <ul className="small file-tree">
          <li>01_완성영상/ — 완성영상.mp4 · 자막없는영상.mp4 · 음악없는영상.mp4{tl.narration?.enabled ? ' · 내레이션없는영상.mp4' : ''}</li>
          <li>02_장면클립/ — {tl.scenes.map((s, i) => `${String(i + 1).padStart(2, '0')}_${s.label}.mp4`).join(' · ')}</li>
          <li>03_원본소스/ — 사용한 원본 사진·동영상</li>
          <li>04_오디오/ — background_music.mp3 (영상 길이에 맞춤) · 원곡 · sfx/ · sfx_timeline.txt{tl.narration?.enabled ? ' · narration/' : ''}</li>
          <li>05_자막/ — subtitles.srt · subtitles.ass</li>
          <li>06_라이선스/ — 음악·효과음·폰트 라이선스</li>
          <li>07_폰트/ — 자막에 사용한 폰트 파일</li>
          <li>timeline.json — 장면 시작·끝, 전환, 효과, 자막 디자인 정보 (기록용, 캡컷 프로젝트 파일 아님)</li>
          <li>00_캡컷_편집_안내.txt — 단계별 가져오기 방법</li>
        </ul>
        <button className="btn primary big" disabled={job?.status === 'running'} onClick={make}>📦 캡컷 편집용 ZIP 만들기</button>
        <JobProgress job={job} onCancel={cancel} />
        <h3>만든 패키지</h3>
        {!exportsList.length && <p className="small muted">아직 없어요.</p>}
        {exportsList.map((x) => (
          <div key={x.id} className="row space-between export-row">
            <div><b>{x.name}</b><div className="small muted">{fmtDate(x.createdAt)} · {fmtBytes(x.size)} · 파일 {x.files?.length}개</div></div>
            <a className="btn small" href={fileUrl(project.id, x.file, true)}>다운로드</a>
          </div>
        ))}
      </section>
      <section className="card">
        <h2>캡컷에서 이어서 편집하는 방법</h2>
        <CapcutButtons project={project} latest={latestRender} onPackage={make} />
        <ol className="small guide">
          <li>위에서 ZIP을 만들고 다운로드한 뒤 압축을 풀어요.</li>
          <li>캡컷 데스크톱(PC) → <b>새 프로젝트</b> → 화면 비율 <b>9:16</b>.</li>
          <li><b>02_장면클립</b> 폴더의 파일을 이름 순서(01, 02, 03…)대로 모두 선택해 타임라인에 끌어다 놓아요. 장면 길이가 정확히 맞춰져 있어요.</li>
          <li><b>캡션 → 자막 가져오기</b>에서 <b>05_자막/subtitles.srt</b>를 선택하면 자막이 시간에 맞춰 들어와요.</li>
          <li><b>04_오디오/background_music.mp3</b>를 오디오 트랙 0초에 놓아요 (이미 영상 길이·페이드에 맞춰져 있어요).</li>
          <li>필요하면 sfx_timeline.txt를 보고 효과음을 배치하고, 캡컷의 전환·필터로 마무리해요.</li>
          <li>휴대폰 캡컷에서 편집하려면 PC에서 작업 후 캡컷 클라우드에 저장하거나, 파일을 휴대폰으로 옮겨 새 프로젝트로 불러오세요.</li>
        </ol>
        <p className="hint">빠르게 고치고 싶다면 01_완성영상/완성영상.mp4 하나만 불러와도 돼요.</p>
      </section>
    </div>
  );
}

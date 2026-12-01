import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { PreviewRenderer, ensureFonts } from './renderer.js';
import { AudioEngine } from './audio.js';
import { fmtTime } from '../api.js';

/** 스마트폰 모양 세로 미리보기 — 편집 내용이 즉시 반영된다 */
const Player = forwardRef(function Player({ project, timeline, catalog, tracks, sfxList, onTime, compact }, ref) {
  const canvasRef = useRef(null);
  const wrapRef = useRef(null);
  const rendRef = useRef(null);
  const audioRef = useRef(new AudioEngine());
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [subs, setSubs] = useState(true);
  const [safe, setSafe] = useState(false);
  const [platform, setPlatform] = useState(null);
  const [volume, setVolume] = useState(1);
  const [fontsReady, setFontsReady] = useState(false);
  const clock = useRef({ base: 0, ctxStart: 0 });
  const tRef = useRef(0);
  const raf = useRef(0);
  const total = timeline?.total || 0;
  const optsRef = useRef({});
  optsRef.current = { subs, safe, platform, total, project, timeline, tracks, sfxList };

  useEffect(() => {
    rendRef.current = new PreviewRenderer(canvasRef.current);
    rendRef.current.onNeedRedraw = () => draw(tRef.current);
    return () => { cancelAnimationFrame(raf.current); audioRef.current.stop(); rendRef.current.pauseAllVideos(); };
  }, []); // eslint-disable-line

  useEffect(() => {
    if (!catalog?.fonts) return;
    rendRef.current.setFonts(catalog.fonts);
    ensureFonts(catalog.fonts).then(() => { setFontsReady(true); draw(tRef.current); });
  }, [catalog]); // eslint-disable-line

  useEffect(() => {
    if (!timeline || !project) return;
    rendRef.current.setData(project, timeline);
    if (tRef.current > timeline.total) seek(0);
    else draw(tRef.current);
    audioRef.current.prepare(project, timeline, tracks, sfxList);
    if (playing) restartAudio(tRef.current);
  }, [timeline, project, fontsReady]); // eslint-disable-line

  useEffect(() => { draw(tRef.current); }, [subs, safe, platform]); // eslint-disable-line

  function draw(time) {
    const r = rendRef.current;
    if (!r || !r.tl) return;
    r.syncVideos(time, playingRef.current);
    const o = optsRef.current;
    r.render(time, { subtitles: o.subs, safeArea: o.safe, platform: o.platform || undefined });
  }

  const playingRef = useRef(false);
  async function restartAudio(from) {
    const o = optsRef.current;
    const start = await audioRef.current.play(o.project, o.timeline, from, { tracks: o.tracks, sfxList: o.sfxList });
    clock.current = { base: from, ctxStart: start };
  }

  async function play() {
    if (!timeline) return;
    let from = tRef.current;
    if (from >= total - 0.05) from = 0;
    playingRef.current = true;
    setPlaying(true);
    await restartAudio(from);
    const loop = () => {
      if (!playingRef.current) return;
      const now = audioRef.current.now();
      const time = Math.max(clock.current.base, clock.current.base + (now - clock.current.ctxStart));
      const tot = optsRef.current.total;
      if (time >= tot) {
        pause();
        setTime(tot - 0.001);
        return;
      }
      setTime(time);
      raf.current = requestAnimationFrame(loop);
    };
    raf.current = requestAnimationFrame(loop);
  }

  function pause() {
    playingRef.current = false;
    setPlaying(false);
    cancelAnimationFrame(raf.current);
    audioRef.current.stop();
    rendRef.current?.pauseAllVideos();
  }

  function setTime(time) {
    tRef.current = time;
    setT(time);
    onTime?.(time);
    draw(time);
  }

  function seek(time) {
    const tt = Math.max(0, Math.min(optsRef.current.total, time));
    setTime(tt);
    if (playingRef.current) restartAudio(tt);
  }

  useImperativeHandle(ref, () => ({ seek, play, pause, isPlaying: () => playingRef.current, get time() { return tRef.current; } }));

  function fullscreen() {
    const el = wrapRef.current;
    if (document.fullscreenElement) document.exitFullscreen();
    else el?.requestFullscreen?.();
  }

  return (
    <div className={`player ${compact ? 'compact' : ''}`}>
      <div className="phone" ref={wrapRef} onClick={() => (playing ? pause() : play())}>
        <canvas ref={canvasRef} width={1080} height={1920} />
        {!playing && <div className="play-overlay">▶</div>}
      </div>
      <div className="player-controls">
        <input type="range" min={0} max={total || 1} step={0.01} value={t} onChange={(e) => seek(Number(e.target.value))} aria-label="재생 위치" />
        <div className="row gap-s wrap center">
          <button className="btn icon" onClick={() => (playing ? pause() : play())} title={playing ? '일시정지' : '재생'}>{playing ? '⏸' : '▶'}</button>
          <button className="btn icon" onClick={() => { seek(0); }} title="처음부터">⏮</button>
          <span className="mono small">{fmtTime(t)} / {fmtTime(total)}</span>
          <label className="small row gap-xs" title="음량">🔊<input type="range" min={0} max={1} step={0.05} value={volume} onChange={(e) => { const v = Number(e.target.value); setVolume(v); audioRef.current.setVolume(v); }} style={{ width: 70 }} /></label>
          <button className={`btn chip ${subs ? 'on' : ''}`} onClick={() => setSubs(!subs)}>자막 {subs ? 'ON' : 'OFF'}</button>
          <button className={`btn chip ${safe ? 'on' : ''}`} onClick={() => setSafe(!safe)}>안전영역</button>
          {safe && catalog?.safeAreas && (
            <select className="small" value={platform || timeline?.platform || 'all'} onChange={(e) => setPlatform(e.target.value)}>
              {Object.entries(catalog.safeAreas).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
          )}
          <button className="btn icon" onClick={fullscreen} title="전체 화면">⛶</button>
        </div>
        {safe && catalog?.safeAreas && <p className="hint">{catalog.safeAreas[platform || timeline?.platform || 'all']?.note}</p>}
      </div>
    </div>
  );
});

export default Player;

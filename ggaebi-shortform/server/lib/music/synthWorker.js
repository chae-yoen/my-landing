// 곡 합성은 CPU를 몇 초 동안 계속 쓰므로 별도 스레드에서 (그동안 서버가 멈추지 않게: 업로드·진행 표시 계속)
import { parentPort, workerData } from 'node:worker_threads';
import { synthesizeTrack } from './synth.js';
import { normalizeLoudness } from './loudness.js';

const out = synthesizeTrack(workerData.def);
const norm = normalizeLoudness([out.left, out.right], out.sampleRate, -16);
parentPort.postMessage({ ...out, norm }, [out.left.buffer, out.right.buffer]);

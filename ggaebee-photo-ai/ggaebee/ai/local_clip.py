"""내 컴퓨터에서만 도는 사진 분류 AI (OpenAI CLIP ViT-B/32, MIT 라이선스).

사진은 외부로 나가지 않는다. 모델 파일(약 335MB)은 사용자가 버튼을 눌렀을 때
한 번만 내려받고, SHA-256이 맞을 때만 사용한다.
"""

from __future__ import annotations

import hashlib
import threading
import urllib.request
from pathlib import Path

import cv2
import numpy as np

URL = (
    "https://clip-as-service.s3.us-east-2.amazonaws.com/"
    "models-436c69702d61732d53657276696365/onnx/ViT-B-32/visual.onnx"
)
SHA256 = "06395063c0a5c28b1a8d4bd585261501a878c8f52d1216db6c4cbb651f7c13f1"
SIZE = 351_520_836
VERSION = "clip-b32-1"

_MEAN = np.array([0.48145466, 0.4578275, 0.40821073], np.float32)
_STD = np.array([0.26862954, 0.26130258, 0.27577711], np.float32)


class LocalClip:
    def __init__(self, model_dir: Path):
        self.path = Path(model_dir) / "clip-vit-b32-visual.onnx"
        self._net = None
        self._lock = threading.Lock()
        self.download = {"state": "idle", "done": 0, "total": SIZE, "error": None}
        data = np.load(Path(__file__).with_name("clip_text.npz"))
        self._text = {k: data[k].astype(np.float32) for k in data.files if not k.startswith("mood_")}
        self._mood = {k[5:]: data[k].astype(np.float32) for k in data.files if k.startswith("mood_")}

    @property
    def available(self) -> bool:
        return self.path.exists()

    def start_download(self) -> None:
        with self._lock:
            if self.available or self.download["state"] == "running":
                return
            self.download = {"state": "running", "done": 0, "total": SIZE, "error": None}
        threading.Thread(target=self._download, daemon=True, name="clip-download").start()

    def _download(self) -> None:
        part = self.path.with_suffix(".part")
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            h = hashlib.sha256()
            with urllib.request.urlopen(URL, timeout=30) as r, open(part, "wb") as f:
                while chunk := r.read(1 << 20):
                    f.write(chunk)
                    h.update(chunk)
                    self.download["done"] += len(chunk)
            if h.hexdigest() != SHA256:
                raise ValueError("받은 파일이 원본과 달라요 (SHA-256 불일치)")
            part.replace(self.path)
            self.download["state"] = "done"
        except Exception as e:
            part.unlink(missing_ok=True)
            self.download.update(state="error", error=f"모델을 받지 못했어요: {e}")

    def _run(self, x: np.ndarray) -> np.ndarray:
        with self._lock:
            if self._net is None:
                # 경로 대신 내용을 넘긴다. 윈도우 사용자 폴더 이름이 한글이면 OpenCV가 경로를 못 읽는다.
                self._net = cv2.dnn.readNetFromONNX(np.fromfile(self.path, np.uint8))
            self._net.setInput(x)
            return self._net.forward().copy()

    def release(self) -> None:
        """메모리에서 내린다. 다음에 쓸 때 다시 읽는다."""
        with self._lock:
            self._net = None

    def embed(self, rgb: np.ndarray) -> np.ndarray:
        h, w = rgb.shape[:2]
        k = 224 / min(h, w)
        im = cv2.resize(rgb, (max(224, round(w * k)), max(224, round(h * k))), interpolation=cv2.INTER_AREA)
        # 긴 사진의 가장자리도 보도록, 정사각형 하나 대신 3곳을 잘라 평균낸다
        h, w = im.shape[:2]
        n = 1 if max(h, w) < 260 else 3
        crops = []
        for i in range(n):
            f = 0.5 if n == 1 else i / 2
            y, x = round((h - 224) * f), round((w - 224) * f)
            crops.append(((im[y:y + 224, x:x + 224] - _MEAN) / _STD).transpose(2, 0, 1))
        e = self._run(np.stack(crops).astype(np.float32)).astype(np.float32)
        e /= np.linalg.norm(e, axis=1, keepdims=True)
        m = e.mean(0)
        return m / np.linalg.norm(m)

    def classify(self, rgb: np.ndarray) -> dict:
        e = self.embed(rgb)
        keys = list(self._text)
        # 유형별 설명문 중 가장 잘 맞는 두 개의 평균
        s = np.array([np.sort(self._text[k] @ e)[-2:].mean() for k in keys]) * 100
        p = np.exp(s - s.max())
        p /= p.sum()
        order = np.argsort(-p)
        mood = {k: float(np.sort(v @ e)[-2:].mean()) for k, v in self._mood.items()}
        moody = 1 / (1 + np.exp(-100 * (mood["moody"] - mood["bright"])))
        return {
            "source": "local",
            "model": "CLIP ViT-B/32 (내 컴퓨터)",
            "category": keys[order[0]],
            "confidence": round(float(p[order[0]]), 2),
            "candidates": [{"category": keys[i], "p": round(float(p[i]), 2)} for i in order[:3]],
            "moody": round(float(moody), 2),
            "embedding": e.astype(np.float16),
        }

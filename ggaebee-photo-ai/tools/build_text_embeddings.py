"""분류 설명문을 CLIP 텍스트 벡터로 미리 계산한다 (개발자용).

사용자는 실행할 필요가 없다. categories.py의 PROMPTS를 바꿨을 때만:
    python tools/build_text_embeddings.py textual.onnx bpe_simple_vocab_16e6.txt.gz
두 파일의 출처는 docs/STATUS.md의 '로컬 분류 모델' 참고. 추가 패키지: regex, ftfy
"""

import gzip
import html
import sys
from pathlib import Path

import ftfy
import numpy as np
import onnxruntime as ort  # 개발할 때만 필요: pip install onnxruntime
import regex

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ggaebee.categories import MOOD_PROMPTS, PROMPTS  # noqa: E402


def bytes_to_unicode():
    bs = [*range(33, 127), *range(161, 173), *range(174, 256)]
    cs, n = bs[:], 0
    for b in range(256):
        if b not in bs:
            bs.append(b)
            cs.append(256 + n)
            n += 1
    return dict(zip(bs, map(chr, cs)))


class Tokenizer:
    def __init__(self, path):
        self.b2u = bytes_to_unicode()
        merges = [tuple(m.split()) for m in gzip.open(path).read().decode().split("\n")[1:49152 - 256 - 2 + 1]]
        vocab = [*self.b2u.values()]
        vocab += [v + "</w>" for v in vocab] + ["".join(m) for m in merges] + ["<|startoftext|>", "<|endoftext|>"]
        self.enc = {v: i for i, v in enumerate(vocab)}
        self.rank = {m: i for i, m in enumerate(merges)}
        self.pat = regex.compile(r"""'s|'t|'re|'ve|'m|'ll|'d|[\p{L}]+|[\p{N}]|[^\s\p{L}\p{N}]+""", regex.IGNORECASE)

    def bpe(self, token):
        word = [*token[:-1], token[-1] + "</w>"]
        while len(word) > 1:
            pairs = list(zip(word, word[1:]))
            best = min(pairs, key=lambda p: self.rank.get(p, 1e9))
            if best not in self.rank:
                break
            out, i = [], 0
            while i < len(word):
                if i < len(word) - 1 and (word[i], word[i + 1]) == best:
                    out.append(word[i] + word[i + 1])
                    i += 2
                else:
                    out.append(word[i])
                    i += 1
            word = out
        return word

    def __call__(self, text):
        text = " ".join(html.unescape(ftfy.fix_text(text)).split()).lower()
        ids = [self.enc["<|startoftext|>"]]
        for tok in self.pat.findall(text):
            ids += [self.enc[p] for p in self.bpe("".join(self.b2u[b] for b in tok.encode()))]
        ids.append(self.enc["<|endoftext|>"])
        return ids + [0] * (77 - len(ids))


def main(model, bpe):
    tok, sess = Tokenizer(bpe), ort.InferenceSession(model, providers=["CPUExecutionProvider"])
    out = {}
    for key, prompts in {**PROMPTS, **{f"mood_{k}": v for k, v in MOOD_PROMPTS.items()}}.items():
        ids = np.array([tok(p) for p in prompts])
        mask = np.arange(77) <= ids.argmax(1)[:, None]  # 끝 토큰의 번호가 가장 크다
        feed = {i.name: (mask if "mask" in i.name else ids).astype(np.int64 if "64" in i.type else np.int32) for i in sess.get_inputs()}
        e = sess.run(None, feed)[0].astype(np.float32)
        out[key] = (e / np.linalg.norm(e, axis=1, keepdims=True)).astype(np.float16)
    np.savez_compressed(Path(__file__).resolve().parents[1] / "ggaebee/ai/clip_text.npz", **out)
    print("saved", len(out))


if __name__ == "__main__":
    main(*sys.argv[1:3])

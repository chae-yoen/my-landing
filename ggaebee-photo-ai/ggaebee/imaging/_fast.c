/* develop.py의 픽셀별 계산을 한 번에 도는 C 버전. 식과 순서는 develop.py와 같아야 한다 (tests/test_fast.py가 비교한다).
 * 빌드: python -m ggaebee.imaging.fast */
#include <math.h>
#include <string.h>

#define N 512
#define EXPORT __attribute__((visibility("default")))
#if defined(__x86_64__) && defined(__GLIBC__)
#define FAST __attribute__((target_clones("arch=x86-64-v3", "default")))
#else
#define FAST
#endif
#define EACH for (int i = 0; i < n; i++)

static inline float lo(float a, float b) { return a < b ? a : b; }
static inline float hi(float a, float b) { return a > b ? a : b; }
static inline float unit(float x) { return lo(hi(x, 0.f), 1.f); }
static inline float smooth(float a, float b, float x) { float t = unit((x - a) / (b - a)); return t * t * (3 - 2 * t); }
static inline float luma(float r, float g, float b) { return 0.2126f * r + 0.7152f * g + 0.0722f * b; }
static inline float take(const float *lut, int size, float x) { return lut[(int)(unit(x) * (float)(size - 1) + 0.5f)]; }

/* 노출 · 화이트밸런스 (선형 공간) */
EXPORT FAST void gg_expose(const float *restrict src, float *restrict out, long total, const float *restrict mul, float peak,
                           const float *restrict to_lin, const float *restrict to_gam) {
    const float k = 0.6f, p = (peak - k) / (1 - k);
    for (long at = 0; at < total; at += N) {
        int n = (int)(total - at < N ? total - at : N);
        const float *s = src + at * 3;
        float *o = out + at * 3, r[N], g[N], b[N];
        EACH { r[i] = take(to_lin, 16384, s[3 * i]) * mul[0]; g[i] = take(to_lin, 16384, s[3 * i + 1]) * mul[1]; b[i] = take(to_lin, 16384, s[3 * i + 2]) * mul[2]; }
        if (peak > 1.0001f) {
            EACH {
                float mx = hi(r[i], hi(g[i], b[i])), t = unit((mx - k) / (peak - k));
                float c = mx > k ? (k + (1 - k) * (1 - powf(1 - t, p))) / hi(mx, 1e-6f) : 1.f;
                r[i] *= c; g[i] *= c; b[i] *= c;
            }
        }
        EACH { o[3 * i] = take(to_gam, 65536, r[i]); o[3 * i + 1] = take(to_gam, 65536, g[i]); o[3 * i + 2] = take(to_gam, 65536, b[i]); }
    }
}

/* 하이라이트 · 그림자 · 흰색 · 검정, 대비. v = {hi, sh, wh, bl} */
EXPORT FAST void gg_tone(float *restrict img, const float *restrict base, long total, const float *restrict v, const float *restrict con_lut) {
    const float vh = v[0], vs = v[1], vw = v[2], vb = v[3];
    for (long at = 0; at < total; at += N) {
        int n = (int)(total - at < N ? total - at : N);
        float *o = img + at * 3;
        if (base) {
            const float *bs = base + at;
            EACH {
                float r = o[3 * i], g = o[3 * i + 1], bl = o[3 * i + 2], y = luma(r, g, bl), b = unit(bs[i]), q = 1 - b, q3 = q * q * q;
                float neg = smooth(0.35f, 0.80f, b) * (1 - 0.65f * smooth(0.82f, 1.f, b)) * 0.22f, pos = b * b * b * (1 - b) / 0.1055f * 0.16f;
                float d = vh * (vh < 0 ? neg : pos) + vs * 0.20f * (b * q3 / 0.1055f) + vw * 0.14f * (b * b * b) + vb * 0.11f * (q3 * q3);
                float to = hi(y + d, 0.f), m = 0.75f * (to / hi(y, 0.02f)) + 0.25f, a = 0.25f * (to - y);
                o[3 * i] = unit(r * m + a); o[3 * i + 1] = unit(g * m + a); o[3 * i + 2] = unit(bl * m + a);
            }
        }
        if (con_lut)
            for (int i = 0; i < 3 * n; i++) o[i] = take(con_lut, 4096, o[i]);
    }
}

typedef struct {
    float tex, cla, deh, vib, sat;
    int has_color, has_grade;
    float mid, width, tint[4][3];      /* 어두운, 중간, 밝은, 전체 */
    const float *curve[4];             /* RGB, R, G, B. 없으면 NULL */
    const float *hue, *hsat, *hlum;    /* 색상별 표 721칸. 없으면 NULL */
} Look;

/* 텍스처 · 명료도 · 디헤이즈 → 톤 커브 → 색상 → 색상 그레이딩 */
EXPORT FAST void gg_color(float *restrict img, const float *restrict y0, const float *restrict veil, const float *restrict coarse,
                          const float *restrict fine, long total, const Look *restrict L) {
    for (long at = 0; at < total; at += N) {
        int n = (int)(total - at < N ? total - at : N);
        float *o = img + at * 3, r[N], g[N], b[N], y[N], h[N], s[N], k[N];
        int idx[N];
        EACH { r[i] = o[3 * i]; g[i] = o[3 * i + 1]; b[i] = o[3 * i + 2]; }
        if (L->deh > 0) {
            const float *vl = veil + at;
            EACH {
                float t = lo(hi(1 - 0.75f * L->deh * unit(vl[i] / 0.96f), 0.25f), 1.f);
                r[i] = unit((r[i] - 0.96f) / t + 0.96f); g[i] = unit((g[i] - 0.96f) / t + 0.96f); b[i] = unit((b[i] - 0.96f) / t + 0.96f);
            }
        } else if (L->deh < 0) {
            float a = -L->deh * 0.45f;
            EACH { r[i] += (0.96f - r[i]) * a; g[i] += (0.96f - g[i]) * a; b[i] += (0.96f - b[i]) * a; }
        }
        if (L->tex != 0 || L->cla != 0) {
            float d[N];
            memset(d, 0, sizeof d);
            if (L->cla != 0) {
                const float *yy = y0 + at, *c = coarse + at;
                EACH { float m = 2 * yy[i] - 1; d[i] += (yy[i] - c[i]) * L->cla * 1.1f * (1 - m * m); }
            }
            if (L->tex != 0) {
                const float *f = fine + at;
                EACH d[i] += f[i] * L->tex * 1.3f;
            }
            EACH { r[i] = unit(r[i] + d[i]); g[i] = unit(g[i] + d[i]); b[i] = unit(b[i] + d[i]); }
        }
        if (L->curve[0]) EACH { r[i] = take(L->curve[0], 4096, r[i]); g[i] = take(L->curve[0], 4096, g[i]); b[i] = take(L->curve[0], 4096, b[i]); }
        if (L->curve[1]) EACH r[i] = take(L->curve[1], 4096, r[i]);
        if (L->curve[2]) EACH g[i] = take(L->curve[2], 4096, g[i]);
        if (L->curve[3]) EACH b[i] = take(L->curve[3], 4096, b[i]);

        if (L->has_color) {
            EACH {
                float mx = hi(r[i], hi(g[i], b[i])), mn = lo(r[i], lo(g[i], b[i])), d = mx - mn, q = 60.f / (d + 1.1920929e-7f);
                float a = (g[i] - b[i]) * q, c = (b[i] - r[i]) * q + 120, e = (r[i] - g[i]) * q + 240;
                float t = mx == r[i] ? a : mx == g[i] ? c : e;
                h[i] = t < 0 ? t + 360 : t;
                s[i] = d / (fabsf(mx) + 1.1920929e-7f);
                idx[i] = (int)(lo(h[i], 360.f) * 2 + 0.5f);
            }
            if (L->hue) {
                EACH {
                    float mx = hi(r[i], hi(g[i], b[i])), a = h[i] + L->hue[idx[i]] * 30, c = mx * s[i];
                    a = (a < 0 ? a + 360 : a >= 360 ? a - 360 : a) / 60;
                    /* 색상환의 표준 식: 채널마다 색상 위치에서 떨어진 만큼 덜어 낸다 */
                    float kr = 5 + a, kg = 3 + a, kb = 1 + a;
                    kr = kr >= 6 ? kr - 6 : kr; kg = kg >= 6 ? kg - 6 : kg; kb = kb >= 6 ? kb - 6 : kb;
                    r[i] = mx - c * unit(lo(kr, 4 - kr)); g[i] = mx - c * unit(lo(kg, 4 - kg)); b[i] = mx - c * unit(lo(kb, 4 - kb));
                }
            }
            EACH { y[i] = luma(r[i], g[i], b[i]); k[i] = 1; }
            if (L->hsat) EACH k[i] *= 1 + L->hsat[idx[i]];
            if (L->vib != 0) {
                float up = L->vib > 0 ? 0.75f : 0.f, flat = L->vib > 0 ? 0.f : 0.7f;
                EACH { float z = (h[i] - 25) / 18; k[i] *= 1 + L->vib * (up * (1 - s[i]) + flat) * (1 - 0.5f * expf(-z * z)); }
            }
            EACH {
                float m = hi(k[i] * (1 + L->sat), 0.f);
                r[i] = y[i] + (r[i] - y[i]) * m; g[i] = y[i] + (g[i] - y[i]) * m; b[i] = y[i] + (b[i] - y[i]) * m;
            }
            if (L->hlum) {
                EACH {
                    float a = L->hlum[idx[i]] * lo(1.f, s[i] * 1.6f), m = a > 0 ? 1 + a * 0.6f * (1 - y[i]) : 1 + a * 0.5f;
                    r[i] *= m; g[i] *= m; b[i] *= m;
                }
            }
            EACH { r[i] = unit(r[i]); g[i] = unit(g[i]); b[i] = unit(b[i]); }
        }
        if (L->has_grade) {
            const float (*t)[3] = L->tint;
            EACH {
                float v = luma(r[i], g[i], b[i]), up = smooth(L->mid - L->width, L->mid + L->width, v);
                float w = sqrtf(hi(4 * v * (1 - v), 0.f)), ms = 1 - up, mm = unit(1 - fabsf(2 * v - 1));
                r[i] = unit(r[i] + w * (ms * t[0][0] + mm * t[1][0] + up * t[2][0] + t[3][0]));
                g[i] = unit(g[i] + w * (ms * t[0][1] + mm * t[1][1] + up * t[2][1] + t[3][1]));
                b[i] = unit(b[i] + w * (ms * t[0][2] + mm * t[1][2] + up * t[2][2] + t[3][2]));
            }
        }
        EACH { o[3 * i] = r[i]; o[3 * i + 1] = g[i]; o[3 * i + 2] = b[i]; }
    }
}

/* 선명도: 밝기와 흐린 밝기의 차이를 더한다 */
EXPORT FAST void gg_sharpen(float *restrict img, const float *restrict y, const float *restrict blur, const float *restrict mask, long total, float amount) {
    for (long i = 0; i < total; i++) {
        float d = lo(hi((y[i] - blur[i]) * (mask ? mask[i] : 1.f), -0.12f), 0.12f) * amount;
        for (int c = 0; c < 3; c++) img[3 * i + c] = unit(img[3 * i + c] + d);
    }
}

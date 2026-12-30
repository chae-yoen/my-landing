package com.kkaebi.mate;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;

/**
 * 네이버 화면: 이웃 글을 앱 안에서 열고, 댓글 창을 연 뒤 AI 댓글을 입력칸에 넣어 둔다.
 *
 * 하는 일은 '글자 넣기'까지다. [등록] 버튼과 공감은 사용자가 직접 누른다(앱이 대신 누르지 않음).
 * 네이버 로그인은 네이버 로그인 화면에서 사용자가 직접 하고, 앱은 아이디·비밀번호를 읽지 않는다.
 * 보안 확인(캡차 등)이 나오면 사용자가 직접 처리한다(우회하지 않음).
 */
public class NaverActivity extends Activity {
    static final String EXTRA_URL = "url";
    static final String EXTRA_TEXT = "text";

    private WebView web;
    private TextView status;
    private String text;      // 넣을 댓글(없으면 그냥 글만 보여 줌)
    private String postUrl;   // 이 글의 모바일 주소(공감하러 갈 때)
    private boolean filled;   // 입력칸에 넣었음 → 다시 넣지 않음
    private boolean likeMode; // [공감하러] → 넣기는 멈추고 공감 버튼만 보여 줌
    private String lastState = "";
    private final Handler handler = new Handler(Looper.getMainLooper());

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Intent in = getIntent();
        String url = in.getStringExtra(EXTRA_URL);
        text = in.getStringExtra(EXTRA_TEXT);
        if (text != null && text.trim().isEmpty()) text = null;
        Uri u = Uri.parse(url == null ? "" : url);
        if (!MainActivity.isNaver(u)) {
            finish();
            return;
        }
        postUrl = postViewUrl(u);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);

        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setBackgroundColor(Color.parseColor("#03C75A"));
        bar.setPadding(dp(4), dp(2), dp(4), dp(2));
        bar.addView(barButton("← 깨비로", v -> finish()));
        if (text != null) {
            bar.addView(barButton("✍ 다시 넣기", v -> refill()));
        }
        if (postUrl != null) {
            bar.addView(barButton("👍 공감하러", v -> goLike()));
        }
        root.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT));

        status = new TextView(this);
        status.setTextSize(14);
        status.setTextColor(Color.parseColor("#111111"));
        status.setBackgroundColor(Color.parseColor("#E8F8EE"));
        status.setPadding(dp(12), dp(8), dp(12), dp(8));
        status.setText(text != null ? "✍ 댓글 창을 열고 AI 댓글을 넣는 중이에요…" : "네이버 글을 여는 중…");
        root.addView(status, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT));

        web = new WebView(this);
        WebSettings ws = web.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setSupportMultipleWindows(false);
        ws.setAllowFileAccess(false);
        ws.setAllowContentAccess(false);
        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(web, true); // 네이버 로그인 유지(로그인은 사용자가 직접)
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri t = req.getUrl();
                String s = t.getScheme();
                if ("https".equals(s) || "http".equals(s)) {
                    if (MainActivity.isNaver(t) || isNaverAsset(t)) return false; // 네이버 안(로그인 포함)은 여기서
                    if (req.hasGesture()) openBrowser(t); // 글 속 다른 사이트 링크는 휴대폰 브라우저로
                    return true;
                }
                // 'intent://', 'naversearchapp://' 같은 앱 열기: 사용자가 직접 누른 경우에만 열어 줌
                if (req.hasGesture()) openApp(t);
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                Uri p = Uri.parse(url);
                if (!MainActivity.isNaver(p) || !isBlog(p)) return;
                if (likeMode) {
                    inject("kk_like", null);
                } else if (text != null && !filled) {
                    inject("kk_fill", text);
                }
            }
        });
        root.addView(web, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(root);
        web.loadUrl(postUrl != null ? postUrl : u.toString());
        handler.postDelayed(poll, 700);
    }

    private Button barButton(String label, android.view.View.OnClickListener l) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextColor(Color.WHITE);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setBackgroundColor(Color.TRANSPARENT);
        b.setOnClickListener(l);
        b.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        return b;
    }

    /** CommentList 주소든 글 주소든 → m.blog.naver.com/PostView 주소(글 + 공감 + 댓글 창 버튼이 한 화면에). */
    static String postViewUrl(Uri u) {
        String id = u.getQueryParameter("blogId"), no = u.getQueryParameter("logNo");
        if (id == null || no == null) {
            java.util.List<String> seg = u.getPathSegments();
            String h = u.getHost() == null ? "" : u.getHost();
            if (h.endsWith("blog.naver.com") && seg.size() >= 2 && seg.get(1).matches("\\d+")) {
                id = seg.get(0);
                no = seg.get(1);
            }
        }
        if (id == null || no == null || !id.matches("[A-Za-z0-9_-]{1,40}") || !no.matches("\\d{1,20}")) return null;
        return "https://m.blog.naver.com/PostView.naver?blogId=" + id + "&logNo=" + no;
    }

    static boolean isBlog(Uri u) {
        String h = u.getHost() == null ? "" : u.getHost().toLowerCase();
        return h.equals("m.blog.naver.com") || h.equals("blog.naver.com");
    }

    static boolean isNaverAsset(Uri u) {
        String h = u.getHost() == null ? "" : u.getHost().toLowerCase();
        return h.endsWith(".pstatic.net") || h.endsWith(".naver.net");
    }

    private void openBrowser(Uri u) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, u));
        } catch (Exception ignored) {
        }
    }

    private void openApp(Uri u) {
        try {
            Intent i = "intent".equals(u.getScheme())
                    ? Intent.parseUri(u.toString(), Intent.URI_INTENT_SCHEME)
                    : new Intent(Intent.ACTION_VIEW, u);
            i.addCategory(Intent.CATEGORY_BROWSABLE);
            i.setComponent(null);
            i.setSelector(null);
            startActivity(i);
        } catch (Exception ignored) {
        }
    }

    private String raw(String name) {
        int id = getResources().getIdentifier(name, "raw", getPackageName());
        try (InputStream is = getResources().openRawResource(id)) {
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = is.read(buf)) > 0) bo.write(buf, 0, n);
            return bo.toString("UTF-8");
        } catch (Exception e) {
            return "";
        }
    }

    private void inject(String script, String value) {
        String js = raw(script);
        if (value != null) js = js.replace("__KK_TEXT__", JSONObject.quote(value));
        web.evaluateJavascript(js, null);
    }

    private void refill() {
        likeMode = false;
        filled = false;
        lastState = "";
        status.setText("✍ 다시 넣는 중이에요…");
        web.evaluateJavascript("window.__kkFillRun = 0;", null);
        String cur = web.getUrl();
        if (postUrl != null && (cur == null || !cur.startsWith(postUrl))) {
            web.loadUrl(postUrl);
        } else {
            inject("kk_fill", text);
        }
    }

    private void goLike() {
        likeMode = true;
        status.setText("👍 글 아래 공감 버튼을 직접 눌러 주세요. 다 했으면 [← 깨비로]!");
        web.loadUrl(postUrl);
    }

    private final Runnable poll = new Runnable() {
        @Override
        public void run() {
            if (web == null) return;
            web.evaluateJavascript("window.__kkState || ''", v -> {
                String s = v == null ? "" : v.replace("\"", "");
                if (!s.equals(lastState)) {
                    lastState = s;
                    show(s);
                }
            });
            handler.postDelayed(this, 600);
        }
    };

    private void show(String s) {
        if (likeMode) return;
        switch (s) {
            case "ok":
                filled = true;
                status.setText("✅ 댓글을 넣어 놨어요! 확인하고 [등록]을 눌러 주세요. 그다음 [👍 공감하러]로 공감까지!");
                break;
            case "posted":
                filled = true;
                status.setText("🎉 등록된 게 보여요! [👍 공감하러]로 공감 누르고 [← 깨비로] 돌아가면 끝이에요.");
                break;
            case "login":
                status.setText("🔐 네이버 로그인이 필요해요. 댓글 창의 로그인 버튼을 눌러 직접 로그인해 주세요. "
                        + "로그인하고 이 글로 돌아오면 댓글을 다시 넣어 줄게요. (처음 한 번만)");
                break;
            case "opening":
                status.setText("✍ 댓글 창을 열고 AI 댓글을 넣는 중이에요…");
                break;
            case "fail":
                status.setText("😢 입력칸을 못 찾았어요. 댓글은 복사돼 있으니 댓글 칸을 길게 눌러 붙여넣거나 [✍ 다시 넣기]를 눌러 주세요.");
                break;
            default:
                break;
        }
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) {
            web.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onPause() {
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (web != null) {
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}

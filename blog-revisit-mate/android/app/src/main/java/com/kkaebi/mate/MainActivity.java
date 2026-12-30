package com.kkaebi.mate;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.util.TypedValue;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

/**
 * 깨비 화면: 내 깨비 서버 주소(서버판)를 그대로 보여 준다.
 *
 * 서버 화면에서 [복사하고 네이버 댓글 창 열기]를 누르면 NaverActivity 가 네이버 글을 앱 안에서 열고
 * AI 댓글을 입력칸에 넣어 준다. [등록]과 공감은 사용자가 직접 누른다(앱은 절대 누르지 않음).
 * 앱은 네이버 아이디·비밀번호를 읽거나 저장하지 않는다(로그인은 네이버 로그인 화면에 직접).
 */
public class MainActivity extends Activity {
    static final String PREFS = "kkaebi";
    static final String KEY_SERVER = "server";
    static final String DEFAULT_SERVER = "https://kkaebi-blog-mate.onrender.com";

    private WebView web;
    private Uri base; // 서버 주소(이 주소의 화면에서만 앱 기능을 쓸 수 있음)

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        CookieManager.getInstance().setAcceptCookie(true);
        String saved = prefs().getString(KEY_SERVER, "");
        if (saved.isEmpty()) {
            showSetup(DEFAULT_SERVER);
        } else {
            showWeb(saved);
        }
    }

    private SharedPreferences prefs() {
        return getSharedPreferences(PREFS, MODE_PRIVATE);
    }

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }

    /** 처음 한 번: 서버 주소 입력. */
    private void showSetup(String current) {
        if (web != null) {
            web.destroy();
            web = null;
        }
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(24), dp(40), dp(24), dp(24));

        TextView title = new TextView(this);
        title.setText("깨비 답방 메이트 📱");
        title.setTextSize(24);
        title.setTextColor(Color.parseColor("#111111"));
        box.addView(title);

        TextView help = new TextView(this);
        help.setText("내 깨비 서버 주소를 넣어 주세요.\n(Render 대시보드 맨 위에 보이는 https://… 주소예요)\n\n"
                + "앱에서는 네이버 댓글 창을 열면 AI 댓글이 입력칸에 자동으로 들어가요. "
                + "[등록]과 공감은 직접 눌러 주세요.");
        help.setTextSize(15);
        help.setTextColor(Color.parseColor("#555555"));
        help.setPadding(0, dp(12), 0, dp(16));
        box.addView(help);

        final EditText input = new EditText(this);
        input.setText(current);
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        box.addView(input);

        Button ok = new Button(this);
        ok.setText("저장하고 열기");
        ok.setOnClickListener(v -> {
            String u = normalize(input.getText().toString());
            if (u == null) {
                Toast.makeText(this, "주소를 확인해 주세요 (예: https://kkaebi-blog-mate.onrender.com)", Toast.LENGTH_LONG).show();
                return;
            }
            prefs().edit().putString(KEY_SERVER, u).apply();
            showWeb(u);
        });
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(16);
        box.addView(ok, lp);

        ScrollView sv = new ScrollView(this);
        sv.addView(box);
        setContentView(sv);
    }

    /** 주소 다듬기: 앞뒤 공백·끝의 / 제거, https:// 없으면 붙임. 이상하면 null. */
    static String normalize(String raw) {
        String u = raw == null ? "" : raw.trim();
        if (u.isEmpty()) return null;
        if (!u.contains("://")) u = "https://" + u;
        while (u.endsWith("/")) u = u.substring(0, u.length() - 1);
        Uri p = Uri.parse(u);
        String host = p.getHost();
        if (host == null || host.isEmpty() || !host.contains(".")) return null;
        if (!"https".equals(p.getScheme())) return null; // 비밀번호가 오가므로 https 만
        return p.getScheme() + "://" + host + (p.getPort() > 0 ? ":" + p.getPort() : "");
    }

    private boolean sameOrigin(Uri u) {
        return base != null && base.getScheme().equals(u.getScheme()) && base.getHost().equalsIgnoreCase(u.getHost())
                && base.getPort() == u.getPort();
    }

    static boolean isNaver(Uri u) {
        String s = u.getScheme(), h = u.getHost();
        if (h == null || !("https".equals(s) || "http".equals(s))) return false;
        h = h.toLowerCase();
        return h.equals("naver.com") || h.endsWith(".naver.com") || h.equals("naver.me");
    }

    private void showWeb(String server) {
        base = Uri.parse(server);
        web = new WebView(this);
        WebSettings ws = web.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setSupportMultipleWindows(false); // target=_blank 도 같은 화면 → 아래에서 네이버 화면으로 보냄
        ws.setAllowFileAccess(false);
        ws.setAllowContentAccess(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        // 앱 기능(네이버 화면 열기 등). 이 화면은 내 서버 주소만 열기 때문에(아래) 다른 사이트는 쓸 수 없다.
        web.addJavascriptInterface(new Bridge(), "KkaebiApp");
        web.setWebChromeClient(new WebChromeClient()); // alert/confirm 창
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (sameOrigin(u)) return false;
                openOutside(u, null);
                return true;
            }
        });
        setContentView(web);
        web.loadUrl(server + "/");
    }

    /** 서버 밖 주소: 네이버면 앱 안 네이버 화면, 그 밖은 휴대폰 브라우저. */
    void openOutside(Uri u, String text) {
        if (isNaver(u)) {
            Intent i = new Intent(this, NaverActivity.class);
            i.putExtra(NaverActivity.EXTRA_URL, u.toString());
            if (text != null) i.putExtra(NaverActivity.EXTRA_TEXT, text);
            startActivity(i);
            return;
        }
        String s = u.getScheme();
        if ("https".equals(s) || "http".equals(s)) {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, u));
            } catch (Exception ignored) {
            }
        }
    }

    void copy(String text) {
        ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
        if (cm != null && text != null) cm.setPrimaryClip(ClipData.newPlainText("깨비 댓글", text));
    }

    /** 서버 화면(page.py)에서 부르는 앱 기능. */
    class Bridge {
        @JavascriptInterface
        public String version() {
            return BuildConfig.VERSION_NAME;
        }

        @JavascriptInterface
        public void openNaver(String url, String text) {
            final Uri u = Uri.parse(url == null ? "" : url);
            if (!isNaver(u)) return;
            runOnUiThread(() -> {
                copy(text); // 혹시 입력칸에 못 넣으면 붙여넣기라도 할 수 있게
                openOutside(u, text);
            });
        }

        @JavascriptInterface
        public void copyText(String text) {
            runOnUiThread(() -> copy(text));
        }

        @JavascriptInterface
        public void changeServer() {
            runOnUiThread(() -> showSetup(base != null ? base.toString() : DEFAULT_SERVER));
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) {
            web.onResume();
            // 네이버 화면에서 돌아오면 바로 등록 확인 + 새로 고침
            web.evaluateJavascript("window.kkResume && window.kkResume()", null);
        }
    }

    @Override
    protected void onPause() {
        if (web != null) web.onPause();
        CookieManager.getInstance().flush();
        super.onPause();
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
    protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }
}

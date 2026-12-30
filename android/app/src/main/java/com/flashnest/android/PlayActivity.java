package com.flashnest.android;

import android.app.Activity;
import android.content.pm.ActivityInfo;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.File;
import java.io.FileInputStream;

/** 本地游戏播放页：全屏 WebView 加载 127.0.0.1 的本地播放页（Ruffle / H5 镜像）。重点做屏幕适配。 */
public class PlayActivity extends Activity {
    public static final String EXTRA_ID = "id";

    private WebView web;
    private View topBar;
    private boolean landscape = false;
    private Runnable hideBarRunnable;
    private int currentOrientation = -1;
    private final android.os.Handler uiHandler = new android.os.Handler(android.os.Looper.getMainLooper());

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                | WindowManager.LayoutParams.FLAG_FULLSCREEN);

        final String id = getIntent().getStringExtra(EXTRA_ID);
        final GameStore store = new GameStore(this);
        final Game game = store.get(id);
        if (game == null) {
            finish();
            return;
        }
        store.touch(game);

        // 根据已保存的舞台尺寸先定一个初始方向（SWF 有尺寸；H5 加载后再自动校正）
        if (game.width > 0 && game.height > 0) {
            applyOrientation(game.width >= game.height);
        }

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFF0B100E);

        web = new WebView(this);
        web.setBackgroundColor(0xFF0B100E);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setSupportZoom(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        }
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                // H5 镜像里若还有写死绝对地址的请求（比如 https://flash.7k7k.com/.../a.js），
                // 用同一 URL 目录结构在本地镜像里找同名文件，离线也能拿到。
                try {
                    if (game.kind != null && game.kind.equals("h5")) {
                        String url = request.getUrl().toString();
                        if (url.startsWith("https://") || url.startsWith("http://")) {
                            String host = request.getUrl().getHost();
                            if (host != null && !host.equals("127.0.0.1") && !host.equals("localhost")) {
                                String rel = NetCapture.mirrorPath(url);
                                if (rel != null && !rel.isEmpty() && !rel.contains("..")) {
                                    File f = store.file(id, "h5/" + rel);
                                    if (f != null && f.isFile()) {
                                        String mime = NetCapture.guessMime(url);
                                        FileInputStream in = new FileInputStream(f);
                                        return new WebResourceResponse(mime, mime.startsWith("text/") ? "utf-8" : null, in);
                                    }
                                }
                            }
                        }
                    }
                } catch (Exception ignored) {
                }
                return null;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                // H5 游戏：等 iframe 里的内容画出来，读它的画布/文档尺寸来自动定横竖屏
                if (game.kind != null && game.kind.equals("h5")) {
                    readH5Dims();
                }
            }
        });
        web.addJavascriptInterface(new Object() {
            @android.webkit.JavascriptInterface
            public void setOrientation(int w, int h) {
                android.util.Log.d("FNDims", "bridge w=" + w + " h=" + h);
                if (w > 40 && h > 40) {
                    runOnUiThread(new Runnable() {
                        public void run() {
                            applyOrientation(w >= h);
                        }
                    });
                }
            }
        }, "FlashNest");
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                try {
                    if (cm != null && cm.message() != null) {
                        android.util.Log.d("FNConsole", cm.message());
                    }
                } catch (Exception ignored) {}
                return true;
            }
        });

        root.addView(web, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        // 顶部自适应工具条（触摸页面任意处显示，几秒后自动隐藏）
        topBar = buildTopBar();
        root.addView(topBar, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP));

        // 右上角常驻小圆钮：点它把工具条拉出来（游戏区域占满，避免误触）
        TextView pill = new TextView(this);
        pill.setText("≡");
        pill.setTextColor(Color.WHITE);
        pill.setTextSize(18);
        pill.setGravity(Gravity.CENTER);
        pill.setBackgroundColor(0x99111A16);
        pill.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                if (topBar.getVisibility() == View.VISIBLE) hideBar();
                else showBar();
            }
        });
        FrameLayout.LayoutParams plp = new FrameLayout.LayoutParams(dp(42), dp(42), Gravity.END | Gravity.TOP);
        plp.topMargin = dp(8);
        plp.rightMargin = dp(8);
        root.addView(pill, plp);

        setContentView(root);
        applyImmersive();

        new Thread(new Runnable() {
            public void run() {
                try {
                    final int port = LocalServer.get(PlayActivity.this).ensureStarted();
                    runOnUiThread(new Runnable() {
                        public void run() {
                            if (!isFinishing()) {
                                web.loadUrl("http://127.0.0.1:" + port + "/p/" + GameStore.safeId(id));
                            }
                        }
                    });
                } catch (final Exception e) {
                    runOnUiThread(new Runnable() {
                        public void run() {
                            finish();
                        }
                    });
                }
            }
        }).start();
    }

    private int dp(float v) {
        return Math.round(getResources().getDisplayMetrics().density * v);
    }

    private View buildTopBar() {
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(dp(8), dp(8), dp(8), dp(8));
        bar.setBackgroundColor(0xCC111A16);

        bar.addView(barBtn("← 返回", new View.OnClickListener() {
            public void onClick(View v) {
                finish();
            }
        }));
        bar.addView(barBtn("旋转", new View.OnClickListener() {
            public void onClick(View v) {
                applyOrientation(!landscape);
                showBar();
            }
        }));
        bar.addView(barBtn("适应屏幕", new View.OnClickListener() {
            public void onClick(View v) {
                resetZoom();
                showBar();
            }
        }));
        bar.addView(barBtn("隐藏", new View.OnClickListener() {
            public void onClick(View v) {
                hideBar();
            }
        }));

        return bar;
    }

    private TextView barBtn(String text, View.OnClickListener listener) {
        TextView t = new TextView(this);
        t.setText(text);
        t.setTextColor(Color.WHITE);
        t.setTextSize(13);
        t.setGravity(Gravity.CENTER);
        t.setPadding(dp(12), dp(8), dp(12), dp(8));
        t.setBackgroundColor(0xFF2F6FE0);
        t.setOnClickListener(listener);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.setMargins(dp(4), 0, dp(4), 0);
        t.setLayoutParams(lp);
        return t;
    }

    private void applyOrientation(boolean toLandscape) {
        landscape = toLandscape;
        int ori = toLandscape
                ? (Build.VERSION.SDK_INT >= 18 ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE : ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE)
                : (Build.VERSION.SDK_INT >= 18 ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT : ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
        if (currentOrientation == ori) return;
        currentOrientation = ori;
        try {
            setRequestedOrientation(ori);
        } catch (Exception ignored) {
        }
    }

    /** 读取 H5 游戏画布 / 文档尺寸，自动定横竖屏。 */
    private void readH5Dims() {
        web.evaluateJavascript(
                "(function(){try{var f=document.getElementById('f');if(!f)return '0';" +
                        "var d=f.contentDocument;var body=d.body||d.documentElement;" +
                        "var w=body?body.scrollWidth:0,h=body?body.scrollHeight:0;" +
                        "var cv=d.querySelector('canvas');if(cv&&cv.width>0&&cv.height>0){w=cv.width;h=cv.height;}" +
                        "if(w>0&&h>0){window.__g=w+','+h;}return 'done';}catch(e){return '0';}})()",
                new ValueCallback<String>() {
                    public void onReceiveValue(String value) {
                        web.evaluateJavascript("(function(){var g=window.__g;return g||'0';})()",
                                new ValueCallback<String>() {
                                    public void onReceiveValue(String v) {
                                        parseAndOrient(v);
                                    }
                                });
                    }
                });
    }

    private void parseAndOrient(String v) {
        if (v == null) return;
        String s = v.replace("\"", "");
        int comma = s.indexOf(',');
        if (comma <= 0) return;
        try {
            int w = Integer.parseInt(s.substring(0, comma).trim());
            int h = Integer.parseInt(s.substring(comma + 1).trim());
            if (w > 40 && h > 40) {
                applyOrientation(w >= h);
            }
        } catch (Exception ignored) {
        }
    }

    private void showBar() {
        if (topBar != null) topBar.setVisibility(View.VISIBLE);
        uiHandler.removeCallbacks(hideBarRunnable);
        hideBarRunnable = new Runnable() {
            public void run() {
                if (topBar != null) topBar.setVisibility(View.GONE);
            }
        };
        uiHandler.postDelayed(hideBarRunnable, 2600);
    }

    private void hideBar() {
        if (topBar != null) topBar.setVisibility(View.GONE);
        if (hideBarRunnable != null) uiHandler.removeCallbacks(hideBarRunnable);
    }

    private void resetZoom() {
        web.evaluateJavascript("(function(){document.body.style.zoom='1';return true;})()", null);
    }

    private void applyImmersive() {
        try {
            View decor = getWindow().getDecorView();
            decor.setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) applyImmersive();
    }

    @Override
    protected void onResume() {
        super.onResume();
        applyImmersive();
        if (web != null) web.onResume();
        showBar();
    }

    @Override
    protected void onPause() {
        if (web != null) web.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        try {
            if (web != null) {
                web.stopLoading();
                web.destroy();
                web = null;
            }
        } catch (Exception ignored) {
        }
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        finish();
    }
}

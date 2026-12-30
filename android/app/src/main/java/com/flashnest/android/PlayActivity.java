package com.flashnest.android;

import android.app.Activity;
import android.content.pm.ActivityInfo;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.File;
import java.io.FileInputStream;
import android.widget.FrameLayout;

/** 本地游戏播放页：全屏 WebView 加载 127.0.0.1 的本地播放页（Ruffle / H5 镜像）。 */
public class PlayActivity extends Activity {
    public static final String EXTRA_ID = "id";

    private WebView web;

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

        if (game.width > 0 && game.height > 0) {
            if (game.width >= game.height) {
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
            } else {
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT);
            }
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
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        // 本地服务（127.0.0.1）是 http，页面内也可能引用 http 资源：放开混合内容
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
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                return true;
            }
        });
        root.addView(web, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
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

    private void applyImmersive() {
        try {
            View decor = getWindow().getDecorView();
            int flags = View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
            decor.setSystemUiVisibility(flags);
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

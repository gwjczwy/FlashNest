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

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.util.HashMap;
import java.util.Map;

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

        NetRecord.init(this);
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
                try {
                    if (game.kind == null || !game.kind.equals("h5")) return null;
                    String url = request.getUrl().toString();
                    if (!url.startsWith("https://") && !url.startsWith("http://")) return null;
                    String host = request.getUrl().getHost();
                    if (host == null || host.equals("127.0.0.1") || host.equals("localhost")) return null;
                    String path = request.getUrl().getPath() == null ? "" : request.getUrl().getPath();

                    // 平台 API / 上报 / 登录 / 存档接口：本地假应答，避免外壳因网络错误卡住或黑屏。
                    // 跨域请求（游戏在 sxiao.4399.com，API 在 h.api.4399.com）会先发 OPTIONS 预检，
                    // 必须回 200 并带 CORS 头，真正的 GET/POST 也要带 Access-Control-Allow-Origin 才不报 CORS。
                    if (isPlatformApi(host, path)) {
                        // 优先回放录制到的真实响应（框架流量离线回放）
                        String method = request.getMethod();
                        if (method == null || !method.equalsIgnoreCase("OPTIONS")) {
                            WebResourceResponse rec = NetRecord.replay(url, request.getRequestHeaders());
                            if (rec != null) {
                                android.util.Log.d("FNAPI", "replay " + url);
                                return rec;
                            }
                        }
                        android.util.Log.d("FNAPI", "mock " + request.getMethod() + " " + url + " host=" + host + " path=" + path);
                        // 外壳的请求带凭据（withCredentials），CORS 不允许回 '*'，要回映具体来源
                        String origin = "*";
                        Map<String, String> headers = new HashMap<String, String>();
                        try {
                            java.util.Map<String, String> reqHeaders = request.getRequestHeaders();
                            String oh = reqHeaders.get("Origin");
                            if (oh != null && !oh.isEmpty()) origin = oh;
                            // 预检会带 Access-Control-Request-Headers，直接把它原样回映，外壳发什么头就允许什么头
                            String reqH = reqHeaders.get("Access-Control-Request-Headers");
                            if (reqH != null && !reqH.isEmpty()) {
                                headers.put("Access-Control-Allow-Headers", reqH);
                            }
                        } catch (Exception ignored) {}
                        headers.put("Access-Control-Allow-Origin", origin);
                        if (!headers.containsKey("Access-Control-Allow-Headers")) {
                            headers.put("Access-Control-Allow-Headers", "*");
                        }
                        headers.put("Access-Control-Allow-Methods", "GET,POST,OPTIONS,PUT,DELETE");
                        headers.put("Access-Control-Allow-Credentials", "true");
                        if (method != null && method.equalsIgnoreCase("OPTIONS")) {
                            return new WebResourceResponse("text/plain", "utf-8", 200, "OK", headers,
                                    new ByteArrayInputStream(new byte[0]));
                        }
                        String data = apiMockResponse(host, path);
                        String ct = path.endsWith(".js") ? "application/javascript" : "application/json";
                        return new WebResourceResponse(ct, "utf-8", 200, "OK", headers,
                                new ByteArrayInputStream(data.getBytes("UTF-8")));
                    }

                    // 资源：先在本机镜像里找（镜像里覆盖了原站的 URL 目录结构）
                    String rel = NetCapture.mirrorPath(url);
                    if (rel != null && !rel.isEmpty() && !rel.contains("..")) {
                        File f = store.file(id, "h5/" + rel);
                        if (f != null && f.isFile()) {
                            String mime = NetCapture.guessMime(url);
                            if (mime.startsWith("text/html")) {
                                // 注入 window.Game 让 H5MINI 外壳拿到 gameId/游戏信息（外壳会读 window.Game.getGameInfo()）
                                byte[] bytes = GameStore.readBytes(new FileInputStream(f));
                                String html = new String(bytes, "UTF-8");
                                String injected = injectGameGlobal(html);
                                return new WebResourceResponse("text/html", "utf-8",
                                        new ByteArrayInputStream(injected.getBytes("UTF-8")));
                            }
                            FileInputStream in = new FileInputStream(f);
                            String enc = mime.startsWith("text/") ? "utf-8" : null;
                            return new WebResourceResponse(mime, enc, in);
                        }
                    }
                    // 平台域名下的资源没镜像到：返回空内容，避免整页崩掉
                    if (isSiteHost(host)) {
                        String mime = NetCapture.guessMime(url);
                        return new WebResourceResponse(mime, mime.startsWith("text/") ? "utf-8" : null,
                                new ByteArrayInputStream(new byte[0]));
                    }
                } catch (Exception ignored) {
                }
                return null;
            }

            private boolean isPlatformApi(String host, String path) {
                String h = host == null ? "" : host.toLowerCase(java.util.Locale.ROOT);
                String p = path == null ? "" : path.toLowerCase(java.util.Locale.ROOT);
                if (h.contains("h.api.4399.com")) return true;
                if (h.contains("api.h5wan.4399sj.com")) return true;
                if (h.contains("save.api.4399.com")) return true;
                if (h.contains("stat.api.4399.com")) return true;
                if (h.contains("gprp.4399.com")) return true;
                if (h.equals("pl.4399.com")) return true;
                if (h.equals("my.4399.com")) return true;
                if (h.endsWith(".pl.4399.com")) return true;
                if (h.endsWith(".my.4399.com")) return true;
                if (h.contains("my.4399.com") && p.startsWith("/fapi/")) return true;
                if (p.startsWith("/intermodal/")) return true;
                if (p.startsWith("/usercenter/")) return true;
                if (p.startsWith("/html5/config/")) return true;
                if (p.startsWith("/user_id/")) return true;
                return false;
            }

            private boolean isSiteHost(String host) {
                String h = host == null ? "" : host.toLowerCase(java.util.Locale.ROOT);
                // 只对已在本地镜像里的站点域兜底空内容；www 主站/未镜像的不拦，交给原网络
                return h.endsWith("h5wan.4399sj.com") || h.endsWith(".4399sj.com")
                        || h.endsWith("7k7k.com") || h.endsWith("7k7kimg.cn")
                        || h.endsWith("7k7kjs.cn") || h.equals("flash.7k7k.com") || h.equals("qike.7k7k.com")
                        || h.endsWith(".4399api.com") || h.equals("sxiao.4399.com");
            }

            private String apiMockResponse(String host, String path) {
                String p = path == null ? "" : path;
                if (p.contains("intermodal/user/mini2") || p.contains("/mini2")
                        || p.contains("user_id/") || p.contains("/user/")) {
                    // H5MINI 外壳 /intermodal/user/mini2 期望：code=10000/10005, extra.loginRealNameLevel, data.user
                    String gid = "0";
                    if (game.pageUrl != null) {
                        java.util.regex.Matcher gm = java.util.regex.Pattern.compile("(\\d+)\\.").matcher(game.pageUrl);
                        if (gm.find()) gid = gm.group(1);
                    }
                                        return "{\"code\":10000,\"extra\":{\"loginRealNameLevel\":0,\"regRealNameLevel\":0},\"data\":{\"user\":{\"userId\":\"0\",\"userName\":\"本地用户\",\"displayName\":\"本地用户\",\"accessToken\":\"local\",\"sign\":\"\",\"userInfo4399H5\":\"\",\"cert\":1,\"type\":\"0\"},\"game\":{\"gameId\":\"" + gid + "\",\"mainId\":\"" + gid + "\"},\"share\":{\"icon\":\"about:blank\",\"description\":\"本地游戏\"},\"loginUrl\":\"\",\"wapLoginUrl\":\"\",\"archive\":null,\"appGuide\":[]}}";
            }
                // 统计/日志类是 .js 脚本（jsonp），浏览器会当 JS 执行，必须返回空脚本而不是 JSON
                if (path.endsWith(".js")) {
                    return ";/* flashnest mock */";
                }
                // 其余一律成功：给一个带通用字段的默认对象，外壳读到 code/data.status/extra 等不会崩
                return "{\"code\":0,\"msg\":\"ok\",\"extra\":{\"loginRealNameLevel\":0,\"regRealNameLevel\":0},\"data\":{\"status\":0,\"user\":{\"userId\":\"0\",\"userName\":\"本地用户\",\"displayName\":\"本地用户\",\"accessToken\":\"local\",\"sign\":\"\",\"userInfo4399H5\":\"\",\"cert\":1,\"type\":\"0\"},\"game\":{\"gameId\":\"0\",\"mainId\":\"0\"},\"share\":{\"icon\":\"about:blank\",\"description\":\"本地游戏\"}}}";
            }

            private String injectGameGlobal(String html) {
                String gameId = "0";
                String gameName = game.title != null ? game.title : "";
                String gameIcon = "";
                String gameLink = "";
                if (game.pageUrl != null) {
                    java.util.regex.Matcher m = java.util.regex.Pattern.compile("(\\d+)\\.").matcher(game.pageUrl);
                    if (m.find()) gameId = m.group(1);
                    gameLink = game.pageUrl;
                }
                if (gameName == null || gameName.isEmpty()) gameName = "本地游戏";
String script = "<script>window.Game=window.Game||{};window.Game.getGameInfo=function(){return JSON.stringify({game_id:\"" + escJs(gameId) + "\",main_id:\"" + escJs(gameId) + "\",title:\"" + escJs(gameName) + "\",mainId:\"" + escJs(gameId) + "\",icon:\"" + escJs(gameIcon) + "\",link:\"" + escJs(gameLink) + "\"});};window.Game.isCollectGame=function(){return false;};</script>";
                int idx = html.indexOf("<head");
                if (idx >= 0) {
                    int end = html.indexOf('>', idx);
                    if (end >= 0) return html.substring(0, end + 1) + script + html.substring(end + 1);
                }
                return script + html;
            }

            private String escJs(String s) {
                if (s == null) return "";
                return s.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n").replace("<", "\\u003c");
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

package com.flashnest.android;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.Menu;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.AdapterView;
import android.widget.ArrayAdapter;
import android.widget.BaseAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;
import org.json.JSONTokener;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/** 主界面：本地游戏 / 在线（4399、7k7k）/ 设置。 */
public class MainActivity extends Activity {
    private static final int TAB_LOCAL = 0;
    private static final int TAB_ONLINE = 1;
    private static final int TAB_SETTINGS = 2;
    private static final String HOME_4399 = "https://www.4399.com/";
    private static final String HOME_7K7K = "https://www.7k7k.com/";
    private static final String UA_MOBILE_DEFAULT = null;

    private GameStore store;
    private FrameLayout content;
    private LinearLayout navBar;
    private final TextView[] navBtns = new TextView[3];
    private int tab = TAB_LOCAL;

    // 本地页
    private ListView listView;
    private TextView emptyView;
    private ArrayList<Game> games = new ArrayList<>();
    private GameAdapter adapter;
    private TextView localHead;

    // 在线页
    private WebView web;
    private EditText addrBar;
    private Button saveBtn;
    private FrameLayout onlineRoot;

    private SharedPreferences prefs;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences("flashnest", MODE_PRIVATE);
        store = new GameStore(this);
        NetCapture.init(this);
        buildUi();
        switchTab(TAB_LOCAL);
    }

    // ------------------------------------------------------------------
    // UI 构建
    // ------------------------------------------------------------------
    private int dp(float v) {
        return Math.round(getResources().getDisplayMetrics().density * v);
    }

    private void buildUi() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(0xFF0B100E);

        content = new FrameLayout(this);
        root.addView(content, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));

        navBar = new LinearLayout(this);
        navBar.setOrientation(LinearLayout.HORIZONTAL);
        navBar.setBackgroundColor(0xFF111A16);
        String[] labels = {"本地游戏", "在线站点", "设置"};
        for (int i = 0; i < 3; i++) {
            final int idx = i;
            TextView tv = new TextView(this);
            tv.setText(labels[i]);
            tv.setTextSize(14);
            tv.setGravity(Gravity.CENTER);
            tv.setPadding(0, dp(12), 0, dp(12));
            tv.setTextColor(0xFF8FA69A);
            tv.setOnClickListener(new View.OnClickListener() {
                public void onClick(View v) {
                    switchTab(idx);
                }
            });
            navBtns[i] = tv;
            navBar.addView(tv, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        }
        root.addView(navBar, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        setContentView(root);
    }

    private void switchTab(int idx) {
        tab = idx;
        for (int i = 0; i < 3; i++) navBtns[i].setTextColor(i == idx ? 0xFF4C9BFF : 0xFF8FA69A);
        content.removeAllViews();
        if (idx == TAB_LOCAL) {
            content.addView(buildLocalPage(), new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
            refreshLocal();
        } else if (idx == TAB_ONLINE) {
            if (onlineRoot == null) onlineRoot = buildOnlinePage();
            content.addView(onlineRoot, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        } else {
            content.addView(buildSettingsPage(), new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        }
    }

    // ------------------------------------------------------------------
    // 本地游戏页
    // ------------------------------------------------------------------
    private View buildLocalPage() {
        LinearLayout page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setBackgroundColor(0xFF0B100E);

        localHead = new TextView(this);
        localHead.setText("已经收进本地的游戏，断网也能直接玩。点卡片开始游戏，长按可以重命名或删除。");
        localHead.setTextColor(0xFF8FA69A);
        localHead.setTextSize(12.5f);
        localHead.setPadding(dp(16), dp(12), dp(16), dp(8));
        page.addView(localHead);

        FrameLayout listWrap = new FrameLayout(this);
        listView = new ListView(this);
        listView.setDivider(null);
        listView.setDividerHeight(0);
        listView.setBackgroundColor(0xFF0B100E);
        adapter = new GameAdapter();
        listView.setAdapter(adapter);
        listView.setOnItemClickListener(new AdapterView.OnItemClickListener() {
            public void onItemClick(AdapterView<?> parent, View view, int position, long id) {
                Game g = games.get(position);
                Intent it = new Intent(MainActivity.this, PlayActivity.class);
                it.putExtra(PlayActivity.EXTRA_ID, g.id);
                startActivity(it);
            }
        });
        listView.setOnItemLongClickListener(new AdapterView.OnItemLongClickListener() {
            public boolean onItemLongClick(AdapterView<?> parent, View view, int position, long id) {
                showGameMenu(games.get(position));
                return true;
            }
        });
        listWrap.addView(listView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        emptyView = new TextView(this);
        emptyView.setText("本地还没有游戏。\n到「在线站点」打开 4399 或 7k7k，点进任意一个 Flash 小游戏，右上角点「保存到本地」就能收进来。");
        emptyView.setTextColor(0xFF8FA69A);
        emptyView.setTextSize(14);
        emptyView.setGravity(Gravity.CENTER);
        emptyView.setPadding(dp(28), dp(60), dp(28), dp(28));
        listWrap.addView(emptyView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        page.addView(listWrap, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        return page;
    }

    private void refreshLocal() {
        games = new ArrayList<>(store.list());
        if (adapter != null) adapter.notifyDataSetChanged();
        if (emptyView != null) emptyView.setVisibility(games.isEmpty() ? View.VISIBLE : View.GONE);
        if (listView != null) listView.setVisibility(games.isEmpty() ? View.GONE : View.VISIBLE);
    }

    private void showGameMenu(final Game g) {
        final String[] items = {"重命名", "删除"};
        new AlertDialog.Builder(this)
                .setTitle(g.title)
                .setItems(items, new DialogInterface.OnClickListener() {
                    public void onClick(DialogInterface d, int which) {
                        if (which == 0) renameGame(g);
                        else confirmDelete(g);
                    }
                })
                .show();
    }

    private void renameGame(final Game g) {
        final EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_TEXT);
        input.setText(g.title);
        new AlertDialog.Builder(this)
                .setTitle("重命名")
                .setView(input)
                .setPositiveButton("确定", new DialogInterface.OnClickListener() {
                    public void onClick(DialogInterface d, int which) {
                        String t = input.getText().toString().trim();
                        if (!t.isEmpty()) {
                            g.title = t;
                            store.save(g);
                            refreshLocal();
                        }
                    }
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private void confirmDelete(final Game g) {
        new AlertDialog.Builder(this)
                .setTitle("删除游戏")
                .setMessage("要删除「" + g.title + "」吗？本地保存的文件会一起删掉。")
                .setPositiveButton("删除", new DialogInterface.OnClickListener() {
                    public void onClick(DialogInterface d, int which) {
                        store.delete(g.id);
                        refreshLocal();
                    }
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private class GameAdapter extends BaseAdapter {
        public int getCount() {
            return games.size();
        }

        public Object getItem(int i) {
            return games.get(i);
        }

        public long getItemId(int i) {
            return i;
        }

        public View getView(int i, View convertView, ViewGroup parent) {
            LinearLayout row;
            if (convertView instanceof LinearLayout) {
                row = (LinearLayout) convertView;
            } else {
                row = new LinearLayout(MainActivity.this);
                row.setOrientation(LinearLayout.VERTICAL);
                row.setPadding(dp(16), dp(12), dp(16), dp(12));
                row.setBackgroundColor(0xFF0B100E);
                row.setClickable(true);
            }
            TextView title = new TextView(MainActivity.this);
            Game g = games.get(i);
            title.setText(g.title);
            title.setTextColor(0xFFE9F2EC);
            title.setTextSize(15.5f);
            String meta = (g.kind.equals("h5") ? "H5" : "SWF") + " · " + (g.site == null || g.site.isEmpty() ? "本地" : g.site)
                    + " · " + formatSize(g.size);
            TextView sub = new TextView(MainActivity.this);
            sub.setText(meta);
            sub.setTextColor(0xFF7E9488);
            sub.setTextSize(12);
            row.removeAllViews();
            row.addView(title);
            row.addView(sub);
            return row;
        }
    }

    private static String formatSize(long bytes) {
        if (bytes <= 0) return "0 KB";
        if (bytes < 1024 * 1024) return (bytes / 1024) + " KB";
        return String.format(Locale.ROOT, "%.1f MB", bytes / 1024.0 / 1024.0);
    }

    // ------------------------------------------------------------------
    // 在线页
    // ------------------------------------------------------------------
    private FrameLayout buildOnlinePage() {
        FrameLayout frame = new FrameLayout(this);
        frame.setBackgroundColor(0xFF0B100E);

        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);

        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setBackgroundColor(0xFF111A16);
        bar.setPadding(dp(6), dp(6), dp(6), dp(6));

        Button back = new Button(this);
        back.setText("←");
        back.setBackgroundColor(0xFF1B2A22);
        back.setTextColor(0xFFE9F2EC);
        back.setMinWidth(dp(44));
        back.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                if (web != null && web.canGoBack()) web.goBack();
            }
        });
        bar.addView(back, new LinearLayout.LayoutParams(dp(44), dp(36)));

        addrBar = new EditText(this);
        addrBar.setSingleLine(true);
        addrBar.setHint("输入网址，或直接逛 4399 / 7k7k");
        addrBar.setTextSize(13);
        addrBar.setTextColor(0xFFE9F2EC);
        addrBar.setHintTextColor(0xFF6D8077);
        addrBar.setBackgroundColor(0xFF0B100E);
        addrBar.setPadding(dp(8), 0, dp(8), 0);
        addrBar.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        addrBar.setOnKeyListener(new View.OnKeyListener() {
            public boolean onKey(View v, int keyCode, KeyEvent event) {
                if (event.getAction() == KeyEvent.ACTION_DOWN && keyCode == KeyEvent.KEYCODE_ENTER) {
                    navigateTo(addrBar.getText().toString().trim());
                    return true;
                }
                return false;
            }
        });
        LinearLayout.LayoutParams addrLp = new LinearLayout.LayoutParams(0, dp(36), 1f);
        addrLp.setMargins(dp(6), 0, dp(6), 0);
        bar.addView(addrBar, addrLp);

        Button go = new Button(this);
        go.setText("前往");
        go.setBackgroundColor(0xFF1B2A22);
        go.setTextColor(0xFFE9F2EC);
        go.setTextSize(12);
        go.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                navigateTo(addrBar.getText().toString().trim());
            }
        });
        bar.addView(go, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(36)));
        col.addView(bar, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        web = new WebView(this);
        web.setBackgroundColor(0xFF0B100E);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        s.setSupportMultipleWindows(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setUserAgentString(uaDesktop());
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
            CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);
        }
        CookieManager.getInstance().setAcceptCookie(true);
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (url == null) return false;
                if (!url.startsWith("http://") && !url.startsWith("https://")) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (Exception ignored) {}
                    return true;
                }
                return false;
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                try {
                    String url = request.getUrl().toString();
                    if (!url.startsWith("http://") && !url.startsWith("https://")) return null;
                    String method = request.getMethod();
                    if (method != null && !method.equalsIgnoreCase("GET")) return null;
                    String host = request.getUrl().getHost();
                    if (host == null || host.equals("127.0.0.1") || host.equals("localhost")) return null;
                    if (NetCapture.skipped(url, host)) return null;
                    NetCapture.Fetched f = NetCapture.fetch(url, request.getRequestHeaders());
                    if (f == null || f.data == null) return null;
                    return wrapResponse(f);
                } catch (Exception e) {
                    return null;
                }
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                NetCapture.startSession(url);
                if (addrBar != null && url != null) addrBar.setText(url);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (addrBar != null && url != null) addrBar.setText(url);
            }
        });
        col.addView(web, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));

        LinearLayout sites = new LinearLayout(this);
        sites.setOrientation(LinearLayout.HORIZONTAL);
        sites.setBackgroundColor(0xFF111A16);
        sites.setPadding(dp(6), dp(6), dp(6), dp(6));
        String[][] siteDefs = {{"4399 小游戏", HOME_4399}, {"7k7k 小游戏", HOME_7K7K}};
        for (String[] def : siteDefs) {
            final String url = def[1];
            Button b = new Button(this);
            b.setText(def[0]);
            b.setTextSize(13);
            b.setTextColor(0xFFE9F2EC);
            b.setBackgroundColor(0xFF1B2A22);
            b.setOnClickListener(new View.OnClickListener() {
                public void onClick(View v) {
                    navigateTo(url);
                }
            });
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, dp(40), 1f);
            lp.setMargins(dp(3), 0, dp(3), 0);
            sites.addView(b, lp);
        }
        col.addView(sites, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        frame.addView(col, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        saveBtn = new Button(this);
        saveBtn.setText("保存到本地");
        saveBtn.setTextSize(13);
        saveBtn.setTextColor(0xFFFFFFFF);
        saveBtn.setBackgroundColor(0xFF2F6FE0);
        saveBtn.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                doSave();
            }
        });
        FrameLayout.LayoutParams slp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT, dp(42));
        slp.gravity = Gravity.END | Gravity.BOTTOM;
        slp.setMargins(0, 0, dp(12), dp(72));
        frame.addView(saveBtn, slp);

        web.loadUrl(HOME_4399);
        return frame;
    }

    private String uaDesktop() {
        boolean mobile = prefs.getBoolean("ua_mobile", false);
        if (mobile) {
            return "Mozilla/5.0 (Linux; Android 10; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
        }
        return Saver.UA_DESKTOP;
    }

    private void navigateTo(String raw) {
        String url = raw == null ? "" : raw.trim();
        if (url.isEmpty()) return;
        if (!url.startsWith("http://") && !url.startsWith("https://")) url = "https://" + url;
        if (web != null) web.loadUrl(url);
    }

    private WebResourceResponse wrapResponse(NetCapture.Fetched f) {
        try {
            String mime = f.mime == null ? "" : f.mime;
            String charset = f.charset;
            int semi = mime.indexOf(';');
            if (semi >= 0) mime = mime.substring(0, semi);
            if (mime == null || mime.isEmpty()) mime = "application/octet-stream";
            String m = mime.toLowerCase(Locale.ROOT);
            boolean textual = m.startsWith("text/") || m.contains("javascript") || m.contains("json") || m.contains("xml");
            if (charset == null || charset.isEmpty()) {
                if (textual) charset = detectCharset(f.data);
                else charset = null;
            }
            if (!textual) return new WebResourceResponse(mime, null, new ByteArrayInputStream(f.data));
            if (charset == null || charset.isEmpty()) charset = "utf-8";
            return new WebResourceResponse(mime, charset, new ByteArrayInputStream(f.data));
        } catch (Exception e) {
            return null;
        }
    }

    /** 从 HTML/XML 头的 meta 标签里猜编码（4399 很多页面是 gb2312/gbk，猜成 utf-8 会乱码）。 */
    private static String detectCharset(byte[] data) {
        if (data == null || data.length == 0) return "utf-8";
        try {
            int n = Math.min(data.length, 4096);
            String head = new String(data, 0, n, "ISO-8859-1").toLowerCase(Locale.ROOT);
            java.util.regex.Matcher mm = java.util.regex.Pattern.compile("charset\\s*=\\s*[\"']?\\s*([a-z0-9_\\-]+)").matcher(head);
            if (mm.find()) {
                String cs = mm.group(1);
                if (cs.equals("gb2312") || cs.equals("gbk") || cs.equals("gb18030")) return "GBK";
                if (cs.equals("utf8") || cs.equals("utf-8")) return "utf-8";
                return cs;
            }
        } catch (Exception ignored) {
        }
        return "utf-8";
    }

    // ------------------------------------------------------------------
    // 保存到本地
    // ------------------------------------------------------------------
    private static final String EXTRACT_JS =
            "(function(){try{" +
            "var g=window,d=document;" +
            "var html=d.documentElement?d.documentElement.outerHTML:'';" +
            "function rx(re){var m=re.exec(html);return m?m[1]:'';}" +
            "var swf=[];var els=d.querySelectorAll('embed,object,param');" +
            "for(var i=0;i<els.length;i++){var el=els[i],v=el.getAttribute('src')||el.getAttribute('data')||'';" +
            "if(el.tagName==='PARAM'){var nm=(el.getAttribute('name')||'').toLowerCase();" +
            "if(nm==='movie'||nm==='src'||nm==='data')v=el.getAttribute('value')||'';else v='';}" +
            "if(v&&v.indexOf('.swf')>=0)swf.push(v);}" +
            "var gp='';try{if(typeof g._strGamePath!=='undefined')gp=String(g._strGamePath||'');}catch(e){}" +
            "if(!gp)gp=rx(/_strGamePath\\s*=\\s*[\"']([^\"']+)[\"']/);" +
            "var ws='';try{if(typeof g.webServer!=='undefined')ws=String(g.webServer||'');}catch(e){}" +
            "var gp7='';try{if(typeof g.gamePath!=='undefined'&&typeof g.gamePath==='string')gp7=g.gamePath;}catch(e){}" +
            "if(!gp7){var m7=/gamePath\\s*[:=]\\s*[\"']([^\"']+)[\"']/.exec(html);if(m7)gp7=m7[1];}" +
            "var gi=null;try{ if(g.gameInfo&&typeof g.gameInfo==='object') gi=g.gameInfo; }catch(e){}" +
            "if(gi&&gi.gamePath&&typeof gi.gamePath==='string'){ gp7=gi.gamePath; }" +
            "var gt='';try{ if(gi&&gi.gameType!==undefined) gt=String(gi.gameType); }catch(e){}" +
            "var gname='';try{ if(gi&&gi.gameName) gname=String(gi.gameName); }catch(e){}" +
            "var pic='';try{if(typeof g._strGamePic!=='undefined')pic=String(g._strGamePic||'');}catch(e){}" +
            "if(!pic&&gi&&gi.gamePic)pic=String(gi.gamePic||'');" +
            "if(!pic)pic=rx(/<meta[^>]+property=[\"']og:image[\"'][^>]+content=[\"']([^\"']+)[\"']/);" +
            "var h5=false;try{if(typeof g.isHTML5!=='undefined'&&String(g.isHTML5)==='1')h5=true;}catch(e){}" +
            "if(!h5&&/isHTML5\\s*=\\s*1/.test(html))h5=true;" +
            "return JSON.stringify({t:d.title||'',u:location.href||'',gp:gp,ws:ws,gp7:gp7,pic:pic,h5:h5,swf:swf,gt:gt,gn:gname});" +
            "}catch(e){return JSON.stringify({t:'',u:'',gp:'',ws:'',gp7:'',pic:'',h5:false,swf:[]});}})()";

    private void doSave() {
        if (web == null || web.getUrl() == null) return;
        if (saveBtn != null) {
            saveBtn.setEnabled(false);
            saveBtn.setText("解析中…");
        }
        final String webUrl = web.getUrl();
        final List<String> sniffed = NetCapture.sessionUrls();
        web.evaluateJavascript(EXTRACT_JS, new ValueCallback<String>() {
            public void onReceiveValue(String value) {
                final Saver.PageInfo info = new Saver.PageInfo();
                try {
                    Object parsed = new JSONTokener(value == null ? "\"\"" : value).nextValue();
                    String json = parsed instanceof String ? (String) parsed : String.valueOf(parsed);
                    JSONObject o = new JSONObject(json);
                    info.title = o.optString("t", "");
                    info.href = o.optString("u", webUrl);
                    info.gamePath = o.optString("gp", "");
                    info.webServer = o.optString("ws", "");
                    info.gamePath7k = o.optString("gp7", "");
                    info.cover = o.optString("pic", "");
                    info.isHTML5 = o.optBoolean("h5", false);
                    String gt = o.optString("gt", "");
                    // 7k7k 的 gameInfo.gameType：除 5（官网包装页）以外的都是 H5 包
                    if (gt != null && !gt.isEmpty() && !gt.equals("5")) info.isHTML5 = true;
                    String gn = o.optString("gn", "");
                    if (gn != null && !gn.trim().isEmpty() && (info.title == null || info.title.trim().isEmpty())) {
                        info.title = gn;
                    }
                    org.json.JSONArray arr = o.optJSONArray("swf");
                    if (arr != null) {
                        for (int i = 0; i < arr.length(); i++) {
                            String su = Saver.resolveUrl(arr.optString(i, ""), info.href);
                            if (!su.isEmpty()) info.swf.add(su);
                        }
                    }
                } catch (Exception e) {
                    info.href = webUrl;
                    info.title = "";
                }
                if (info.href == null || info.href.isEmpty()) info.href = webUrl;
                new Thread(new Runnable() {
                    public void run() {
                        try {
                            final Game g = Saver.saveFromInfo(store, info, sniffed);
                            runOnUiThread(new Runnable() {
                                public void run() {
                                    resetSaveBtn();
                                    toast("已保存到本地：" + g.title + "（" + (g.kind.equals("h5") ? "H5" : "SWF") + " 离线可玩）");
                                }
                            });
                        } catch (final Exception e) {
                            final String msg = e.getMessage() == null ? String.valueOf(e) : e.getMessage();
                            runOnUiThread(new Runnable() {
                                public void run() {
                                    resetSaveBtn();
                                    toast("没保存下来：" + msg);
                                }
                            });
                        }
                    }
                }).start();
            }
        });
    }

    private void resetSaveBtn() {
        if (saveBtn != null) {
            saveBtn.setEnabled(true);
            saveBtn.setText("保存到本地");
        }
    }

    private void toast(String msg) {
        Toast.makeText(this, msg, Toast.LENGTH_LONG).show();
    }

    // ------------------------------------------------------------------
    // 设置页
    // ------------------------------------------------------------------
    private View buildSettingsPage() {
        ScrollView sv = new ScrollView(this);
        sv.setBackgroundColor(0xFF0B100E);
        LinearLayout page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setPadding(dp(16), dp(16), dp(16), dp(16));

        TextView h = new TextView(this);
        h.setText("设置");
        h.setTextColor(0xFFE9F2EC);
        h.setTextSize(20);
        page.addView(h);

        TextView uaTitle = new TextView(this);
        uaTitle.setText("在线浏览使用「电脑版网页」");
        uaTitle.setTextColor(0xFFE9F2EC);
        uaTitle.setTextSize(15);
        uaTitle.setPadding(0, dp(16), 0, dp(4));
        page.addView(uaTitle);

        final TextView uaState = new TextView(this);
        uaState.setTextColor(0xFF8FA69A);
        uaState.setTextSize(12.5f);
        uaState.setText(prefs.getBoolean("ua_mobile", false) ? "当前：手机版网页（可能看不到 Flash 小游戏入口）" : "当前：电脑版网页（推荐，4399 的 Flash 游戏入口才显示）");
        page.addView(uaState);

        Button uaBtn = new Button(this);
        uaBtn.setText("切换浏览器标识");
        uaBtn.setBackgroundColor(0xFF1B2A22);
        uaBtn.setTextColor(0xFFE9F2EC);
        uaBtn.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                boolean m = !prefs.getBoolean("ua_mobile", false);
                prefs.edit().putBoolean("ua_mobile", m).apply();
                uaState.setText(m ? "当前：手机版网页" : "当前：电脑版网页");
                if (web != null) web.getSettings().setUserAgentString(uaMobile() ? "Mozilla/5.0 (Linux; Android 10; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36" : Saver.UA_DESKTOP);
            }
        });
        page.addView(uaBtn, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        TextView vkTitle = new TextView(this);
        vkTitle.setText("虚拟按键（方向键 + 自定义按键）");
        vkTitle.setTextColor(0xFFE9F2EC);
        vkTitle.setTextSize(15);
        vkTitle.setPadding(0, dp(20), 0, dp(4));
        page.addView(vkTitle);

        TextView vkTip = new TextView(this);
        vkTip.setText("进入任意游戏后：左下角是上下左右方向键；右下角是自定义按键；点右上角「按键」可以增删、改名、改键值（如 a、s、d、w、Space、Enter、Shift）；点右上角「静音」可以一键静音。\n\n自定义按键保存在本机，所有游戏通用。");
        vkTip.setTextColor(0xFF8FA69A);
        vkTip.setTextSize(12.5f);
        vkTip.setLineSpacing(dp(2), 1.1f);
        page.addView(vkTip);

        TextView aboutTitle = new TextView(this);
        aboutTitle.setText("关于");
        aboutTitle.setTextColor(0xFFE9F2EC);
        aboutTitle.setTextSize(15);
        aboutTitle.setPadding(0, dp(20), 0, dp(4));
        page.addView(aboutTitle);

        TextView about = new TextView(this);
        about.setText("FlashNest 安卓版 1.0.0\n用内置 Ruffle 内核离线运行 Flash 游戏；4399 / 7k7k 的游戏保存后断网也能玩。\n游戏和设置都保存在本机，卸载应用会一起清除。");
        about.setTextColor(0xFF8FA69A);
        about.setTextSize(12.5f);
        about.setLineSpacing(dp(2), 1.1f);
        page.addView(about);

        Button clearBtn = new Button(this);
        clearBtn.setText("清除在线页面缓存（不影响已保存的游戏）");
        clearBtn.setBackgroundColor(0xFF1B2A22);
        clearBtn.setTextColor(0xFFE9F2EC);
        clearBtn.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                try {
                    new File(getFilesDir(), "netcache").delete();
                    GameStore.deleteRec(new File(getFilesDir(), "netcache"));
                    if (web != null) web.clearCache(true);
                    toast("已清除在线页面缓存");
                } catch (Exception e) {
                    toast("清除失败：" + e.getMessage());
                }
            }
        });
        page.addView(clearBtn, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        sv.addView(page);
        return sv;
    }

    private boolean uaMobile() {
        return prefs.getBoolean("ua_mobile", false);
    }

    // ------------------------------------------------------------------
    @Override
    public void onBackPressed() {
        if (tab == TAB_ONLINE && web != null && web.canGoBack()) {
            web.goBack();
            return;
        }
        if (tab != TAB_LOCAL) {
            switchTab(TAB_LOCAL);
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (tab == TAB_LOCAL) refreshLocal();
    }

    @Override
    protected void onDestroy() {
        try {
            if (web != null) web.destroy();
        } catch (Exception ignored) {
        }
        super.onDestroy();
    }
}

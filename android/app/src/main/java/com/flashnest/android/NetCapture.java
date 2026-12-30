package com.flashnest.android;

import android.content.Context;
import android.webkit.CookieManager;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * 在线页面的「请求缓存」：shouldInterceptRequest 里把页面/游戏加载到的资源顺手存到本地，
 * 保存 H5 游戏时直接把这份缓存按 URL 目录结构搬进游戏目录，离线时用本地服务重放。
 * 同时记录 .swf 请求，供 Flash 游戏兜底取地址。
 */
public class NetCapture {
    private static final long MAX_SINGLE_BYTES = 60L * 1024 * 1024;
    private static final long MAX_SESSION_BYTES = 220L * 1024 * 1024;

    private static final String[] SKIP_HOSTS = {
            "datanexus", "umeng", "growingio", "thinkingdata", "gameanalytics", "appsflyer", "adjust",
            "doubleclick", "googlesyndication", "googletagmanager", "google-analytics", "scorecardresearch",
            "cpro.baidu", "pos.baidu", "hm.baidu", "mediav", "sdk.e.qq", "e.qq.com", "gdt.qq.com",
            "adx.qq", "adsmind", "ad.weixin", "advert", "adservice", "analytics", "tracker",
    };

    private static final class Entry {
        String url;
        String file;
        String mime;
        long size;
    }

    private static Context appCtx;
    private static File cacheDir;
    private static final Map<String, Entry> byKey = new LinkedHashMap<>();
    private static final List<String> sessionUrls = new ArrayList<>();
    private static long sessionBytes = 0;
    private static volatile String sessionPage = "";
    private static volatile boolean loaded = false;

    public static synchronized void init(Context ctx) {
        if (loaded) return;
        appCtx = ctx.getApplicationContext();
        cacheDir = new File(appCtx.getFilesDir(), "netcache");
        if (!cacheDir.exists()) cacheDir.mkdirs();
        loaded = true;
        // 读取索引（url <tab> key <tab> mime <tab> size 每行一条）
        File idx = new File(cacheDir, "index.tsv");
        if (idx.isFile()) {
            try {
                String text = GameStore.readText(idx);
                for (String line : text.split("\n")) {
                    String[] p = line.split("\t");
                    if (p.length >= 4) {
                        Entry e = new Entry();
                        e.url = p[0];
                        e.file = p[1];
                        e.mime = p[2];
                        try { e.size = Long.parseLong(p[3]); } catch (Exception ignored) {}
                        byKey.put(keyOf(e.url), e);
                    }
                }
            } catch (Exception ignored) {
            }
        }
    }

    /** 新开一个页面：清空当前会话的捕获列表（缓存文件仍保留，可复用）。 */
    public static synchronized void startSession(String pageUrl) {
        sessionPage = pageUrl == null ? "" : pageUrl;
        sessionUrls.clear();
        sessionBytes = 0;
    }

    public static String sessionPage() {
        return sessionPage;
    }

    /** 当前页面捕获到的资源 URL（按记录顺序）。 */
    public static synchronized List<String> sessionUrls() {
        return new ArrayList<>(sessionUrls);
    }

    public static synchronized byte[] bytesOf(String url) {
        Entry e = byKey.get(keyOf(url));
        if (e == null) return null;
        File f = new File(cacheDir, e.file);
        if (!f.isFile()) return null;
        try {
            FileInputStream in = new FileInputStream(f);
            try { return GameStore.readBytes(in); } finally { try { in.close(); } catch (Exception ignored) {} }
        } catch (Exception ex) {
            return null;
        }
    }

    public static String mimeOf(String url) {
        Entry e = byKey.get(keyOf(url));
        return e == null ? "" : e.mime;
    }

    public static synchronized boolean has(String url) {
        Entry e = byKey.get(keyOf(url));
        return e != null && new File(cacheDir, e.file).isFile();
    }

    private static String keyOf(String url) {
        try {
            MessageDigest md = MessageDigest.getInstance("MD5");
            byte[] d = md.digest(url.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (byte b : d) sb.append(String.format("%02x", b & 0xff));
            return sb.toString();
        } catch (Exception e) {
            return Integer.toHexString(url.hashCode());
        }
    }

    public static boolean skipped(String url, String host) {
        String h = host == null ? "" : host.toLowerCase(Locale.ROOT);
        for (String s : SKIP_HOSTS) {
            if (h.contains(s)) return true;
        }
        return false;
    }

    public static final class Fetched {
        public byte[] data;
        public String mime = "application/octet-stream";
        public String charset = "";
        public boolean fromCache = false;
    }

    /** 取一个资源：先看缓存，没有就联网取回并写缓存；失败返回 null。 */
    public static Fetched fetch(String url, Map<String, String> reqHeaders) {
        Fetched f = new Fetched();
        String key = keyOf(url);
        Entry cached = byKey.get(key);
        if (cached != null) {
            File cf = new File(cacheDir, cached.file);
            if (cf.isFile()) {
                try {
                    FileInputStream in = new FileInputStream(cf);
                    try {
                        f.data = GameStore.readBytes(in);
                    } finally {
                        try { in.close(); } catch (Exception ignored) {}
                    }
                    f.mime = cached.mime;
                    f.fromCache = true;
                    synchronized (NetCapture.class) {
                        if (!sessionUrls.contains(url)) sessionUrls.add(url);
                    }
                    return f;
                } catch (Exception ignored) {
                }
            }
        }
        HttpURLConnection conn = null;
        try {
            URL u = new URL(url);
            conn = (HttpURLConnection) u.openConnection();
            conn.setInstanceFollowRedirects(true);
            conn.setConnectTimeout(12000);
            conn.setReadTimeout(20000);
            conn.setRequestProperty("Accept-Encoding", "identity");
            if (reqHeaders != null) {
                for (Map.Entry<String, String> en : reqHeaders.entrySet()) {
                    String k = en.getKey();
                    if (k == null) continue;
                    if (k.equalsIgnoreCase("Accept-Encoding") || k.equalsIgnoreCase("Host")
                            || k.equalsIgnoreCase("Connection") || k.equalsIgnoreCase("Content-Length")) continue;
                    conn.setRequestProperty(k, en.getValue());
                }
            }
            if (conn.getRequestProperty("User-Agent") == null) conn.setRequestProperty("User-Agent", Saver.UA_DESKTOP);
            if (conn.getRequestProperty("Cookie") == null) {
                try {
                    String ck = CookieManager.getInstance().getCookie(url);
                    if (ck != null && !ck.isEmpty()) conn.setRequestProperty("Cookie", ck);
                } catch (Exception ignored) {
                }
            }
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) return null;
            String ct = conn.getContentType();
            if (ct == null) ct = "";
            f.mime = ct.isEmpty() ? guessMime(url) : ct;
            f.charset = charsetOf(ct);
            InputStream in = conn.getInputStream();
            try {
                byte[] data = readLimited(in, MAX_SINGLE_BYTES);
                if (data == null) return null;
                f.data = data;
            } finally {
                try { in.close(); } catch (Exception ignored) {}
            }
            // 写缓存（失败不影响返回）
            try {
                File out = new File(cacheDir, key + ".bin");
                GameStore.writeBytes(out, f.data);
                Entry e = new Entry();
                e.url = url;
                e.file = key + ".bin";
                e.mime = f.mime;
                e.size = f.data.length;
                synchronized (NetCapture.class) {
                    byKey.put(key, e);
                    if (!sessionUrls.contains(url) && sessionBytes + f.data.length <= MAX_SESSION_BYTES) {
                        sessionUrls.add(url);
                        sessionBytes += f.data.length;
                    }
                    saveIndex();
                }
            } catch (Exception ignored) {
            }
            return f;
        } catch (Exception ex) {
            return null;
        } finally {
            if (conn != null) {
                try { conn.disconnect(); } catch (Exception ignored) {}
            }
        }
    }

    private static void saveIndex() {
        try {
            StringBuilder sb = new StringBuilder();
            for (Entry e : byKey.values()) {
                sb.append(e.url).append('\t').append(e.file).append('\t').append(e.mime).append('\t').append(e.size).append('\n');
            }
            GameStore.writeText(new File(cacheDir, "index.tsv"), sb.toString());
        } catch (Exception ignored) {
        }
    }

    private static byte[] readLimited(InputStream in, long max) throws Exception {
        java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[32768];
        int n;
        long total = 0;
        while ((n = in.read(buf)) > 0) {
            total += n;
            if (total > max) return null;
            bo.write(buf, 0, n);
        }
        return bo.toByteArray();
    }

    private static String charsetOf(String contentType) {
        if (contentType == null) return "";
        String lower = contentType.toLowerCase(Locale.ROOT);
        int i = lower.indexOf("charset=");
        if (i < 0) return "";
        String cs = contentType.substring(i + 8).trim();
        int semi = cs.indexOf(';');
        if (semi >= 0) cs = cs.substring(0, semi);
        return cs.replace("\"", "").trim();
    }

    public static String guessMime(String url) {
        String n = url == null ? "" : url.toLowerCase(Locale.ROOT);
        int q = n.indexOf('?');
        if (q >= 0) n = n.substring(0, q);
        if (n.endsWith(".html") || n.endsWith(".htm")) return "text/html";
        if (n.endsWith(".js")) return "application/javascript";
        if (n.endsWith(".css")) return "text/css";
        if (n.endsWith(".json")) return "application/json";
        if (n.endsWith(".wasm")) return "application/wasm";
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".jpg") || n.endsWith(".jpeg")) return "image/jpeg";
        if (n.endsWith(".gif")) return "image/gif";
        if (n.endsWith(".svg")) return "image/svg+xml";
        if (n.endsWith(".webp")) return "image/webp";
        if (n.endsWith(".mp3")) return "audio/mpeg";
        if (n.endsWith(".ogg")) return "audio/ogg";
        if (n.endsWith(".wav")) return "audio/wav";
        if (n.endsWith(".mp4")) return "video/mp4";
        if (n.endsWith(".webm")) return "video/webm";
        if (n.endsWith(".woff")) return "font/woff";
        if (n.endsWith(".woff2")) return "font/woff2";
        if (n.endsWith(".ttf")) return "font/ttf";
        if (n.endsWith(".atlas") || n.endsWith(".plist") || n.endsWith(".txt") || n.endsWith(".xml")) return "text/plain";
        if (n.endsWith(".swf")) return "application/x-shockwave-flash";
        return "application/octet-stream";
    }

    /** 把 URL 映射为 h5 镜像里的相对路径：host + path（去掉查询串；目录用 index.html 兜底）。 */
    public static String mirrorPath(String url) {
        try {
            URL u = new URL(url);
            String p = u.getPath();
            if (p == null || p.isEmpty() || p.endsWith("/")) p = (p == null ? "" : p) + "index.html";
            if (p.startsWith("/")) p = p.substring(1);
            return u.getHost().toLowerCase(Locale.ROOT) + "/" + p;
        } catch (Exception e) {
            return "";
        }
    }

    public static ByteArrayInputStream stream(byte[] data) {
        return new ByteArrayInputStream(data);
    }
}

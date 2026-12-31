package com.flashnest.android;

import android.content.Context;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * 框架流量录制 / 离线回放：
 *  - 4399/7k7k 的 H5 小游戏都套在自家外壳（H5MINI 等）里，外壳启动会调 h.api.4399.com / api.h5wan.4399sj.com
 *    等后端接口（用户、配置、评论、绑定、统计、广告开关等）。
 *  - 这些接口对所有游戏是「通用」的（框架流量），游戏内容本身已经镜像到本地、不归这里管。
 *  - 做法：在线浏览/保存时，把「框架接口的真实响应」原样录下来（URL + 状态码 + 头 + 响应体），
 *    离线播放时原样回放，让外壳以为还在线、正常往下走；没录到的框架接口再用空成功兜底。
 */
public class NetRecord {

    private static final class Entry {
        String url;      // 完整 URL
        String file;     // md5(url).bin
        String mime;     // Content-Type 里去掉 charset 的部分
        String charset;  // charset
        int status;
        boolean isJs;    // 脚本接口（jsonp），浏览器会当 JS 执行
    }

    private static File dir;
    private static boolean inited = false;
    private static final Map<String, Entry> byUrl = new HashMap<>();

    /** 框架接口域名：这些域返回 JSON/JS，属于外壳后端，要录下来离线回放。 */
    public static boolean isFrameworkHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase(Locale.ROOT);
        if (h.endsWith(".4399.com") || h.equals("4399.com")) return true;
        if (h.endsWith("h5wan.4399sj.com") || h.endsWith(".4399sj.com")) return true;
        if (h.endsWith(".4399api.com") || h.equals("4399api.com")) return true;
        if (h.endsWith(".7k7k.com") || h.equals("7k7k.com")) return true;
        if (h.endsWith("7k7kjs.cn") || h.endsWith("7k7kimg.cn")) return true;
        return false;
    }

    /**
     * 是否为框架接口（而非游戏资源 / 页面）。
     * 规则：只匹配「外壳后端」的子域/路径（纯 API），绝不匹配主站页面 www.4399.com、CDN 资源、HTML/图片/媒体。
     */
    public static boolean isFrameworkApi(String host, String path) {
        if (host == null) return false;
        String h = host.toLowerCase(Locale.ROOT);
        String p = path == null ? "" : path.toLowerCase(Locale.ROOT);

        // 主站页面 / CDN / 静态资源：不算框架接口
        if (h.startsWith("www.")) return false;
        if (h.startsWith("sxiao.") || h.startsWith("s8.") || h.startsWith("s9.")) return false; // 4399 游戏 CDN
        if (h.endsWith(".5054399.com") || h.startsWith("imga") || h.startsWith("webpic.")) return false; // 图片 CDN
        if (h.endsWith("7k7kimg.cn") || h.endsWith("7k7kjs.cn")) return false;
        if (p.endsWith(".html") || p.endsWith(".htm")) return false; // 页面 HTML 走镜像
        if (p.endsWith(".js")) {
            // 纯统计 log.js 算框架；游戏逻辑 js 不算（走镜像）
            return p.contains("statistics_") || p.contains("log.js");
        }
        if (p.endsWith(".png") || p.endsWith(".jpg") || p.endsWith(".jpeg") || p.endsWith(".gif")
                || p.endsWith(".webp") || p.endsWith(".mp3") || p.endsWith(".mp4") || p.endsWith(".ogg")
                || p.endsWith(".wav") || p.endsWith(".woff") || p.endsWith(".woff2") || p.endsWith(".ttf")
                || p.endsWith(".zip") || p.endsWith(".bin") || p.endsWith(".br")) return false;

        // 纯后端 API 子域：h.api / api.h5wan / stat.api / save.api / pl / my / gprp / 以及显式接口路径
        if (h.equals("h.api.4399.com")) return true;
        if (h.equals("api.h5wan.4399sj.com")) return true;
        if (h.equals("stat.api.4399.com")) return true;
        if (h.equals("save.api.4399.com")) return true;
        if (h.equals("pl.4399.com")) return true;
        if (h.equals("my.4399.com")) return true;
        if (h.equals("gprp.4399.com")) return true;
        if (p.contains("/intermodal/") || p.contains("/usercenter/") || p.contains("/html5/config/")
                || p.contains("/user_id/") || p.contains("interface.php")) return true;
        return false;
    }

    public static synchronized void init(Context ctx) {
        if (inited) return;
        dir = new File(ctx.getApplicationContext().getFilesDir(), "netrecord");
        if (!dir.exists()) dir.mkdirs();
        loadIndex();
        inited = true;
    }

    private static void loadIndex() {
        byUrl.clear();
        File idx = new File(dir, "index.json");
        if (!idx.isFile()) return;
        try {
            String text = GameStore.readText(idx);
            org.json.JSONArray arr = new org.json.JSONArray(text);
            for (int i = 0; i < arr.length(); i++) {
                org.json.JSONObject o = arr.getJSONObject(i);
                Entry e = new Entry();
                e.url = o.optString("url", "");
                e.file = o.optString("file", "");
                e.mime = o.optString("mime", "");
                e.charset = o.optString("charset", "");
                e.status = o.optInt("status", 200);
                e.isJs = o.optBoolean("isJs", false);
                if (!e.url.isEmpty() && !e.file.isEmpty()) byUrl.put(e.url, e);
            }
        } catch (Exception ignored) {
        }
    }

    private static void saveIndex() {
        try {
            org.json.JSONArray arr = new org.json.JSONArray();
            for (Entry e : byUrl.values()) {
                org.json.JSONObject o = new org.json.JSONObject();
                o.put("url", e.url);
                o.put("file", e.file);
                o.put("mime", e.mime);
                o.put("charset", e.charset);
                o.put("status", e.status);
                o.put("isJs", e.isJs);
                arr.put(o);
            }
            GameStore.writeText(new File(dir, "index.json"), arr.toString());
        } catch (Exception ignored) {
        }
    }

    private static String md5(String s) {
        try {
            MessageDigest md = MessageDigest.getInstance("MD5");
            byte[] d = md.digest(s.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (byte b : d) sb.append(String.format("%02x", b & 0xff));
            return sb.toString();
        } catch (Exception e) {
            return Integer.toHexString(s.hashCode());
        }
    }

    /** 记录一个框架接口的真实响应。 */
    public static synchronized void record(String url, int status, String contentType, byte[] body) {
        try {
            String key = md5(url);
            Entry e = byUrl.get(url);
            if (e == null) {
                e = new Entry();
                e.url = url;
                e.file = key + ".bin";
                byUrl.put(url, e);
            }
            e.status = status;
            e.isJs = url.toLowerCase(Locale.ROOT).endsWith(".js") || url.contains("log.js");
            android.util.Log.d("FNREC", "record " + url + " size=" + (body==null?0:body.length));
            if (contentType != null) {
                String ct = contentType;
                int semi = ct.indexOf(';');
                String mime = semi >= 0 ? ct.substring(0, semi).trim() : ct.trim();
                String charset = "";
                int ci = ct.toLowerCase(Locale.ROOT).indexOf("charset=");
                if (ci >= 0) {
                    charset = ct.substring(ci + 8).trim();
                    int sc = charset.indexOf(';');
                    if (sc >= 0) charset = charset.substring(0, sc).trim();
                    charset = charset.replace("\"", "");
                }
                e.mime = mime;
                e.charset = charset;
            }
            if (body != null) GameStore.writeBytes(new File(dir, e.file), body);
            saveIndex();
        } catch (Exception ignored) {
        }
    }

    public static boolean has(String url) {
        return byUrl.containsKey(url);
    }

    /** 取录到的框架接口响应并回放（带 CORS 头，供跨域的外壳用）。返回 null 表示没录到。 */
    public static WebResourceResponse replay(String url, Map<String, String> requestHeaders) {
        Entry e = byUrl.get(url);
        if (e == null) return null;
        File f = new File(dir, e.file);
        if (!f.isFile()) return null;
        try {
            String mime = (e.mime == null || e.mime.isEmpty()) ? (e.isJs ? "application/javascript" : "application/json") : e.mime;
            String charset = e.charset == null || e.charset.isEmpty() ? "utf-8" : e.charset;
            byte[] body = GameStore.readBytes(new FileInputStream(f));

            Map<String, String> headers = new HashMap<String, String>();
            String origin = "*";
            try {
                String oh = requestHeaders.get("Origin");
                if (oh != null && !oh.isEmpty()) origin = oh;
            } catch (Exception ignored) {
            }
            headers.put("Access-Control-Allow-Origin", origin);
            headers.put("Access-Control-Allow-Credentials", "true");
            try {
                String rh = requestHeaders.get("Access-Control-Request-Headers");
                if (rh != null && !rh.isEmpty()) headers.put("Access-Control-Allow-Headers", rh);
            } catch (Exception ignored) {
            }
            if (!headers.containsKey("Access-Control-Allow-Headers")) headers.put("Access-Control-Allow-Headers", "*");
            headers.put("Access-Control-Allow-Methods", "GET,POST,OPTIONS,PUT,DELETE");

            return new WebResourceResponse(mime, charset, e.status, "OK", headers, new ByteArrayInputStream(body));
        } catch (Exception ex) {
            return null;
        }
    }

    /** 清空录制（设置里用）。 */
    public static synchronized void clear() {
        try {
            File[] fs = dir.listFiles();
            if (fs != null) for (File f : fs) f.delete();
            byUrl.clear();
        } catch (Exception ignored) {
        }
    }

    /** 在线下载一个框架接口并录制（返回响应体；失败返回 null）。 */
    public static byte[] fetchAndRecord(String url, Map<String, String> reqHeaders) {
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
                    String ck = android.webkit.CookieManager.getInstance().getCookie(url);
                    if (ck != null && !ck.isEmpty()) conn.setRequestProperty("Cookie", ck);
                } catch (Exception ignored) {
                }
            }
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) return null;
            String ct = conn.getContentType() == null ? "" : conn.getContentType();
            InputStream in = conn.getInputStream();
            try {
                ByteArrayOutputStream bo = new ByteArrayOutputStream();
                byte[] buf = new byte[32768];
                int n;
                while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
                byte[] data = bo.toByteArray();
                record(url, code, ct, data);
                return data;
            } finally {
                try { in.close(); } catch (Exception ignored) {}
            }
        } catch (Exception ex) {
            return null;
        } finally {
            if (conn != null) {
                try { conn.disconnect(); } catch (Exception ignored) {}
            }
        }
    }
}

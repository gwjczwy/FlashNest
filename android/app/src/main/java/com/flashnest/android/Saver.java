package com.flashnest.android;

import android.content.Context;
import android.webkit.CookieManager;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 把在线页面解析成「可离线运行的游戏」：
 * - 4399：页面内 _strGamePath + webServer 拼出 SWF / H5 地址（与桌面版同一套规则）
 * - 7k7k：页面内 gamePath 直接给出游戏地址
 * - 通用：embed/object/param 或内联脚本里的 .swf 地址，以及 WebView 实际请求到的 .swf
 */
public class Saver {
    public static final String UA_DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

    public static class NotFlashException extends Exception {
        public NotFlashException(String msg) {
            super(msg);
        }
    }

    public static class PageInfo {
        public String title = "";
        public String href = "";
        public String html = "";
        /** 4399 页内全局变量 _strGamePath */
        public String gamePath = "";
        /** 4399 页内全局变量 webServer */
        public String webServer = "";
        /** 7k7k 页内 gamePath（H5 入口或 SWF 地址） */
        public String gamePath7k = "";
        /** 封面地址（og:image / _strGamePic） */
        public String cover = "";
        /** 页面标记 H5 */
        public boolean isHTML5 = false;
        /** embed/object/param 里的 .swf 地址 */
        public java.util.List<String> swf = new ArrayList<>();
    }

    /** 根据 WebView 里 JS 提取出来的页面信息拼出游戏入口地址。 */
    public static String entryFromInfo(PageInfo p, List<String> sniffed) {
        if (p == null) return "";
        if (p.gamePath != null && !p.gamePath.isEmpty()) {
            String gp = p.gamePath.trim();
            if (gp.startsWith("http://") || gp.startsWith("https://")) return gp;
            if (gp.startsWith("//")) return "https:" + gp;
            String server = p.webServer == null ? "" : p.webServer.trim();
            if (server.isEmpty()) server = "https://s8.4399.com/4399swf";
            else if (server.startsWith("//")) server = "https:" + server;
            server = server.replaceAll("/+$", "");
            return server + "/" + gp.replaceAll("^/+", "");
        }
        if (p.gamePath7k != null && !p.gamePath7k.isEmpty()) {
            String gp = p.gamePath7k.trim();
            if (gp.startsWith("http://") || gp.startsWith("https://")) return gp;
            if (gp.startsWith("//")) return "https:" + gp;
            String abs = resolveUrl(gp, p.href);
            if (!abs.isEmpty()) return abs;
        }
        if (p.swf != null) {
            for (String u : p.swf) {
                if (isSwfUrl(u)) return u;
            }
        }
        if (sniffed != null && !sniffed.isEmpty()) {
            for (int i = sniffed.size() - 1; i >= 0; i--) {
                String u = sniffed.get(i);
                if (isSwfUrl(u)) return u;
            }
        }
        if (p.html != null && !p.html.isEmpty()) return findEntryUrl(p.html, p.href, sniffed);
        return "";
    }

    /** 从页面信息保存（SWF 走 Ruffle；H5 交给 SaverH5 镜像）。 */
    public static Game saveFromInfo(GameStore store, PageInfo info, List<String> sniffed) throws Exception {
        String entry = entryFromInfo(info, sniffed);
        // 页面详情页经常没有 _strGamePath（4399 会跳到 /flash/<id>_n.htm 播放页才给）：
        // 兜底在线抓一次页面 HTML 再解析，避免「保存失败」
        if (entry.isEmpty() && info.href != null && !info.href.isEmpty()) {
            try {
                PageInfo fetched = fetchGamePage(info.href);
                if (fetched != null) {
                    String e2 = entryFromInfo(fetched, sniffed);
                    if (!e2.isEmpty()) {
                        info.gamePath = fetched.gamePath;
                        info.webServer = fetched.webServer;
                        info.gamePath7k = fetched.gamePath7k;
                        info.cover = fetched.cover;
                        info.isHTML5 = fetched.isHTML5;
                        if (info.swf.isEmpty()) info.swf = fetched.swf;
                        entry = e2;
                    }
                }
            } catch (Exception ignored) {
            }
        }
        if (entry.isEmpty()) {
            throw new NotFlashException("没有在这个页面里找到游戏地址（可能是网页游戏 / 手机版页面）");
        }
        if (!isSwfUrl(entry)) {
            // H5 入口：由 SaverH5 做整站镜像 + 离线播放
            return SaverH5.save(store, info, entry);
        }
        return saveSwf(store, info, entry);
    }

    /** 在线抓一个游戏详情页 / 播放页的 HTML，并解析出 _strGamePath / gamePath / 封面。 */
    public static PageInfo fetchGamePage(String pageUrl) {
        try {
            String href = pageUrl;
            Download d = download(href, href, 4 * 1024 * 1024);
            String html = new String(d.data, "UTF-8");
            if (looksLikeMojibake(html)) {
                try { html = new String(d.data, "GBK"); } catch (Exception ignored) {}
            }
            PageInfo p = new PageInfo();
            p.href = href;
            p.title = cleanTitle(pageTitle(html));
            p.html = html;
            java.util.regex.Matcher gp = java.util.regex.Pattern.compile("_strGamePath\\s*=\\s*[\"']([^\"']+)[\"']").matcher(html);
            if (gp.find()) p.gamePath = gp.group(1).trim();
            java.util.regex.Matcher ws = java.util.regex.Pattern.compile("webServer\\s*=\\s*[\"']([^\"']+)[\"']").matcher(html);
            if (ws.find()) p.webServer = ws.group(1).trim();
            java.util.regex.Matcher gi = java.util.regex.Pattern.compile("gameInfo\\s*=\\s*\\{").matcher(html);
            if (gi.find()) {
                java.util.regex.Matcher gip = java.util.regex.Pattern.compile("gamePath\\s*[:=]\\s*[\"']([^\"']+)[\"']").matcher(html);
                if (gip.find()) p.gamePath7k = gip.group(1).trim();
                java.util.regex.Matcher gipic = java.util.regex.Pattern.compile("gamePic\\s*[:=]\\s*[\"']([^\"']+)[\"']").matcher(html);
                if (gipic.find()) p.cover = gipic.group(1).trim();
            }
            p.cover = p.cover.isEmpty() ? extractCover(html, href) : p.cover;
            p.swf = extractSwfCandidates(html, href);
            // 4399 详情页没有 _strGamePath 时，跟随播放页 /flash/<id>_n.htm
            if (p.gamePath.isEmpty() && p.gamePath7k.isEmpty()) {
                java.util.regex.Matcher play = java.util.regex.Pattern.compile("(?:href|src)\\s*=\\s*[\"']?/?flash/(\\d+)_\\d+\\.htm").matcher(html);
                if (play.find()) {
                    String hrefMatch = play.group(0);
                    int eq = hrefMatch.indexOf('=');
                    String path = hrefMatch.substring(eq + 1).replaceAll("[\"']", "").trim();
                    if (!path.startsWith("http")) path = "https://www.4399.com" + (path.startsWith("/") ? path : "/" + path);
                    try {
                        Download d2 = download(path, href, 4 * 1024 * 1024);
                        String h2 = new String(d2.data, "UTF-8");
                        if (looksLikeMojibake(h2)) { try { h2 = new String(d2.data, "GBK"); } catch (Exception ignored) {} }
                        java.util.regex.Matcher gp2 = java.util.regex.Pattern.compile("_strGamePath\\s*=\\s*[\"']([^\"']+)[\"']").matcher(h2);
                        if (gp2.find()) { p.gamePath = gp2.group(1).trim(); p.html = h2; }
                    } catch (Exception ignored) {}
                }
            }
            return p;

        } catch (Exception e) {
            return null;
        }
    }

    private static String pageTitle(String html) {
        if (html == null) return "";
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("<title[^>]*>([\\s\\S]*?)</title>", java.util.regex.Pattern.CASE_INSENSITIVE).matcher(html);
        return m.find() ? m.group(1).replaceAll("<[^>]+>", "").trim() : "";
    }

    private static boolean looksLikeMojibake(String s) {
        if (s == null || s.isEmpty()) return false;
        // 出现大量中文替换字符 U+FFFD 或乱码区间，视为编码不对
        int bad = 0;
        for (int i = 0; i < s.length() && i < 2000; i++) {
            char c = s.charAt(i);
            if (c == 0xFFFD) bad++;
        }
        return bad > 3;
    }

    /** 下载 SWF 并保存为本地游戏。 */
    public static Game saveSwf(GameStore store, PageInfo info, String entry) throws Exception {
        String pageUrl = info.href == null ? "" : info.href;
        Download d = download(entry, pageUrl, 200 * 1024 * 1024);
        if (!looksLikeSwf(d.data)) {
            throw new Exception("下载到的不是 SWF 文件（可能是 H5 / 网页游戏）");
        }
        String id = makeId(pageUrl, entry);
        int[] size = parseSwfSize(d.data);
        Game g = new Game();
        g.id = id;
        String title = cleanTitle(info.title);
        if (title.isEmpty()) title = cleanTitle(info.gamePath.isEmpty() ? "" : "");
        if (title.isEmpty()) title = id;
        g.title = title;
        g.site = siteOf(pageUrl);
        g.pageUrl = pageUrl;
        g.kind = "swf";
        g.entryFile = "game.swf";
        g.size = d.data.length;
        g.createdAt = System.currentTimeMillis();
        g.width = size[0];
        g.height = size[1];
        File dir = store.dir(id);
        if (!dir.exists()) dir.mkdirs();
        GameStore.writeBytes(new File(dir, "game.swf"), d.data);
        try {
            String cover = info.cover != null && !info.cover.isEmpty() ? info.cover : extractCover(info.html, pageUrl);
            if (!cover.isEmpty()) {
                Download cd = download(cover, pageUrl, 2 * 1024 * 1024);
                if (cd.data != null && cd.data.length > 16) {
                    String ext = cd.contentType.contains("png") ? ".png" : (cd.contentType.contains("webp") ? ".webp" : ".jpg");
                    GameStore.writeBytes(new File(dir, "cover" + ext), cd.data);
                    g.coverFile = "cover" + ext;
                }
            }
        } catch (Exception ignored) {
        }
        store.save(g);
        return g;
    }

    public static String cleanTitle(String raw) {
        String t = raw == null ? "" : raw.replaceAll("\\s+", " ").trim();
        if (t.isEmpty()) return "";
        // 与桌面版 parse/html.js 的 cleanSiteTitle 同一套规则：
        // "邪恶夜晚4小游戏,在线玩,4399小游戏" -> "邪恶夜晚4"
        // "消了个羊_消了个羊html5游戏在线玩" -> "消了个羊"
        t = t.replaceAll("[_|｜]\\s*[^_|｜]*(?:小游戏|游戏|7k7k|4399)[^_|｜]*$", "");
        t = t.replaceAll("\\s*[-–—]\\s*(?:4399|7k7k|17yy|7724|小游戏).*$", "");
        int comma = t.indexOf(',');
        int comma2 = t.indexOf('，');
        int cut = -1;
        if (comma >= 0) cut = comma;
        if (comma2 >= 0 && (cut < 0 || comma2 < cut)) cut = comma2;
        if (cut >= 0) t = t.substring(0, cut);
        t = t.replaceAll("(?:小游戏)?(?:在线玩|游戏在线玩|小游戏大全|html5游戏在线玩)$", "");
        t = t.replaceAll("[_|｜].*$", "");
        t = t.replaceAll("(?:小游戏|在线玩)$", "");
        t = t.replaceAll("^\\s*(?:4399|7k7k)\\s*", "");
        t = t.replaceAll("[\\r\\n]+", " ").trim();
        if (t.length() > 60) t = t.substring(0, 60);
        return t;
    }

    private static String firstGroup(Pattern p, String s, String base) {
        Matcher m = p.matcher(s);
        if (m.find()) {
            String g = m.group(1);
            return g == null ? "" : g.trim();
        }
        return "";
    }

    private static String decodeEntities(String s) {
        return s.replace("&amp;", "&").replace("&quot;", "\"").replace("&#39;", "'").replace("&lt;", "<").replace("&gt;", ">");
    }

    /** 依据 4399 / 7k7k / 通用规则找出游戏入口地址（SWF 或 H5 页面）。 */
    public static String findEntryUrl(String html, String pageUrl, List<String> sniffed) {
        String h = html == null ? "" : html;

        // 4399：_strGamePath + webServer
        String gamePath = firstGroup(Pattern.compile("_strGamePath\\s*=\\s*[\"']([^\"']+)[\"']"), h, pageUrl);
        if (gamePath.isEmpty()) gamePath = firstGroup(Pattern.compile("_strGGamePath\\s*=\\s*[\"']([^\"']+)[\"']"), h, pageUrl);
        if (!gamePath.isEmpty()) {
            if (gamePath.startsWith("http://") || gamePath.startsWith("https://")) return gamePath;
            if (gamePath.startsWith("//")) return "https:" + gamePath;
            String server = firstGroup(Pattern.compile("webServer\\s*=\\s*[\"']([^\"']+)[\"']"), h, pageUrl);
            if (server.isEmpty()) server = "https://s8.4399.com/4399swf";
            else if (server.startsWith("//")) server = "https:" + server;
            server = server.replaceAll("/+$", "");
            String p = gamePath.replaceAll("^/+", "");
            return server + "/" + p;
        }

        // 7k7k：gamePath 变量（可能是 H5 入口或 SWF）
        String gp = firstGroup(Pattern.compile("gamePath\\s*[:=]\\s*[\"']([^\"']+)[\"']"), h, pageUrl);
        if (!gp.isEmpty()) {
            if (gp.startsWith("http://") || gp.startsWith("https://")) return gp;
            if (gp.startsWith("//")) return "https:" + gp;
        }

        // embed / object / param / 内联脚本中的 .swf
        List<String> cands = extractSwfCandidates(h, pageUrl);
        if (!cands.isEmpty()) return cands.get(0);

        // WebView 实际请求到的 .swf（页面用 JS / swfobject 动态加载时）
        if (sniffed != null && !sniffed.isEmpty()) {
            for (int i = sniffed.size() - 1; i >= 0; i--) {
                String u = sniffed.get(i);
                if (isSwfUrl(u)) return u;
            }
        }
        return "";
    }

    public static boolean isSwfUrl(String url) {
        if (url == null) return false;
        int q = url.indexOf('?');
        String p = q >= 0 ? url.substring(0, q) : url;
        return p.toLowerCase(Locale.ROOT).endsWith(".swf");
    }

    public static List<String> extractSwfCandidates(String html, String pageUrl) {
        List<String> out = new ArrayList<>();
        if (html == null) return out;
        Pattern tag = Pattern.compile("<(embed|object|param)\\b[^>]*>", Pattern.CASE_INSENSITIVE);
        Matcher m = tag.matcher(html);
        while (m.find()) {
            String t = m.group(0);
            if (m.group(1).equalsIgnoreCase("embed")) {
                add(out, attr(t, "src"), pageUrl);
                add(out, attr(t, "data"), pageUrl);
            } else if (m.group(1).equalsIgnoreCase("object")) {
                add(out, attr(t, "data"), pageUrl);
            } else {
                String name = attr(t, "name").toLowerCase(Locale.ROOT);
                if (name.equals("movie") || name.equals("src") || name.equals("data")) add(out, attr(t, "value"), pageUrl);
            }
        }
        Pattern raw = Pattern.compile("(?:https?:)?//[^\\s\"'<>\\\\]+?\\.swf(?:\\?[^\\s\"'<>\\\\]*)?|[\"']([^\"'\\s<>\\\\]+?\\.swf(?:\\?[^\"'\\s<>\\\\]*)?)[\"']");
        Matcher mr = raw.matcher(html);
        while (mr.find()) {
            String v = mr.group(1) != null ? mr.group(1) : mr.group(0);
            add(out, v, pageUrl);
        }
        return out;
    }

    private static void add(List<String> out, String raw, String pageUrl) {
        String u = resolveUrl(raw, pageUrl);
        if (u.isEmpty() || !isSwfUrl(u)) return;
        if (!out.contains(u)) out.add(u);
    }

    private static String attr(String tag, String name) {
        Matcher m = Pattern.compile("\\b" + name + "\\s*=\\s*[\"']([^\"']*)[\"']", Pattern.CASE_INSENSITIVE).matcher(tag);
        return m.find() ? m.group(1) : "";
    }

    public static String resolveUrl(String raw, String base) {
        if (raw == null) return "";
        String v = decodeEntities(raw.trim()).replace("\\/", "/");
        if (v.isEmpty() || v.startsWith("javascript:") || v.startsWith("about:") || v.startsWith("data:") || v.equals("#")) return "";
        if (v.startsWith("//")) v = "https:" + v;
        try {
            if (v.startsWith("http://") || v.startsWith("https://")) return v;
            URL b = new URL(base);
            if (v.startsWith("/")) {
                return b.getProtocol() + "://" + b.getHost() + (b.getPort() > 0 ? ":" + b.getPort() : "") + v;
            }
            String path = b.getPath();
            int slash = path.lastIndexOf('/');
            String dir = slash >= 0 ? path.substring(0, slash + 1) : "/";
            return b.getProtocol() + "://" + b.getHost() + (b.getPort() > 0 ? ":" + b.getPort() : "") + dir + v;
        } catch (Exception e) {
            return "";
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

    /** 给游戏生成一个稳定 id：4399_205551 / 7k7k_214350 / swf_xxxx。 */
    public static String makeId(String pageUrl, String swfUrl) {
        String id = "";
        try {
            URL u = new URL(pageUrl);
            String host = u.getHost().toLowerCase(Locale.ROOT);
            Matcher m = Pattern.compile("/(?:flash|html5|swf|shouyou|webgame)/(\\d+)(?:_\\d+)?\\.htm").matcher(u.getPath());
            if (m.find()) {
                if (host.contains("7k7k")) id = "7k7k_" + m.group(1);
                else if (host.contains("4399")) id = "4399_" + m.group(1);
                else id = "g_" + m.group(1);
            }
        } catch (Exception ignored) {
        }
        if (id.isEmpty()) id = "swf_" + md5(swfUrl == null ? "" : swfUrl).substring(0, 10);
        return GameStore.safeId(id);
    }

    public static String siteOf(String pageUrl) {
        try {
            String host = new URL(pageUrl).getHost().toLowerCase(Locale.ROOT);
            if (host.contains("4399")) return "4399小游戏";
            if (host.contains("7k7k")) return "7k7k小游戏";
            return host;
        } catch (Exception e) {
            return "在线";
        }
    }

    public static class Download {
        public byte[] data;
        public String contentType = "";
        public String finalUrl = "";
    }

    public static Download download(String url, String referer, int maxBytes) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL u = new URL(url);
            for (int hop = 0; hop < 6; hop++) {
                conn = (HttpURLConnection) u.openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(30000);
                conn.setRequestProperty("User-Agent", UA_DESKTOP);
                conn.setRequestProperty("Accept", "*/*");
                conn.setRequestProperty("Accept-Encoding", "identity");
                if (referer != null && !referer.isEmpty()) conn.setRequestProperty("Referer", referer);
                String cookie = null;
                try {
                    cookie = CookieManager.getInstance().getCookie(u.toString());
                } catch (Exception ignored) {
                }
                if (cookie != null && !cookie.isEmpty()) conn.setRequestProperty("Cookie", cookie);
                int code = conn.getResponseCode();
                if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                    String loc = conn.getHeaderField("Location");
                    conn.disconnect();
                    if (loc == null) break;
                    u = new URL(new URL(u.toString()), loc);
                    continue;
                }
                if (code < 200 || code >= 300) throw new Exception("HTTP " + code);
                Download d = new Download();
                d.contentType = conn.getContentType() == null ? "" : conn.getContentType();
                d.finalUrl = u.toString();
                InputStream in = conn.getInputStream();
                try {
                    ByteArrayOutputStream bo = new ByteArrayOutputStream();
                    byte[] buf = new byte[32768];
                    int n;
                    int total = 0;
                    while ((n = in.read(buf)) > 0) {
                        total += n;
                        if (total > maxBytes) throw new Exception("文件太大（超过 " + (maxBytes / 1024 / 1024) + "MB）");
                        bo.write(buf, 0, n);
                    }
                    d.data = bo.toByteArray();
                } finally {
                    try { in.close(); } catch (Exception ignored) {}
                }
                return d;
            }
            throw new Exception("重定向过多");
        } finally {
            if (conn != null) {
                try { conn.disconnect(); } catch (Exception ignored) {}
            }
        }
    }

    /** SWF 文件头校验：FWS（未压缩）/ CWS（zlib 压缩）/ ZWS（LZMA）。 */
    public static boolean looksLikeSwf(byte[] data) {
        if (data == null || data.length < 8) return false;
        return data[0] == 'F' || data[0] == 'C' || data[0] == 'Z';
    }

    public static int[] parseSwfSize(byte[] data) {
        int[] out = new int[]{0, 0};
        try {
            if (!looksLikeSwf(data)) return out;
            int pos = 8; // 8 字节头后是 RECT（位打包）
            int b0 = data[pos] & 0xff;
            int nbits = b0 >> 3;
            int totalBits = 5 + nbits * 4;
            int totalBytes = (totalBits + 7) / 8;
            long val = 0;
            for (int i = 0; i < totalBytes; i++) val = (val << 8) | (data[pos + i] & 0xff);
            int shift = totalBytes * 8 - totalBits;
            long rect = val >>> shift;
            // 4 个 nbits 值：xmin, xmax, ymin, ymax
            long mask = (1L << nbits) - 1;
            long xmin = (rect >>> (nbits * 3)) & mask;
            long xmax = (rect >>> (nbits * 2)) & mask;
            long ymin = (rect >>> nbits) & mask;
            long ymax = rect & mask;
            int w = (int) ((xmax - xmin) / 20);
            int h = (int) ((ymax - ymin) / 20);
            if (w > 0 && h > 0) {
                out[0] = w;
                out[1] = h;
            }
        } catch (Exception ignored) {
        }
        return out;
    }

    public static String extractCover(String html, String pageUrl) {
        String[] pats = {
                "<meta[^>]+property=[\"']og:image[\"'][^>]+content=[\"']([^\"']+)[\"']",
                "<meta[^>]+content=[\"']([^\"']+)[\"'][^>]+property=[\"']og:image[\"']",
                "_strGamePic\\s*=\\s*[\"']([^\"']+)[\"']",
                "yy_img\\s*=\\s*[\"']([^\"']+)[\"']",
        };
        for (String p : pats) {
            Matcher m = Pattern.compile(p, Pattern.CASE_INSENSITIVE).matcher(html == null ? "" : html);
            if (m.find()) {
                String u = resolveUrl(m.group(1), pageUrl);
                if (!u.isEmpty()) return u;
            }
        }
        return "";
    }

    /** 保存一个 SWF 游戏到本地仓库；失败抛异常。返回保存后的 Game。 */
    public static Game saveFlash(GameStore store, String pageUrl, String pageTitle, String html, List<String> sniffed) throws Exception {
        String entry = findEntryUrl(html, pageUrl, sniffed);
        if (entry.isEmpty()) {
            throw new NotFlashException("没有在这个页面里找到 Flash 游戏地址（可能是网页游戏 / H5 游戏）");
        }
        if (!isSwfUrl(entry)) {
            // H5 入口：交给 H5 保存（见 SaverH5）
            throw new NotFlashException("H5|" + entry);
        }
        Download d = download(entry, pageUrl, 200 * 1024 * 1024);
        if (!looksLikeSwf(d.data)) {
            throw new Exception("下载到的不是 SWF 文件（可能是 H5 / 网页游戏）");
        }
        String id = makeId(pageUrl, entry);
        int[] size = parseSwfSize(d.data);
        Game g = new Game();
        g.id = id;
        String title = cleanTitle(pageTitle);
        if (title.isEmpty()) title = id;
        g.title = title;
        g.site = siteOf(pageUrl);
        g.pageUrl = pageUrl;
        g.kind = "swf";
        g.entryFile = "game.swf";
        g.size = d.data.length;
        g.createdAt = System.currentTimeMillis();
        g.width = size[0];
        g.height = size[1];
        File dir = store.dir(id);
        if (!dir.exists()) dir.mkdirs();
        GameStore.writeBytes(new File(dir, "game.swf"), d.data);
        // 封面（可选）
        try {
            String cover = extractCover(html, pageUrl);
            if (!cover.isEmpty()) {
                Download cd = download(cover, pageUrl, 2 * 1024 * 1024);
                if (cd.data != null && cd.data.length > 16) {
                    String ext = cd.contentType.contains("png") ? ".png" : (cd.contentType.contains("webp") ? ".webp" : ".jpg");
                    GameStore.writeBytes(new File(dir, "cover" + ext), cd.data);
                    g.coverFile = "cover" + ext;
                }
            }
        } catch (Exception ignored) {
        }
        store.save(g);
        return g;
    }
}

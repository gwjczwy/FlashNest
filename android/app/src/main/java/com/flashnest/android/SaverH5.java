package com.flashnest.android;

import java.io.File;
import java.net.URL;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;

/**
 * H5 游戏保存：把浏览时 NetCapture 捕获到的资源（+ 入口页和它直接引用的脚本/样式）
 * 按 URL 目录结构镜像到 games/<id>/h5/<host>/<path>，离线时由本地服务重放。
 */
public class SaverH5 {

    public static Game save(GameStore store, Saver.PageInfo info, String entry) throws Exception {
        String pageUrl = info.href == null ? "" : info.href;
        List<String> captured = NetCapture.sessionUrls();

        LinkedHashSet<String> urls = new LinkedHashSet<>();
        urls.add(entry);
        urls.addAll(captured);

        // 入口 HTML 里的直接引用
        byte[] entryBytes = NetCapture.bytesOf(entry);
        if (entryBytes == null) {
            try {
                Saver.Download d = Saver.download(entry, pageUrl, 10 * 1024 * 1024);
                entryBytes = d.data;
            } catch (Exception e) {
                throw new Exception("H5 入口页面下载失败：" + e.getMessage());
            }
        }
        String entryHtml = new String(entryBytes, "UTF-8");
        List<String> refs = collectRefs(entryHtml, entry);
        urls.addAll(refs);

        String id = Saver.makeId(pageUrl, entry);
        File dir = store.dir(id);
        File h5dir = new File(dir, "h5");
        if (!h5dir.exists()) h5dir.mkdirs();

        int saved = 0;
        long totalBytes = 0;
        List<String> savedUrls = new ArrayList<>();
        for (String u : urls) {
            if (u == null || u.isEmpty()) continue;
            if (!u.startsWith("http://") && !u.startsWith("https://")) continue;
            String rel = NetCapture.mirrorPath(u);
            if (rel.isEmpty() || rel.contains("..")) continue;
            byte[] data = NetCapture.bytesOf(u);
            if (data == null) {
                try {
                    Saver.Download d = Saver.download(u, entry, 40 * 1024 * 1024);
                    data = d.data;
                } catch (Exception e) {
                    continue;
                }
            }
            if (data == null) continue;
            File out = new File(h5dir, rel);
            GameStore.writeBytes(out, data);
            saved++;
            totalBytes += data.length;
            savedUrls.add(u);
        }
        // 入口页确保写入（即使下载成功但没进缓存）
        File entryFile = new File(h5dir, NetCapture.mirrorPath(entry));
        if (!entryFile.isFile()) {
            GameStore.writeBytes(entryFile, entryBytes);
            saved++;
            totalBytes += entryBytes.length;
        }

        Game g = new Game();
        g.id = id;
        String title = Saver.cleanTitle(info.title);
        if (title.isEmpty()) title = id;
        g.title = title;
        g.site = Saver.siteOf(pageUrl);
        g.pageUrl = pageUrl;
        g.kind = "h5";
        g.h5Entry = NetCapture.mirrorPath(entry);
        g.h5Url = entry;
        g.size = totalBytes;
        g.createdAt = System.currentTimeMillis();
        g.width = 0;
        g.height = 0;
        // 封面
        try {
            String cover = info.cover != null && !info.cover.isEmpty() ? info.cover : Saver.extractCover(info.html, pageUrl);
            if (!cover.isEmpty()) {
                byte[] cd = NetCapture.bytesOf(cover);
                if (cd == null) {
                    try {
                        cd = Saver.download(cover, pageUrl, 2 * 1024 * 1024).data;
                    } catch (Exception ignored) {
                    }
                }
                if (cd != null && cd.length > 16) {
                    String ext = cover.toLowerCase().endsWith(".png") ? ".png" : (cover.toLowerCase().endsWith(".webp") ? ".webp" : ".jpg");
                    GameStore.writeBytes(new File(dir, "cover" + ext), cd);
                    g.coverFile = "cover" + ext;
                }
            }
        } catch (Exception ignored) {
        }
        store.save(g);
        return g;
    }

    /** 从入口 HTML 里抽取 script src / link href / img src。 */
    public static List<String> collectRefs(String html, String baseUrl) {
        List<String> out = new ArrayList<>();
        if (html == null) return out;
        java.util.regex.Pattern p = java.util.regex.Pattern.compile(
                "<(?:script|link|img|source|video|audio)\\b[^>]*?(?:src|href)\\s*=\\s*[\"']([^\"']+)[\"']",
                java.util.regex.Pattern.CASE_INSENSITIVE);
        java.util.regex.Matcher m = p.matcher(html);
        while (m.find()) {
            String u = Saver.resolveUrl(m.group(1), baseUrl);
            if (!u.isEmpty() && !out.contains(u)) out.add(u);
        }
        return out;
    }
}

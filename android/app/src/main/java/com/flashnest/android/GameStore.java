package com.flashnest.android;

import android.content.Context;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;

/** 本地游戏仓库：filesDir/games/<id>/meta.json + 游戏文件。 */
public class GameStore {
    private final Context ctx;
    private final File root;

    public GameStore(Context ctx) {
        this.ctx = ctx.getApplicationContext();
        this.root = new File(this.ctx.getFilesDir(), "games");
        if (!root.exists()) root.mkdirs();
    }

    public File getRoot() {
        return root;
    }

    public File dir(String id) {
        return new File(root, safeId(id));
    }

    public File file(String id, String name) {
        File d = dir(id);
        File f = new File(d, name);
        // 防目录穿越
        try {
            if (!f.getCanonicalPath().startsWith(d.getCanonicalPath())) return null;
        } catch (Exception e) {
            return null;
        }
        return f;
    }

    public File metaFile(String id) {
        return new File(dir(id), "meta.json");
    }

    public List<Game> list() {
        List<Game> out = new ArrayList<>();
        File[] dirs = root.listFiles();
        if (dirs == null) return out;
        for (File d : dirs) {
            if (!d.isDirectory()) continue;
            File meta = new File(d, "meta.json");
            if (!meta.isFile()) continue;
            try {
                String text = readText(meta);
                Game g = Game.fromJson(new JSONObject(text));
                if (g.id == null || g.id.isEmpty()) g.id = d.getName();
                if (g.title == null || g.title.isEmpty()) g.title = g.id;
                out.add(g);
            } catch (Exception ignored) {
            }
        }
        Collections.sort(out, new Comparator<Game>() {
            public int compare(Game a, Game b) {
                long ta = a.lastPlayedAt > 0 ? a.lastPlayedAt : a.createdAt;
                long tb = b.lastPlayedAt > 0 ? b.lastPlayedAt : b.createdAt;
                return Long.compare(tb, ta);
            }
        });
        return out;
    }

    public Game get(String id) {
        if (id == null || id.isEmpty()) return null;
        File meta = metaFile(id);
        if (!meta.isFile()) return null;
        try {
            Game g = Game.fromJson(new JSONObject(readText(meta)));
            if (g.id == null || g.id.isEmpty()) g.id = id;
            return g;
        } catch (Exception e) {
            return null;
        }
    }

    public void save(Game g) {
        try {
            File d = dir(g.id);
            if (!d.exists()) d.mkdirs();
            writeText(new File(d, "meta.json"), g.toJson().toString());
        } catch (Exception ignored) {
        }
    }

    public void touch(Game g) {
        g.lastPlayedAt = System.currentTimeMillis();
        save(g);
    }

    public void delete(String id) {
        deleteRec(dir(id));
    }

    public void clearAll() {
        File[] dirs = root.listFiles();
        if (dirs == null) return;
        for (File d : dirs) deleteRec(d);
    }

    public static String safeId(String id) {
        String s = String.valueOf(id == null ? "" : id).replaceAll("[^a-zA-Z0-9_\\-]", "_");
        if (s.isEmpty()) s = "game";
        return s.length() > 64 ? s.substring(0, 64) : s;
    }

    public static String readText(File f) throws Exception {
        FileInputStream in = new FileInputStream(f);
        try {
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
            return new String(bo.toByteArray(), StandardCharsets.UTF_8);
        } finally {
            try { in.close(); } catch (Exception ignored) {}
        }
    }

    public static void writeText(File f, String text) throws Exception {
        FileOutputStream out = new FileOutputStream(f);
        try {
            out.write(text.getBytes(StandardCharsets.UTF_8));
        } finally {
            try { out.close(); } catch (Exception ignored) {}
        }
    }

    public static void writeBytes(File f, byte[] data) throws Exception {
        File p = f.getParentFile();
        if (p != null && !p.exists()) p.mkdirs();
        FileOutputStream out = new FileOutputStream(f);
        try {
            out.write(data);
        } finally {
            try { out.close(); } catch (Exception ignored) {}
        }
    }

    public static byte[] readBytes(InputStream in) throws Exception {
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
        return bo.toByteArray();
    }

    public static void deleteRec(File f) {
        if (f == null || !f.exists()) return;
        if (f.isDirectory()) {
            File[] kids = f.listFiles();
            if (kids != null) for (File k : kids) deleteRec(k);
        }
        f.delete();
    }
}

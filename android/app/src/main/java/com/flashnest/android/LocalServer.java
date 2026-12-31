package com.flashnest.android;

import android.content.Context;
import android.content.res.AssetManager;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 仅监听 127.0.0.1 的极简 HTTP 服务：给 WebView 提供本地播放页、Ruffle 内核和已保存的游戏文件。
 * 用 ServerSocket 手写（不依赖 com.sun.net.httpserver），因此 Android 5.0 起都能跑。
 */
public class LocalServer {
    private static LocalServer instance;

    public static synchronized LocalServer get(Context ctx) {
        if (instance == null) instance = new LocalServer(ctx.getApplicationContext());
        return instance;
    }

    private final Context ctx;
    private final GameStore store;
    private final ExecutorService pool = Executors.newFixedThreadPool(6);
    private ServerSocket server;
    private Thread acceptThread;
    private volatile boolean running = false;
    private int port = 0;

    private LocalServer(Context ctx) {
        this.ctx = ctx;
        this.store = new GameStore(ctx);
    }

    /** 启动（幂等），返回监听端口。 */
    public synchronized int ensureStarted() throws IOException {
        if (running && port > 0) return port;
        server = new ServerSocket();
        server.setReuseAddress(true);
        server.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0));
        port = server.getLocalPort();
        running = true;
        acceptThread = new Thread(new Runnable() {
            public void run() {
                acceptLoop();
            }
        }, "flashnest-http");
        acceptThread.setDaemon(true);
        acceptThread.start();
        return port;
    }

    public int getPort() {
        return port;
    }

    public String baseUrl() {
        return "http://127.0.0.1:" + port;
    }

    private void acceptLoop() {
        while (running) {
            try {
                final Socket s = server.accept();
                try {
                    pool.execute(new Runnable() {
                        public void run() {
                            handle(s);
                        }
                    });
                } catch (Exception e) {
                    closeQuietly(s);
                }
            } catch (Exception e) {
                if (!running) break;
            }
        }
    }

    public void stop() {
        running = false;
        try { if (server != null) server.close(); } catch (Exception ignored) {}
    }

    private void handle(Socket sock) {
        try {
            sock.setSoTimeout(15000);
            BufferedInputStream in = new BufferedInputStream(sock.getInputStream());
            String reqLine = readLine(in);
            if (reqLine == null || reqLine.isEmpty()) return;
            String[] parts = reqLine.split(" ");
            if (parts.length < 2) return;
            String method = parts[0];
            String target = parts[1];
            // 读完请求头（不需要具体内容，但必须消费掉）
            while (true) {
                String h = readLine(in);
                if (h == null || h.isEmpty()) break;
            }
            int qi = target.indexOf('?');
            String rawPath = qi >= 0 ? target.substring(0, qi) : target;
            String path = URLDecoder.decode(rawPath, "UTF-8");
            OutputStream out = sock.getOutputStream();
            if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
                sendText(out, 405, "Method Not Allowed");
                return;
            }
            route(path, out, "HEAD".equalsIgnoreCase(method));
        } catch (Exception ignored) {
        } finally {
            closeQuietly(sock);
        }
    }

    private void route(String path, OutputStream out, boolean headOnly) throws IOException {
        if (path.equals("/") || path.equals("/p") || path.equals("/p/")) {
            sendText(out, 200, "FlashNest Android 本地服务运行中");
            return;
        }
        if (path.startsWith("/p/")) {
            String id = path.substring(3);
            Game g = store.get(id);
            if (g == null) {
                sendText(out, 404, "没有找到这个本地游戏");
                return;
            }
            String html;
            if ("h5".equals(g.kind) && g.h5Entry != null && !g.h5Entry.isEmpty()) {
                // 优先用原始入口 URL 加载，让游戏外壳看到自己的 4399/7k7k 域名（域名校验通过）；
                // 该 URL 的请求会被 PlayActivity.shouldInterceptRequest 拦截到本地镜像。
                String src;
                if (g.h5Url != null && !g.h5Url.isEmpty()) {
                    src = g.h5Url;
                } else if (g.h5Entry != null && g.h5Entry.startsWith("http")) {
                    src = g.h5Entry;
                } else if (g.h5Entry != null && !g.h5Entry.isEmpty()) {
                    // 老存档没有 h5Url：h5Entry 形如 "host/path"，拼回 https:// 让它也走域名伪装
                    src = "https://" + g.h5Entry;
                } else {
                    src = "/h5/" + GameStore.safeId(g.id) + "/" + g.h5Entry;
                }
                html = PlayPage.h5Html(g, src);
            } else {
                html = PlayPage.swfHtml(g, "/g/" + GameStore.safeId(g.id) + "/" + g.entryFile);
            }
            sendBytes(out, 200, "text/html; charset=utf-8", html.getBytes(StandardCharsets.UTF_8), headOnly);
            return;
        }
        if (path.startsWith("/g/")) {
            String rest = path.substring(3);
            int slash = rest.indexOf('/');
            if (slash <= 0) {
                sendText(out, 404, "Not Found");
                return;
            }
            String id = rest.substring(0, slash);
            String rel = rest.substring(slash + 1);
            if (rel.contains("..")) {
                sendText(out, 400, "Bad path");
                return;
            }
            File f = store.file(id, rel);
            if (f == null || !f.isFile()) {
                sendText(out, 404, "Not Found");
                return;
            }
            sendFile(out, f, mimeOf(rel), headOnly);
            return;
        }
        if (path.startsWith("/r/")) {
            String name = path.substring(3);
            if (name.contains("..") || name.contains("/") || name.isEmpty()) {
                sendText(out, 400, "Bad path");
                return;
            }
            AssetManager am = ctx.getAssets();
            try {
                InputStream is = am.open("ruffle/" + name);
                byte[] data = GameStore.readBytes(is);
                try { is.close(); } catch (Exception ignored) {}
                sendBytes(out, 200, mimeOf(name), data, headOnly);
            } catch (Exception e) {
                sendText(out, 404, "Not Found");
            }
            return;
        }
        if (path.startsWith("/h5/")) {
            // H5 本地镜像：/h5/<id>/<host>/<path>
            String rest = path.substring(4);
            int slash = rest.indexOf('/');
            if (slash <= 0) {
                sendText(out, 404, "Not Found");
                return;
            }
            String id = rest.substring(0, slash);
            String rel = rest.substring(slash + 1);
            if (rel.contains("..")) {
                sendText(out, 400, "Bad path");
                return;
            }
            File f = store.file(id, "h5/" + rel);
            if (f == null || !f.isFile()) {
                // SPA 兜底：没有扩展名的路径返回入口页
                File idx = store.file(id, "h5/" + rel + "/index.html");
                if (idx != null && idx.isFile()) {
                    sendFile(out, idx, "text/html; charset=utf-8", headOnly);
                    return;
                }
                sendText(out, 404, "Not Found");
                return;
            }
            sendFile(out, f, mimeOf(rel), headOnly);
            return;
        }
        sendText(out, 404, "Not Found");
    }

    // ------------------------------------------------------------------
    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) != -1) {
            if (c == '\n') break;
            if (c != '\r') bo.write(c);
            if (bo.size() > 16384) break;
        }
        if (c == -1 && bo.size() == 0) return null;
        return new String(bo.toByteArray(), StandardCharsets.ISO_8859_1);
    }

    private static String mimeOf(String name) {
        String n = name == null ? "" : name.toLowerCase(Locale.ROOT);
        if (n.endsWith(".html") || n.endsWith(".htm")) return "text/html; charset=utf-8";
        if (n.endsWith(".js")) return "application/javascript; charset=utf-8";
        if (n.endsWith(".wasm")) return "application/wasm";
        if (n.endsWith(".json")) return "application/json; charset=utf-8";
        if (n.endsWith(".css")) return "text/css; charset=utf-8";
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".jpg") || n.endsWith(".jpeg")) return "image/jpeg";
        if (n.endsWith(".gif")) return "image/gif";
        if (n.endsWith(".svg")) return "image/svg+xml";
        if (n.endsWith(".mp3")) return "audio/mpeg";
        if (n.endsWith(".wav")) return "audio/wav";
        if (n.endsWith(".ogg")) return "audio/ogg";
        if (n.endsWith(".mp4")) return "video/mp4";
        if (n.endsWith(".webm")) return "video/webm";
        if (n.endsWith(".swf")) return "application/x-shockwave-flash";
        if (n.endsWith(".xml")) return "application/xml; charset=utf-8";
        return "application/octet-stream";
    }

    private static void sendText(OutputStream out, int code, String text) throws IOException {
        sendBytes(out, code, "text/plain; charset=utf-8", text.getBytes(StandardCharsets.UTF_8), false);
    }

    private static void sendBytes(OutputStream out, int code, String mime, byte[] data, boolean headOnly) throws IOException {
        String head = "HTTP/1.1 " + code + " " + statusText(code) + "\r\n"
                + "Content-Type: " + mime + "\r\n"
                + "Content-Length: " + data.length + "\r\n"
                + "Cache-Control: no-store\r\n"
                + "Access-Control-Allow-Origin: *\r\n"
                + "Connection: close\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.ISO_8859_1));
        if (!headOnly) out.write(data);
        out.flush();
    }

    private static void sendFile(OutputStream out, File f, String mime, boolean headOnly) throws IOException {
        long len = f.length();
        String head = "HTTP/1.1 200 OK\r\n"
                + "Content-Type: " + mime + "\r\n"
                + "Content-Length: " + len + "\r\n"
                + "Cache-Control: no-store\r\n"
                + "Access-Control-Allow-Origin: *\r\n"
                + "Connection: close\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.ISO_8859_1));
        if (!headOnly) {
            FileInputStream in = new FileInputStream(f);
            try {
                byte[] buf = new byte[32768];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            } finally {
                try { in.close(); } catch (Exception ignored) {}
            }
        }
        out.flush();
    }

    private static String statusText(int code) {
        if (code == 200) return "OK";
        if (code == 400) return "Bad Request";
        if (code == 404) return "Not Found";
        if (code == 405) return "Method Not Allowed";
        return "Error";
    }

    private static void closeQuietly(Socket s) {
        try { if (s != null) s.close(); } catch (Exception ignored) {}
    }
}

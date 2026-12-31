package com.flashnest.android;

import org.json.JSONObject;

/** 一款已保存到本地的游戏（SWF 或 H5）。 */
public class Game {
    public String id = "";
    public String title = "";
    public String site = "";
    public String pageUrl = "";
    /** swf 或 h5 */
    public String kind = "swf";
    /** SWF 文件名（kind=swf 时） */
    public String entryFile = "game.swf";
    /** H5 入口在本地镜像里的相对路径（kind=h5 时） */
    public String h5Entry = "";
    /** H5 入口的原始 URL（离线播放时用它伪装成原域名，让外壳域名校验通过） */
    public String h5Url = "";
    public String coverFile = "";
    public long size = 0;
    public long createdAt = 0;
    public long lastPlayedAt = 0;
    public int width = 0;
    public int height = 0;
    public String guide = "";

    public JSONObject toJson() {
        try {
            JSONObject o = new JSONObject();
            o.put("id", id);
            o.put("title", title);
            o.put("site", site);
            o.put("pageUrl", pageUrl);
            o.put("kind", kind);
            o.put("entryFile", entryFile);
            o.put("h5Entry", h5Entry);
            o.put("h5Url", h5Url);
            o.put("coverFile", coverFile);
            o.put("size", size);
            o.put("createdAt", createdAt);
            o.put("lastPlayedAt", lastPlayedAt);
            o.put("width", width);
            o.put("height", height);
            o.put("guide", guide);
            return o;
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    public static Game fromJson(JSONObject o) {
        Game g = new Game();
        if (o == null) return g;
        g.id = o.optString("id", "");
        g.title = o.optString("title", "");
        g.site = o.optString("site", "");
        g.pageUrl = o.optString("pageUrl", "");
        g.kind = o.optString("kind", "swf");
        g.entryFile = o.optString("entryFile", "game.swf");
        g.h5Entry = o.optString("h5Entry", "");
        g.h5Url = o.optString("h5Url", "");
        g.coverFile = o.optString("coverFile", "");
        g.size = o.optLong("size", 0);
        g.createdAt = o.optLong("createdAt", 0);
        g.lastPlayedAt = o.optLong("lastPlayedAt", 0);
        g.width = o.optInt("width", 0);
        g.height = o.optInt("height", 0);
        g.guide = o.optString("guide", "");
        return g;
    }
}

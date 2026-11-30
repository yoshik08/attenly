package xyz.yoshik.attenly;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

/** What the web app handed over (config), the widget's figures (data) and the last sync problem. */
final class Store {
    private Store() {}

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("attenly", Context.MODE_PRIVATE);
    }

    static JSONObject config(Context c) {
        try {
            return new JSONObject(prefs(c).getString("config", "{}"));
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    static void setConfig(Context c, JSONObject o) {
        prefs(c).edit().putString("config", o.toString()).apply();
    }

    static String mode(Context c) {
        return config(c).optString("mode", "off");
    }

    static JSONObject data(Context c) {
        String s = prefs(c).getString("data", null);
        if (s == null) return null;
        try {
            return new JSONObject(s);
        } catch (Exception e) {
            return null;
        }
    }

    static void setData(Context c, JSONObject d) {
        if (d == null) prefs(c).edit().remove("data").apply();
        else prefs(c).edit().putString("data", d.toString()).apply();
    }

    static String status(Context c) {
        return prefs(c).getString("status", null);
    }

    static void setStatus(Context c, String s) {
        if (s == null) prefs(c).edit().remove("status").apply();
        else prefs(c).edit().putString("status", s).apply();
    }

    static String ago(long t) {
        if (t <= 0) return "not synced";
        long m = Math.max(0, (System.currentTimeMillis() - t) / 60000);
        if (m < 1) return "just now";
        if (m < 60) return m + "m ago";
        long h = Math.round(m / 60.0);
        return h < 48 ? h + "h ago" : Math.round(h / 24.0) + "d ago";
    }
}

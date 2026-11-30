package xyz.yoshik.attenly;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.text.TextPaint;
import android.text.TextUtils;

import org.json.JSONArray;
import org.json.JSONObject;

/** Draws the widget: header, then up to 8 courses in two columns of name, figure and bar. */
final class WidgetRenderer {
    private WidgetRenderer() {}

    static Bitmap render(JSONObject d, String status, boolean signedOut, int w, int h, float dp) {
        Bitmap bmp = Bitmap.createBitmap(Math.max(w, 1), Math.max(h, 1), Bitmap.Config.ARGB_8888);
        Canvas cv = new Canvas(bmp);
        Paint bg = new Paint(Paint.ANTI_ALIAS_FLAG);
        bg.setShader(new LinearGradient(0, 0, 0, h, 0xFF141417, 0xFF050506, Shader.TileMode.CLAMP));
        float r = 22 * dp;
        cv.drawRoundRect(new RectF(0, 0, w, h), r, r, bg);
        Paint edge = new Paint(Paint.ANTI_ALIAS_FLAG);
        edge.setStyle(Paint.Style.STROKE);
        edge.setStrokeWidth(Math.max(1, dp * 0.75f));
        edge.setColor(0x14FFFFFF);
        cv.drawRoundRect(new RectF(0.5f, 0.5f, w - 0.5f, h - 0.5f), r, r, edge);

        float pad = 16 * dp;
        TextPaint title = text(0xFFF5F5F7, 14 * dp, Typeface.create("sans-serif-medium", Typeface.BOLD));
        float headBase = pad + 12 * dp;
        cv.drawText("Attenly", pad, headBase, title);

        String sub = status != null ? status : d != null ? Store.ago(d.optLong("syncedAt", 0)) : "";
        TextPaint subP = text(status != null ? 0xFFFF7A70 : 0xFF6E6E75, 11 * dp, Typeface.create("sans-serif", Typeface.NORMAL));
        subP.setTextAlign(Paint.Align.RIGHT);
        float subRight = w - pad - 26 * dp; // room for the sync button
        float subMax = subRight - pad - title.measureText("Attenly") - 12 * dp;
        cv.drawText(TextUtils.ellipsize(sub, subP, Math.max(0, subMax), TextUtils.TruncateAt.END).toString(), subRight, headBase, subP);

        JSONArray cs = d != null ? d.optJSONArray("courses") : null;
        float top = headBase + 12 * dp, bottom = h - pad + 2 * dp;
        if (cs == null || cs.length() == 0) {
            TextPaint p = text(0xFF8B8B92, 13 * dp, Typeface.create("sans-serif", Typeface.NORMAL));
            p.setTextAlign(Paint.Align.CENTER);
            cv.drawText(signedOut ? "Open Attenly to sign in" : "Syncing your attendance…", w / 2f, (top + bottom) / 2f + 4 * dp, p);
            return bmp;
        }

        int n = Math.min(cs.length(), 8);
        int rows = (n + 1) / 2;
        float gap = 18 * dp, cw = (w - pad * 2 - gap) / 2f, rh = (bottom - top) / rows;
        float fs = Math.min(15 * dp, rh * 0.42f);
        float bh = Math.max(3 * dp, Math.min(5 * dp, rh * 0.14f));
        int target = d.optInt("target", 85);
        TextPaint nameP = text(0xFFA3A3A9, fs * 0.82f, Typeface.create("sans-serif-medium", Typeface.NORMAL));
        TextPaint pctP = text(0xFFFFFFFF, fs, Typeface.create("sans-serif", Typeface.BOLD));
        pctP.setTextAlign(Paint.Align.RIGHT);
        Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);

        for (int i = 0; i < n; i++) {
            JSONObject c = cs.optJSONObject(i);
            if (c == null) continue;
            float x = pad + (i % 2) * (cw + gap);
            float block = fs + 6 * dp + bh;
            float y = top + (i / 2) * rh + (rh - block) / 2f;
            int col = parse(c.optString("c"), 0xFF8B8B92);
            String pct = c.isNull("p") ? "–" : c.optInt("p") + "%";
            pctP.setColor(col);
            float pw = pctP.measureText(pct);
            float base = y + fs * 0.85f;
            cv.drawText(pct, x + cw, base, pctP);
            String name = TextUtils.ellipsize(c.optString("t"), nameP, Math.max(0, cw - pw - 8 * dp), TextUtils.TruncateAt.END).toString();
            cv.drawText(name, x, base, nameP);

            float by = y + fs + 6 * dp;
            fill.setColor(0x16FFFFFF);
            cv.drawRoundRect(new RectF(x, by, x + cw, by + bh), bh / 2, bh / 2, fill);
            if (!c.isNull("p")) {
                float frac = Math.max(0, Math.min(100, c.optInt("p"))) / 100f;
                fill.setColor(col);
                cv.drawRoundRect(new RectF(x, by, x + Math.max(bh, cw * frac), by + bh), bh / 2, bh / 2, fill);
            }
            float tx = x + cw * target / 100f;
            fill.setColor(0x8CFFFFFF);
            cv.drawRect(tx - 0.75f * dp, by - 2 * dp, tx + 0.75f * dp, by + bh + 2 * dp, fill);
        }
        return bmp;
    }

    private static TextPaint text(int color, float size, Typeface tf) {
        TextPaint p = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        p.setColor(color);
        p.setTextSize(size);
        p.setTypeface(tf);
        return p;
    }

    private static int parse(String hex, int fallback) {
        try {
            return Color.parseColor(hex);
        } catch (Exception e) {
            return fallback;
        }
    }
}

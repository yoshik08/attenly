package xyz.yoshik.attenly;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.graphics.Bitmap;
import android.os.Bundle;
import android.widget.RemoteViews;

/** The home-screen widget: Attenly's two columns of bars, a sync button, tap to open the app. */
public class AttenlyWidget extends AppWidgetProvider {

    static void refreshAll(Context c) {
        AppWidgetManager m = AppWidgetManager.getInstance(c);
        if (m == null) return;
        for (int id : m.getAppWidgetIds(new ComponentName(c, AttenlyWidget.class))) update(c, m, id);
    }

    @Override
    public void onUpdate(Context c, AppWidgetManager m, int[] ids) {
        for (int id : ids) update(c, m, id);
        if (!"off".equals(Store.mode(c))) SyncService.start(c, false);
    }

    @Override
    public void onAppWidgetOptionsChanged(Context c, AppWidgetManager m, int id, Bundle options) {
        update(c, m, id);
    }

    static void update(Context c, AppWidgetManager m, int id) {
        Bundle o = m.getAppWidgetOptions(id);
        int wDp = o.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0);
        int hDp = o.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0);
        if (wDp <= 0) wDp = 320;
        if (hDp <= 0) hDp = 160;
        float density = c.getResources().getDisplayMetrics().density;
        // Keep the bitmap within what a launcher accepts over IPC.
        float scale = Math.min(density, 1100f / Math.max(wDp, hDp));
        Bitmap b = WidgetRenderer.render(Store.data(c), Store.status(c), "off".equals(Store.mode(c)),
                Math.round(wDp * scale), Math.round(hDp * scale), scale);
        RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.widget);
        v.setImageViewBitmap(R.id.widget_image, b);
        v.setOnClickPendingIntent(R.id.widget_image, SyncService.openIntent(c));
        v.setOnClickPendingIntent(R.id.widget_sync, SyncService.syncIntent(c));
        m.updateAppWidget(id, v);
    }
}

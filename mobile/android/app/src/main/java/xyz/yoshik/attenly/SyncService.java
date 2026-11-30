package xyz.yoshik.attenly;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Syncs every 3 minutes while the phone is awake, as a foreground service whose ongoing
 * notification shows the figures. Signed in without Google it pulls the ERP itself through
 * /api/local/widget; with Google it reads the account's live widget link.
 */
public class SyncService extends Service {
    static final String ACTION_SYNC = "xyz.yoshik.attenly.SYNC";
    static final long INTERVAL = 3 * 60 * 1000L;
    private static final String CHANNEL = "sync";
    private static final int NOTIF = 1;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService pool = Executors.newSingleThreadExecutor();
    private final AtomicBoolean busy = new AtomicBoolean();
    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            syncNow();
            handler.postDelayed(this, INTERVAL);
        }
    };

    static void start(Context c, boolean now) {
        Intent i = new Intent(c, SyncService.class);
        if (now) i.setAction(ACTION_SYNC);
        try {
            ContextCompat.startForegroundService(c, i);
        } catch (Exception ignored) {
            // Android refuses a start from the background; the next app open or widget tap restarts it.
        }
    }

    static void stop(Context c) {
        c.stopService(new Intent(c, SyncService.class));
    }

    static PendingIntent syncIntent(Context c) {
        Intent i = new Intent(c, SyncService.class).setAction(ACTION_SYNC);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        return Build.VERSION.SDK_INT >= 26 ? PendingIntent.getForegroundService(c, 1, i, flags) : PendingIntent.getService(c, 1, i, flags);
    }

    static PendingIntent openIntent(Context c) {
        Intent i = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(c, 0, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Live attendance", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Your attendance, refreshed every 3 minutes");
            ch.setShowBadge(false);
            getSystemService(NotificationManager.class).createNotificationChannel(ch);
        }
        int type = Build.VERSION.SDK_INT >= 34 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE : 0;
        ServiceCompat.startForeground(this, NOTIF, build(), type);
        handler.post(tick);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if ("off".equals(Store.mode(this))) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (intent != null && ACTION_SYNC.equals(intent.getAction())) syncNow();
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        pool.shutdownNow();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void syncNow() {
        if ("off".equals(Store.mode(this))) {
            stopSelf();
            return;
        }
        if (!busy.compareAndSet(false, true)) return;
        refreshUi();
        pool.execute(() -> {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            PowerManager.WakeLock lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "attenly:sync");
            lock.acquire(5 * 60 * 1000L);
            try {
                runSync();
            } catch (Exception e) {
                Store.setStatus(this, "Couldn’t reach Attenly");
            } finally {
                if (lock.isHeld()) lock.release();
                busy.set(false);
                handler.post(this::refreshUi);
            }
        });
    }

    private void runSync() throws Exception {
        JSONObject cfg = Store.config(this);
        String mode = cfg.optString("mode");
        JSONObject d;
        if ("local".equals(mode)) {
            JSONObject body = new JSONObject();
            body.put("key", cfg.optString("key"));
            if (cfg.has("erp") && !cfg.isNull("erp")) body.put("erp", cfg.get("erp"));
            if (cfg.has("term") && !cfg.isNull("term")) body.put("term", cfg.get("term"));
            if (cfg.has("settings")) body.put("settings", cfg.get("settings"));
            HttpURLConnection h = open(cfg.optString("base") + "/api/local/widget");
            h.setRequestMethod("POST");
            h.setDoOutput(true);
            h.setRequestProperty("Content-Type", "application/json");
            try (OutputStream os = h.getOutputStream()) {
                os.write(body.toString().getBytes(StandardCharsets.UTF_8));
            }
            int code = h.getResponseCode();
            String erp = h.getHeaderField("X-Attenly-Erp");
            if (erp != null) {
                JSONObject now = Store.config(this);
                now.put("erp", erp);
                Store.setConfig(this, now);
                Store.prefs(this).edit().putLong("erpAt", System.currentTimeMillis()).apply();
            }
            d = new JSONObject(read(code >= 400 ? h.getErrorStream() : h.getInputStream()));
        } else if ("live".equals(mode)) {
            String url = cfg.optString("url", "");
            if (url.isEmpty() || "null".equals(url)) return;
            HttpURLConnection h = open(url);
            int code = h.getResponseCode();
            d = new JSONObject(read(code >= 400 ? h.getErrorStream() : h.getInputStream()));
        } else {
            return;
        }
        if (d.optJSONArray("courses") != null) {
            Store.setData(this, d);
            Store.setStatus(this, null);
        } else {
            Store.setStatus(this, d.optString("error", "Sync didn’t finish"));
        }
    }

    private static HttpURLConnection open(String url) throws Exception {
        HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
        h.setConnectTimeout(20000);
        h.setReadTimeout(290000);
        h.setRequestProperty("Accept", "application/json");
        h.setUseCaches(false);
        return h;
    }

    private static String read(InputStream in) throws Exception {
        if (in == null) return "{}";
        try (InputStream is = in) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString("UTF-8");
        }
    }

    private void refreshUi() {
        try {
            NotificationManagerCompat.from(this).notify(NOTIF, build());
        } catch (SecurityException ignored) {
            // No notification permission: the service still runs, just silently.
        }
        AttenlyWidget.refreshAll(this);
    }

    private Notification build() {
        JSONObject d = Store.data(this);
        String title = "Attenly";
        StringBuilder text = new StringBuilder();
        if (d == null) {
            text.append("Waiting for the first sync");
        } else {
            title = "Attenly · " + Store.ago(d.optLong("syncedAt", 0));
            JSONArray cs = d.optJSONArray("courses");
            for (int i = 0; cs != null && i < cs.length(); i++) {
                JSONObject c = cs.optJSONObject(i);
                if (c == null) continue;
                if (text.length() > 0) text.append(" · ");
                text.append(c.optString("t")).append(' ').append(c.isNull("p") ? "–" : c.optInt("p") + "%");
            }
        }
        if (busy.get()) title += " · syncing…";
        String st = Store.status(this);
        String body = st != null ? st + "\n" + text : text.toString();
        return new NotificationCompat.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_attenly)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setColor(0xFF5AA7FF)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setSilent(true)
                .setShowWhen(false)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setCategory(NotificationCompat.CATEGORY_STATUS)
                .setContentIntent(openIntent(this))
                .addAction(0, "Sync now", syncIntent(this))
                .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
                .build();
    }
}

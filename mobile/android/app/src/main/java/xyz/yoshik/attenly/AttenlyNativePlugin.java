package xyz.yoshik.attenly;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

/** The web app's handle on the phone: Capacitor.Plugins.AttenlyNative.configure({...}). */
@CapacitorPlugin(name = "AttenlyNative")
public class AttenlyNativePlugin extends Plugin {

    @PluginMethod
    public void configure(PluginCall call) {
        Context c = getContext();
        try {
            JSONObject cfg = new JSONObject(call.getData().toString());
            JSONObject data = cfg.optJSONObject("data");
            cfg.remove("data");
            String mode = cfg.optString("mode", "off");
            JSONObject old = Store.config(c);
            // Keep the ERP session the background sync renewed if the page still holds an older one.
            if ("local".equals(mode) && cfg.optString("key").equals(old.optString("key")) && old.has("erp") && !old.isNull("erp")
                    && Store.prefs(c).getLong("erpAt", 0) > System.currentTimeMillis() - 10 * 60000) {
                cfg.put("erp", old.get("erp"));
            }
            Store.setConfig(c, cfg);
            if ("off".equals(mode)) {
                Store.setData(c, null);
                Store.setStatus(c, null);
                SyncService.stop(c);
            } else {
                JSONObject have = Store.data(c);
                if (data != null && data.optJSONArray("courses") != null && data.optJSONArray("courses").length() > 0
                        && (have == null || data.optLong("syncedAt", 0) >= have.optLong("syncedAt", 0))) {
                    Store.setData(c, data);
                }
                askForNotifications();
                SyncService.start(c, false);
            }
            AttenlyWidget.refreshAll(c);
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage());
        }
    }

    private void askForNotifications() {
        if (Build.VERSION.SDK_INT < 33 || getActivity() == null) return;
        Context c = getContext();
        if (ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return;
        if (Store.prefs(c).getBoolean("askedNotif", false)) return;
        Store.prefs(c).edit().putBoolean("askedNotif", true).apply();
        ActivityCompat.requestPermissions(getActivity(), new String[] { Manifest.permission.POST_NOTIFICATIONS }, 7);
    }
}

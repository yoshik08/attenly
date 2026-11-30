package xyz.yoshik.attenly;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Restarts the 3-minute sync after a reboot or an app update. */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent intent) {
        if (!"off".equals(Store.mode(c))) SyncService.start(c, false);
        AttenlyWidget.refreshAll(c);
    }
}

package xyz.yoshik.attenly;

import android.os.Bundle;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AttenlyNativePlugin.class);
        super.onCreate(savedInstanceState);
        if (!"off".equals(Store.mode(this))) SyncService.start(this, false);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        WebView wv = getBridge() != null ? getBridge().getWebView() : null;
        if (wv != null && wv.canGoBack()) wv.goBack();
        else super.onBackPressed();
    }
}

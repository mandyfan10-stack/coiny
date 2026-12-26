package com.coingram.chat;

import com.getcapacitor.BridgeActivity;
import androidx.activity.OnBackPressedCallback;
import androidx.lifecycle.Lifecycle;

import android.os.Bundle;
import android.webkit.WebView;
import android.graphics.Color;
import android.os.Build;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        
        // Disable the overscroll bounce/stretch effect
        WebView webView = getBridge().getWebView();
        if (webView != null) {
            webView.setOverScrollMode(WebView.OVER_SCROLL_NEVER);
        }

        // Enable edge-to-edge transparent system bars (eliminates grey/black status/navigation bar zones)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            Window window = getWindow();
            window.clearFlags(WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS);
            window.clearFlags(WindowManager.LayoutParams.FLAG_TRANSLUCENT_NAVIGATION);
            window.getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE |
                View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN |
                View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
            );
            window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
            window.setStatusBarColor(Color.TRANSPARENT);
            window.setNavigationBarColor(Color.TRANSPARENT);
        }
        // AndroidX bridges both legacy Back and Android 16 predictive Back.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            private boolean pending;

            private void delegateBack() {
                setEnabled(false);
                try {
                    getOnBackPressedDispatcher().onBackPressed();
                } finally {
                    setEnabled(true);
                }
            }

            @Override
            public void handleOnBackPressed() {
                if (pending) return;
                WebView view = getBridge() != null ? getBridge().getWebView() : null;
                if (view == null) {
                    delegateBack();
                    return;
                }
                pending = true;
                view.evaluateJavascript(
                    "(typeof window.handleAndroidBackButton === 'function' && window.handleAndroidBackButton() === true)",
                    handled -> {
                        pending = false;
                        if (!isFinishing() && !isDestroyed() && !"true".equals(handled)
                            && getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.STARTED)) {
                            delegateBack();
                        }
                    }
                );
            }
        });
    }
}

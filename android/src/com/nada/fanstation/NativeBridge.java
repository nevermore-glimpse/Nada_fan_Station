package com.nada.fanstation;

import android.webkit.JavascriptInterface;

/** 暴露给 H5 的原生桥：window.nadaNative.openUrl / copyText / downloadUpdate */
public class NativeBridge {

    private final MainActivity activity;

    public NativeBridge(MainActivity activity) {
        this.activity = activity;
    }

    @JavascriptInterface
    public String getPlatform() {
        return "android";
    }

    @JavascriptInterface
    public void openUrl(String url) {
        if (url != null && !url.isEmpty()) {
            activity.openExternalUrl(url);
        }
    }

    @JavascriptInterface
    public void copyText(String text) {
        activity.copyClipboard(text);
    }

    @JavascriptInterface
    public String downloadUpdate(String url, String fileName) {
        return activity.beginUpdate(url, fileName);
    }
}

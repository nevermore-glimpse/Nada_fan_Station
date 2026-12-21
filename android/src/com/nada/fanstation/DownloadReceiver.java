package com.nada.fanstation;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.app.DownloadManager;

/** DownloadManager 下载完成广播接收器（独立顶层类，保持与旧版构建工具 d8 兼容） */
public class DownloadReceiver extends BroadcastReceiver {

    private final MainActivity activity;

    public DownloadReceiver(MainActivity activity) {
        this.activity = activity;
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        long id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1);
        if (activity != null) {
            activity.handleDownloadComplete(id);
        }
    }
}

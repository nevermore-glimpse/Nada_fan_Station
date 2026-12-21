package com.nada.fanstation;

import android.app.Activity;
import android.app.DownloadManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.view.KeyEvent;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.util.ArrayList;
import java.util.List;

public class MainActivity extends Activity {

    private WebView web;
    private DownloadReceiver downloadReceiver;
    private long currentDownloadId = -1;
    private final List<String> pendingUrls = new ArrayList<>();
    private int pendingIndex = 0;
    private String pendingFileName = "NadaFanStation-update.apk";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        web.addJavascriptInterface(new NativeBridge(this), "nadaNative");

        web.setWebViewClient(new WebViewClient());
        web.setWebChromeClient(new WebChromeClient());
        web.loadUrl("file:///android_asset/www/index.html");
        setContentView(web);

        // 自动更新：监听 DownloadManager 下载完成 → 拉起系统安装器
        downloadReceiver = new DownloadReceiver(this);
        IntentFilter filter = new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE);
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(downloadReceiver, filter, Context.RECEIVER_EXPORTED);
        } else {
            registerReceiver(downloadReceiver, filter);
        }
    }

    void toastMsg(final String msg) {
        runOnUiThread(() -> Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show());
    }

    void openExternalUrl(final String url) {
        runOnUiThread(() -> {
            try {
                Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(i);
            } catch (Exception e) {
                toastMsg("无法打开链接");
            }
        });
    }

    void copyClipboard(final String text) {
        runOnUiThread(() -> {
            try {
                ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                cm.setPrimaryClip(ClipData.newPlainText("nada", text == null ? "" : text));
            } catch (Exception e) {
                toastMsg("复制失败");
            }
        });
    }

    /** 由原生桥调用：准备并开始下载更新包；直连失败自动切换代理线路重试 */
    String beginUpdate(final String url, final String fileName) {
        if (url == null || url.isEmpty()) return "下载地址为空";
        final String name = (fileName == null || fileName.isEmpty())
                ? "NadaFanStation-update.apk"
                : fileName.replaceAll("[\\\\/:*?\"<>|]", "_");
        runOnUiThread(() -> {
            pendingUrls.clear();
            pendingUrls.add(url);
            // 直连 GitHub 失败时自动切换代理线路重试
            if (!url.startsWith("https://gh-proxy.com/")) {
                pendingUrls.add("https://gh-proxy.com/" + url);
                pendingUrls.add("https://v4.gh-proxy.org/" + url);
                pendingUrls.add("https://v6.gh-proxy.org/" + url);
            }
            pendingFileName = name;
            pendingIndex = 0;
            startNextDownload();
        });
        return "已开始下载 " + name + "，完成后将自动打开安装";
    }

    private void startNextDownload() {
        if (pendingIndex >= pendingUrls.size()) {
            toastMsg("自动下载失败，请改用夸克/百度网盘或 GitHub 链接");
            return;
        }
        final int attempt = pendingIndex++;
        String url = pendingUrls.get(attempt);
        try {
            DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
            DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
            req.setTitle(pendingFileName);
            req.setDescription("呐喊同人站更新包");
            req.setMimeType("application/vnd.android.package-archive");
            req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            // 每次重试使用不同文件名，避免失败残留文件同名冲突
            req.setDestinationInExternalFilesDir(
                    MainActivity.this,
                    Environment.DIRECTORY_DOWNLOADS,
                    "update-" + attempt + "-" + pendingFileName
            );
            currentDownloadId = dm.enqueue(req);
            toastMsg("开始下载 " + pendingFileName + (attempt > 0 ? "（备用线路）" : ""));
        } catch (Exception e) {
            startNextDownload();
        }
    }

    /** DownloadReceiver 回调（主线程） */
    void handleDownloadComplete(long id) {
        if (id == -1 || id != currentDownloadId) return;
        DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
        DownloadManager.Query q = new DownloadManager.Query().setFilterById(id);
        Cursor c = null;
        try {
            c = dm.query(q);
            if (c != null && c.moveToFirst()) {
                int status = c.getInt(c.getColumnIndex(DownloadManager.COLUMN_STATUS));
                if (status == DownloadManager.STATUS_SUCCESSFUL) {
                    currentDownloadId = -1;
                    Uri uri = dm.getUriForDownloadedFile(id);
                    installApk(uri);
                } else if (status == DownloadManager.STATUS_FAILED) {
                    currentDownloadId = -1;
                    startNextDownload();
                }
            }
        } catch (Exception e) {
            toastMsg("下载状态检查失败：" + e.getMessage());
        } finally {
            if (c != null) c.close();
        }
    }

    private void installApk(Uri uri) {
        try {
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(uri, "application/vnd.android.package-archive");
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(i);
            toastMsg("下载完成，请按提示安装");
        } catch (Exception e) {
            toastMsg("已下载完成，但无法自动打开安装器：" + e.getMessage());
        }
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK && web != null && web.canGoBack()) {
            web.goBack();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onDestroy() {
        if (downloadReceiver != null) {
            try { unregisterReceiver(downloadReceiver); } catch (Exception ignored) { }
        }
        if (web != null) {
            web.destroy();
        }
        super.onDestroy();
    }
}

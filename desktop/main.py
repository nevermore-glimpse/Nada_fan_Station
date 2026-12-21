# -*- coding: utf-8 -*-
"""呐喊同人站 桌面端（Windows 便携版）
基于 pywebview + Edge WebView2 运行时，加载与网页/手机端完全相同的 H5 应用。

除界面外壳外，还通过 pywebview 的 JS API 提供两项原生能力：
  · open_url(url)              —— 用系统默认浏览器打开链接
  · download_update(url, name) —— 自动更新：从 GitHub Release 下载 exe 到「下载」目录并运行
"""
import os
import sys
import json
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path

import webview

APP_VERSION = "1.2.0"
DOWNLOAD_MIRRORS = (
    "",                           # 直连 GitHub
    "https://gh-proxy.com/",      # 代理线路（国内直连 GitHub 可能失败）
    "https://v4.gh-proxy.org/",
    "https://v6.gh-proxy.org/",
)
UA = f"NadaFanStation-Desktop/{APP_VERSION}"


def resource_path(rel: str) -> str:
    """兼容 PyInstaller onefile 解包目录"""
    base = getattr(sys, '_MEIPASS', os.path.dirname(os.path.abspath(__file__)))
    return os.path.join(base, rel)


class Api:
    def __init__(self):
        self._window = None

    def attach(self, window):
        self._window = window

    def _notify(self, msg: str):
        """把下载进度/结果回显到页面 Toast（页面未就绪时忽略）"""
        if not self._window:
            return
        try:
            text = json.dumps(str(msg), ensure_ascii=False)
            self._window.evaluate_js(
                f"window.toast ? toast({text}) : 0"
            )
        except Exception:
            pass

    def open_url(self, url: str):
        if url:
            try:
                webbrowser.open(str(url))
            except Exception:
                pass
        return "ok"

    def download_update(self, url: str, filename: str = ""):
        """异步下载更新安装包；完成后自动运行。立即返回，避免阻塞 JS 调用。"""
        if not url:
            return "下载地址为空"
        safe = os.path.basename(str(filename or "NadaFanStation-update.exe").replace("\\", "/"))
        safe = "".join(c for c in safe if c not in '<>:"|?*').strip() or "NadaFanStation-update.exe"
        threading.Thread(target=self._download_and_run, args=(str(url), safe), daemon=True).start()
        return f"已开始下载 {safe}，完成后将自动运行"

    def _download_and_run(self, url: str, filename: str):
        download_dir = Path.home() / "Downloads"
        try:
            download_dir.mkdir(parents=True, exist_ok=True)
        except Exception:
            download_dir = Path(os.environ.get("TEMP", "."))
        target = download_dir / filename
        if target.exists():
            try:
                target.unlink()
            except Exception:
                target = download_dir / f"{target.stem}-{int(time.time())}{target.suffix}"
        tmp = target.with_suffix(target.suffix + ".part")
        errors = []
        for prefix in DOWNLOAD_MIRRORS:
            full = (prefix + url) if prefix else url
            try:
                self._notify(f"正在下载 {filename}…")
                req = urllib.request.Request(full, headers={"User-Agent": UA})
                with urllib.request.urlopen(req, timeout=30) as resp, open(tmp, "wb") as f:
                    total = int(resp.headers.get("Content-Length") or 0)
                    got = 0
                    last_notice = 0.0
                    while True:
                        chunk = resp.read(262144)
                        if not chunk:
                            break
                        f.write(chunk)
                        got += len(chunk)
                        if total > 0 and time.time() - last_notice > 1.5:
                            last_notice = time.time()
                            pct = min(99, int(got * 100 / total))
                            self._notify(f"正在下载 {filename}… {pct}%")
                if tmp.stat().st_size < 1024:
                    raise ValueError("downloaded file too small")
                os.replace(tmp, target)
                self._notify("下载完成，正在启动安装程序…")
                os.startfile(str(target))
                return
            except Exception as e:
                errors.append(f"{prefix or 'direct'}: {e}")
                try:
                    if tmp.exists():
                        tmp.unlink()
                except Exception:
                    pass
        self._notify("自动下载失败，请改用夸克/百度网盘或 GitHub 链接")
        try:
            log_dir = Path(os.environ.get("TEMP", "."))
            (log_dir / "nada-updater-error.log").write_text("\n".join(errors), encoding="utf-8")
        except Exception:
            pass


def main():
    index = resource_path(os.path.join('web', 'index.html'))
    api = Api()
    window = webview.create_window(
        '呐喊同人站',
        index,
        width=430,
        height=780,
        min_size=(360, 640),
        js_api=api,
    )
    api.attach(window)
    webview.start()


if __name__ == '__main__':
    main()

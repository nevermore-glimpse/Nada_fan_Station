# -*- coding: utf-8 -*-
"""呐喊同人站 桌面端（Windows 便携版）
基于 pywebview + Edge WebView2 运行时，加载与网页/手机端完全相同的 H5 应用。
"""
import os
import sys

import webview


def resource_path(rel: str) -> str:
    """兼容 PyInstaller onefile 解包目录"""
    base = getattr(sys, '_MEIPASS', os.path.dirname(os.path.abspath(__file__)))
    return os.path.join(base, rel)


def main():
    index = resource_path(os.path.join('web', 'index.html'))
    webview.create_window(
        '呐喊同人站',
        index,
        width=430,
        height=780,
        min_size=(360, 640),
    )
    webview.start()


if __name__ == '__main__':
    main()

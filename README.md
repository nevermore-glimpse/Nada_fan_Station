# 呐喊同人站 (Nada Fan Station)

> App 作者：玛俐大小姐想让我告白

分享宝可梦同人游戏的移动端资源站。App 为纯静态 H5（零依赖），资源列表启动时自动从本仓库 `recourse/` 文件夹同步。

## App 功能

- **自动同步**：打开 App 自动拉取 `recourse/` 下所有游戏的 `game.json`
- **更新角标**：游戏版本号变化时，列表卡片右上角显示「更新」角标；进入该游戏详情页后角标自动清除
- **搜索 / 标签筛选**：按名称、标签过滤游戏
- **收藏**：本地收藏喜欢的游戏
- **网盘下载**：详情页一键复制提取码并打开网盘链接
- 多端点自动降级（GitHub Pages → jsdelivr → fastly → gcore → testingcf → raw → GitHub API），适配国内网络

## 应用作者

玛俐大小姐想让我告白

## 安装包下载（Release）

| 平台 | 文件 | 说明 |
|---|---|---|
| Windows | `NadaFanStation-Windows-v1.0.0.exe` | 便携单文件（pywebview + Edge WebView2），双击即用，无需安装 |
| Android | `NadaFanStation-Android-v1.0.0.apk` | WebView 壳，Android 7.0+，内置 H5 离线兜底 |

见本仓库 [Releases](https://github.com/nevermore-glimpse/Nada_fan_Station/releases)。

## 双端源码

- `desktop/` — Windows 桌面端（pywebview 壳），`build.bat` 一键打包便携 exe，见 `desktop/main.py`
- `android/` — Android WebView 壳工程，无 Gradle 构建链（aapt2 + d8 + apksigner），见 `android/BUILD.md`

## 使用

直接用浏览器打开 `index.html`，或访问已启用的 GitHub Pages：https://nevermore-glimpse.github.io/Nada_fan_Station/ 。
手机浏览器打开后可选择「添加到主屏幕」，即以独立 App 形式运行（PWA）。

## 如何更新 / 新增游戏资源

1. 在 `recourse/` 下新建以游戏英文/拼音命名的文件夹，例如 `recourse/my-game/`
2. 在文件夹内放入 `game.json`（格式见下方）和 `images/` 截图、封面
3. 修改 `game.json` 中的 `version` 字段即代表发布新版本，用户端会自动标出「更新」
4. （可选）同步更新 `recourse/index.json` 的 games 列表，可加速用户端同步

## game.json 格式

```json
{
  "id": "my-game",                    // 唯一 ID，建议与文件夹同名
  "title": "游戏名称",
  "subtitle": "副标题（可选）",
  "version": "1.0",                   // 版本号，变更即触发用户端更新角标
  "updatedAt": "2026-12-19",
  "tags": ["汉化", "RPG"],
  "cover": "images/cover.png",        // 相对当前文件夹的路径
  "authors": { "original": "原作者", "translation": "汉化者" },
  "description": "简介",
  "features": ["特色1", "特色2"],
  "images": ["images/shot1.png"],     // 截图列表
  "links": [
    { "name": "百度网盘", "url": "https://...", "code": "提取码(可选)" },
    { "name": "夸克网盘", "url": "https://..." }
  ]
}
```

## 目录结构

```
├── index.html          # App 入口
├── app.css / app.js    # 界面与逻辑（零依赖）
├── manifest.json       # PWA 配置
├── .nojekyll           # 禁用 Jekyll，直接发布静态文件
├── assets/icon.svg     # 应用图标
└── recourse/           # 游戏资源（每个游戏一个文件夹）
    ├── index.json      # 游戏文件夹索引（可选加速）
    └── pokemon-dark-light/
        ├── game.json
        └── images/
```

## License

MIT

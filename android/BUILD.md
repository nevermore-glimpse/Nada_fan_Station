# Android 打包说明

无 Gradle 依赖，使用 Android build-tools 34 工具链手工构建。

## 依赖

- JDK 11+（本机已装 JDK 25）
- Android build-tools 34（aapt2/d8/zipalign/apksigner）
- Android platform 34 的 `android.jar`

下载（dl.google.com）：

```
https://dl.google.com/android/repository/build-tools_r34-windows.zip
https://dl.google.com/android/repository/platform-34-ext7_r03.zip
```

## 构建步骤

```bash
BT=<build-tools>/android-14
PLATJAR=<platform>/android-34/android.jar

# 1. 资源
$BT/aapt2.exe compile --dir res -o res.zip
# 2. 链接（含 assets/www 内嵌 H5）
$BT/aapt2.exe link -o base.apk -I $PLATJAR --manifest AndroidManifest.xml \
  -R res.zip -A assets --min-sdk-version 24 --target-sdk-version 34 \
  --version-code 1 --version-name 1.0.0 --auto-add-overlay
# 3. Java → dex
javac --release 11 -classpath $PLATJAR -d classes src/com/nada/fanstation/MainActivity.java
$BT/d8.bat --release --lib $PLATJAR --min-api 24 --output dex classes/com/nada/fanstation/*.class
# 4. dex 打入 apk（zip 追加 classes.dex）
python -c "import zipfile; zipfile.ZipFile('base.apk','a').write('dex/classes.dex','classes.dex',compress_type=zipfile.ZIP_DEFLATED)"
# 5. 对齐 + 签名
$BT/zipalign.exe -f 4 base.apk aligned.apk
keytool -genkeypair -keystore nada.keystore -alias nada -keyalg RSA -keysize 2048 -validity 10000 \
  -storepass <密码> -keypass <密码> -dname "CN=Nada Fan Station, C=CN"
$BT/apksigner.bat sign --ks nada.keystore --ks-pass pass:<密码> --out NadaFanStation-Android-v1.0.0.apk aligned.apk
$BT/apksigner.bat verify NadaFanStation-Android-v1.0.0.apk
```

## 结构

- `AndroidManifest.xml` — com.nada.fanstation，minSdk 24 / target 34，INTERNET 权限
- `src/com/nada/fanstation/MainActivity.java` — WebView 壳，加载 `assets/www/index.html`
- `res/` — 名称与各密度图标

## 内嵌资源

APK 内 `assets/www/` 内嵌了完整 H5（index.html/app.css/app.js），首次打开即有本地兜底数据；联网后自动同步 GitHub 仓库最新资源。

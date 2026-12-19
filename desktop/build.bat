@echo off
rem 呐喊同人站 Windows 便携版打包脚本
rem 依赖: Python 3.13+, pip install pywebview pyinstaller pillow
python -m PyInstaller --noconfirm --onefile --noconsole ^
  --name NadaFanStation ^
  --icon "%~dp0icon.ico" ^
  --add-data "%~dp0..\index.html;web" ^
  --add-data "%~dp0..\app.css;web" ^
  --add-data "%~dp0..\app.js;web" ^
  --add-data "%~dp0..\manifest.json;web" ^
  --add-data "%~dp0..\assets;web\assets" ^
  --distpath "%~dp0dist" ^
  --workpath "%~dp0build" ^
  --specpath "%~dp0build" ^
  "%~dp0main.py"

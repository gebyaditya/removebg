@echo off
cd /d "%~dp0"
echo Menjalankan ChromaKey Studio di http://localhost:8799 ...
start "" http://localhost:8799
python -m http.server 8799 --directory public
pause

@echo off
cd /d "%~dp0"
python -c "import mcp" 2>nul || python -m pip install -q "mcp>=2.0.0"
start "" "http://127.0.0.1:8000"
python -m uvicorn main:app --host 127.0.0.1 --port 8000

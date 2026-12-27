import os
import socket
import subprocess
import sys
import time
import webbrowser

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
os.chdir(ROOT_DIR)

HOST = os.environ.get("HUB_HOST", "127.0.0.1")
PORT = int(os.environ.get("HUB_PORT", "8000"))


def is_port_open(port: int = PORT) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.3)
        return s.connect_ex((HOST, port)) == 0


def open_app_window(url: str) -> None:
    if sys.platform == "win32":
        browsers = [
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        ]
        for b in browsers:
            if os.path.exists(b):
                subprocess.Popen([b, f"--app={url}"])
                return
    webbrowser.open(url)


def main() -> None:
    if not is_port_open(PORT):
        log_file = open(os.path.join(ROOT_DIR, "server_error.log"), "w", encoding="utf-8")
        kwargs: dict = {"stdout": log_file, "stderr": log_file}
        if sys.platform == "win32":
            kwargs["creationflags"] = 0x08000000  # CREATE_NO_WINDOW
        subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "main:app", "--host", HOST, "--port", str(PORT)],
            **kwargs,
        )
        for _ in range(40):
            if is_port_open(PORT):
                break
            time.sleep(0.3)

    url = f"http://{HOST}:{PORT}"
    if is_port_open(PORT):
        open_app_window(url)
    elif sys.platform == "win32":
        os.startfile(os.path.join(ROOT_DIR, "server_error.log"))
    else:
        print(f"[NEXUS] Failed to start server on {url}. Check server_error.log.", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()

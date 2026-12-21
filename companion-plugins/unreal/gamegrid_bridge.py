"""Unreal Engine 5 Editor Python helper for GameGrid's opt-in loopback API."""
import json
import os
import sys
import urllib.request
from urllib.parse import urlparse


def _endpoint_path():
    if sys.platform == "win32":
        base = os.environ.get("APPDATA") or os.path.join(os.path.expanduser("~"), "AppData", "Roaming")
    elif sys.platform == "darwin":
        base = os.path.join(os.path.expanduser("~"), "Library", "Application Support")
    else:
        base = os.environ.get("XDG_CONFIG_HOME") or os.path.join(os.path.expanduser("~"), ".config")
    return os.path.join(base, "GameGrid", "agent-endpoint.json")


def fetch_gamegrid(api_path="/agent/v1/status"):
    path = _endpoint_path()
    if not os.path.exists(path):
        raise RuntimeError("GameGrid endpoint not found. Enable Settings > Local agents (MCP).")
    with open(path, "r", encoding="utf-8") as fh:
        ep = json.load(fh)
    parsed = urlparse(ep.get("url", ""))
    if parsed.scheme != "http" or parsed.hostname not in ("127.0.0.1", "localhost"):
        raise RuntimeError("Refused non-loopback endpoint URL.")
    req = urllib.request.Request(
        f"{ep['url'].rstrip('/')}{api_path}",
        headers={"Authorization": f"Bearer {ep['token']}", "Accept": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=5) as resp:
        return json.loads(resp.read().decode("utf-8"))


if __name__ == "__main__":
    print(json.dumps(fetch_gamegrid("/agent/v1/status"), indent=2))

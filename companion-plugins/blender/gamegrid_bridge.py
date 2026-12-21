bl_info = {
    "name": "GameGrid Bridge",
    "author": "GameGrid Contributors",
    "version": (0, 1, 0),
    "blender": (3, 6, 0),
    "location": "View3D > Sidebar > GameGrid",
    "description": "Read-only loopback bridge to GameGrid status and review notes.",
    "category": "Pipeline",
}

import json
import os
import sys
import urllib.request
from urllib.parse import urlparse

import bpy


def _endpoint_path():
    if sys.platform == "win32":
        base = os.environ.get("APPDATA") or os.path.join(os.path.expanduser("~"), "AppData", "Roaming")
    elif sys.platform == "darwin":
        base = os.path.join(os.path.expanduser("~"), "Library", "Application Support")
    else:
        base = os.environ.get("XDG_CONFIG_HOME") or os.path.join(os.path.expanduser("~"), ".config")
    return os.path.join(base, "GameGrid", "agent-endpoint.json")


def _load_endpoint():
    path = _endpoint_path()
    if not os.path.exists(path):
        return None
    with open(path, "r", encoding="utf-8") as fh:
        data = json.load(fh)
    parsed = urlparse(data.get("url", ""))
    if parsed.scheme != "http" or parsed.hostname not in ("127.0.0.1", "localhost"):
        return None
    return data


def _fetch_json(api_path):
    ep = _load_endpoint()
    if not ep:
        raise RuntimeError("Enable Settings > Connections > Local agents (MCP) in GameGrid.")
    req = urllib.request.Request(
        f"{ep['url'].rstrip('/')}{api_path}",
        headers={"Authorization": f"Bearer {ep['token']}", "Accept": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=5) as resp:
        return json.loads(resp.read().decode("utf-8"))


class GAMEGRID_OT_check_status(bpy.types.Operator):
    bl_idname = "gamegrid.check_status"
    bl_label = "Check GameGrid Status"

    def execute(self, context):
        try:
            data = _fetch_json("/agent/v1/status")
            context.scene.gamegrid_status_text = (
                f"Connected: {data.get('projects', 0)} project(s), {data.get('sources', 0)} source(s)"
            )
        except Exception as exc:
            context.scene.gamegrid_status_text = f"Error: {exc}"
        return {"FINISHED"}


class GAMEGRID_PT_panel(bpy.types.Panel):
    bl_label = "GameGrid"
    bl_idname = "GAMEGRID_PT_panel"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "GameGrid"

    def draw(self, context):
        layout = self.layout
        layout.operator("gamegrid.check_status")
        layout.label(text=context.scene.gamegrid_status_text)


CLASSES = (GAMEGRID_OT_check_status, GAMEGRID_PT_panel)


def register():
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    bpy.types.Scene.gamegrid_status_text = bpy.props.StringProperty(default="Idle")


def unregister():
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)
    del bpy.types.Scene.gamegrid_status_text

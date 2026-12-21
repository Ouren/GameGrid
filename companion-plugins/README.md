# GameGrid Companion Editor Bridges (MIT)

Optional lightweight starter plugins for **Godot 4**, **Blender**, **Unity**, and **Unreal Engine 5**.
Each bridge stays completely decoupled from GameGrid's core MIT repository and talks only to the
opt-in loopback HTTP API (`Settings > Connections > Local agents (MCP)`).

## Prerequisites
1. Launch GameGrid.
2. Open **Settings → Connections → Local agents (MCP)** and enable **Allow local agents (read-only)**.
3. GameGrid writes `<userData>/agent-endpoint.json` with a per-launch loopback URL and bearer token and removes it on quit.

## Included Bridges
- [`godot/addons/gamegrid_bridge/`](godot/addons/gamegrid_bridge/) — Godot 4 editor plugin (`EditorPlugin`) that reads GameGrid status and review notes.
- [`blender/gamegrid_bridge.py`](blender/gamegrid_bridge.py) — Blender 3.6+/4.x N-panel add-on that queries GameGrid status and lists asset specs.
- [`unity/Editor/GameGridBridgeWindow.cs`](unity/Editor/GameGridBridgeWindow.cs) — Unity EditorWindow (`Window > GameGrid Bridge`) using `UnityWebRequest`.
- [`unreal/gamegrid_bridge.py`](unreal/gamegrid_bridge.py) — Unreal Engine 5 Editor Python utility script for querying GameGrid status and readiness.

## Security
- Connects strictly to `127.0.0.1` / `localhost` (`http:` only).
- Never modifies project files on disk or sends data off your machine.

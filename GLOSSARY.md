# GameGrid

GameGrid is a local-first game production tracker that indexes game project folders, inspects binary and text engine assets, links versions to tasks, and renders interactive 2D, 3D, and audio previews.

## Language

**File Inspection**:
The database-backed summary of an indexed file, including its analyzer metadata blocks, normalized specs, budget evaluation, sidecar import records, tags, and engine path hint.
_Avoid_: file details payload, inspector view

**Facts Block**:
A structured set of key-value rows, optional color swatches, secondary property tables, item lists, notes, and warnings formatted from an analyzer's stored metadata.
_Avoid_: metadata card, engine facts view

**Reference Kind**:
The semantic relationship between two indexed files (such as texture usage, material binding, script attachment, or scene instancing), carrying context-accurate labels per analyzer for forward and reverse links.
_Avoid_: link type, ref label

**Scene Preview**:
An engine-neutral hierarchy of resolved meshes, sprites, UI controls, tiles, primitive shapes, transforms, materials, lights, colliders, and nested sub-scenes assembled for interactive 2D or 3D inspection and thumbnail rendering.
_Avoid_: Godot scene source, prefab preview source

**Material Preview**:
An engine-neutral representation of a surface material, 2D canvas shader, or sky dome with its scalar parameters and resolved texture slots.
_Avoid_: material ball source, Godot material source

**Appearance**:
The visual presentation state—theme style (Classic, Tournament, or Modern), Tournament color palette (Gold or Ice), and color scheme (light, dark, or system)—shared consistently across the web app, splash window, and confirmation dialogs.
_Avoid_: theme config, splash appearance, confirm theme

**Task Connection**:
The per-Project link between GameGrid Tasks and an external issue tracker, governing which repositories sync, whether open or all issues import automatically, which dismissed issues stay skipped on future syncs, and the tracker health shown in the workspace.
_Avoid_: GitHub hook, sync config

**File Format Catalog**:
The single registry defining how each non-code file extension is indexed, represented with an icon, previewed as text, and allowed or gated for opening in the OS default app.
_Avoid_: extension list, open allowlist

**Team Ledger**:
A deterministic snapshot of a Project's production metadata—assets, versions, reviews, notes, waivers, and tag overrides—exchanged through an isolated Git branch (`refs/heads/gamegrid-state`) or portable JSON files without altering working files.
_Avoid_: ledger route, sync dump

**Poster Policy**:
The engine-neutral rules determining which indexed files can generate cached 3D, material, or shader poster thumbnails, their byte limits, and which referenced files invalidate a cached poster.
_Avoid_: poster list, Godot poster filter

**Review Pack**:
A self-contained offline HTML5 screening bundle exported from a Review Queue and its matching queue-scoped feedback reply payload of review decisions, notes, and draw-over annotations.
_Avoid_: html export, reply json

**Local Agent Interface**:
The opt-in loopback channel (read-only by default, with opt-in audited scoped writes) through which local assistants and command-line tools inspect project status, files, dependencies, readiness, and audits without accessing folder mappings, local disk paths, code contents, or tracker credentials.
_Avoid_: agent API, MCP endpoint

**Dependency Graph**:
The multi-hop upstream impact and downstream usage map connecting indexed non-code files in a Project, highlighting missing and ambiguous references.
_Avoid_: ref tree, link map

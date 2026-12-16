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
An engine-neutral hierarchy of resolved meshes, primitive shapes, transforms, materials, lights, and nested sub-scenes assembled for interactive 3D inspection and thumbnail rendering.
_Avoid_: Godot scene source, prefab preview source

**Material Preview**:
An engine-neutral representation of a surface material, 2D canvas shader, or sky dome with its scalar parameters and resolved texture slots.
_Avoid_: material ball source, Godot material source

**Appearance**:
The visual presentation state—theme style (Classic, Tournament, or Modern), Tournament color palette (Gold or Ice), and color scheme (light, dark, or system)—shared consistently across the web app, splash window, and confirmation dialogs.
_Avoid_: theme config, splash appearance, confirm theme

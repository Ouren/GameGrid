/**
 * Extension tables for the classifier (docs/areas/file-io.md §9). Code extensions are NOT here:
 * src/lib/codeFiles.ts is the single list of those. Keys are lowercase, without the dot.
 * Starred entries in the brief (tracked and hashed, no parser or preview in v1) are plain assets.
 */

/** Visual and engine-text assets -> assetType. */
export const ASSET_TYPES: Readonly<Record<string, string>> = {
  // 3D
  glb: 'gltf', gltf: 'gltf', bin: 'bin', fbx: 'fbx', obj: 'obj', mtl: 'mtl', stl: 'stl', ply: 'ply', dae: 'dae', blend: 'blend',
  // 2D
  png: 'png', jpg: 'jpg', jpeg: 'jpg', webp: 'webp', gif: 'gif', tga: 'tga', bmp: 'bmp',
  dib: 'bmp', targa: 'tga', tif: 'tiff', tiff: 'tiff', dds: 'dds', pcx: 'pcx',
  psd: 'psd', psb: 'psd', kra: 'kra', aseprite: 'aseprite', ase: 'aseprite', ktx2: 'ktx2', exr: 'exr', hdr: 'hdr', svg: 'svg',
  // engine text files & Godot visual materials/shaders
  tscn: 'tscn', tres: 'tres', material: 'material', scn: 'scn', yy: 'yy', yyp: 'yyp',
  uproject: 'uproject', uplugin: 'uplugin',
  gdshader: 'gdshader', gdshaderinc: 'gdshaderinc',
  // Unity scenes, prefabs, materials, assets, anims, controllers and meta sidecars
  unity: 'unity', prefab: 'prefab', mat: 'mat', asset: 'asset', anim: 'anim',
  controller: 'controller', overridecontroller: 'controller', playable: 'playable',
  spriteatlas: 'spriteatlas', rendertexture: 'rendertexture', physicmaterial: 'physicmaterial', meta: 'meta',
  // Quake family. The names say nothing more: .map is also a source map or a linker map, and only
  // the analyzer's tags identify a Quake file.
  map: 'map', wad: 'wad',
  // fonts: bounded header analysis and live specimen preview
  ttf: 'font', otf: 'font', woff: 'font', woff2: 'font',
  // video: container headers are read and the app plays them
  mp4: 'video', m4v: 'video', webm: 'video', mov: 'video',
  // audio: headers are read; the app plays those it can (docs/areas/audio.md)
  wav: 'audio', wave: 'audio', ogg: 'audio', opus: 'audio', mp3: 'audio', flac: 'audio',
  aif: 'audio', aiff: 'audio', aifc: 'audio', m4a: 'audio',
}

/** Engine binaries: hashed and indexed, metadata only. */
export const ENGINE_BINARY_TYPES: Readonly<Record<string, string>> = {
  uasset: 'uasset',
  umap: 'umap',
}

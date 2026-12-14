/**
 * Godot materials and shaders in the PACKAGED app (parallel-safe: no key holds, no clipboard, no
 * exact-pixel SwiftShader checks, uses launchApp/waitForAppWindow to wait past the splash screen).
 *
 * Verifies:
 *  - Files browser shows enhanced Godot subtype labels & material/shader icons, while .gd stays excluded (403).
 *  - StandardMaterial3D .tres renders live Three.js preview with shape/tiling controls, facts card, and texture links.
 *  - Standalone .gdshader with #include renders live WebGL2 preview with uniform sandbox, playback controls, and Include/Used-by links.
 *  - ShaderMaterial .tres renders via its bound .gdshader with parameter overrides; unsupported particles shader shows clean fallback.
 *  - 3D .tscn scene renders interactive Three.js composition with summary counts, unresolved asset notice, lighting toggle, and 3D facts.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { addFolder, ensureProfile, launchApp, waitSettled } from '../helpers/e2eApp'
import { pngBytes } from '../helpers/fixtures2d'
import { fileByPath } from '../helpers/reviewApi'

test.describe.configure({ mode: 'default' })

const BRICK_MAT = [
  '[gd_resource type="StandardMaterial3D" load_steps=2 format=3 uid="uid://ggmatbrick01"]',
  '[ext_resource type="Texture2D" path="res://textures/brick_albedo.png" id="1_alb"]',
  '',
  '[resource]',
  'albedo_color = Color(0.85, 0.45, 0.25, 1)',
  'albedo_texture = ExtResource("1_alb")',
  'metallic = 0.2',
  'roughness = 0.7',
  'cull_mode = 2',
  '',
].join('\n')

const COMMON_INC = [
  'float gg_fresnel(vec3 n, vec3 v, float power) {',
  '  return pow(1.0 - clamp(dot(n, v), 0.0, 1.0), power);',
  '}',
  '',
].join('\n')

const RIM_SHADER = [
  'shader_type spatial;',
  'render_mode cull_disabled;',
  '',
  '#include "res://shaders/common.gdshaderinc"',
  '',
  'uniform vec4 base_color : source_color = vec4(0.2, 0.5, 1.0, 1.0);',
  'uniform float rim_power : hint_range(0.5, 8.0, 0.25) = 3.0;',
  '',
  'void fragment() {',
  '  float pulse = 0.5 + 0.5 * sin(TIME);',
  '  ALBEDO = base_color.rgb;',
  '  EMISSION = base_color.rgb * gg_fresnel(NORMAL, VIEW, rim_power) * pulse;',
  '}',
  '',
].join('\n')

const SHADER_MAT = [
  '[gd_resource type="ShaderMaterial" load_steps=2 format=3 uid="uid://ggmatshdr001"]',
  '[ext_resource type="Shader" path="res://shaders/rim.gdshader" id="1_sh"]',
  '',
  '[resource]',
  'shader = ExtResource("1_sh")',
  'shader_parameter/base_color = Color(0.9, 0.2, 0.3, 1)',
  'shader_parameter/rim_power = 4.5',
  '',
].join('\n')

const PARTICLES_SHADER = [
  'shader_type particles;',
  'void start() {}',
  '',
].join('\n')

const STAGE_SCENE = [
  '[gd_scene load_steps=6 format=3 uid="uid://ggscene3d001"]',
  '',
  '[ext_resource type="Texture2D" path="res://textures/brick_albedo.png" id="1_alb"]',
  '[ext_resource type="PackedScene" path="res://models/missing_prop.glb" id="2_missing"]',
  '',
  '[sub_resource type="BoxMesh" id="BoxMesh_floor"]',
  'size = Vector3(4, 0.5, 4)',
  '',
  '[sub_resource type="StandardMaterial3D" id="StandardMaterial3D_orb"]',
  'albedo_color = Color(0.2, 0.7, 0.9, 1)',
  'albedo_texture = ExtResource("1_alb")',
  'metallic = 0.25',
  'roughness = 0.4',
  '',
  '[sub_resource type="SphereMesh" id="SphereMesh_orb"]',
  'radius = 0.6',
  'height = 1.2',
  'material = SubResource("StandardMaterial3D_orb")',
  '',
  '[node name="Stage" type="Node3D"]',
  '',
  '[node name="Floor" type="MeshInstance3D" parent="."]',
  'position = Vector3(0, -0.25, 0)',
  'mesh = SubResource("BoxMesh_floor")',
  '',
  '[node name="Orb" type="MeshInstance3D" parent="."]',
  'transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0)',
  'mesh = SubResource("SphereMesh_orb")',
  '',
  '[node name="Sun" type="DirectionalLight3D" parent="."]',
  'rotation = Vector3(-0.785, 0.5, 0)',
  'light_color = Color(1, 0.95, 0.85, 1)',
  'light_energy = 1.5',
  '',
  '[node name="MissingProp" parent="." instance=ExtResource("2_missing")]',
  'position = Vector3(2, 0, 0)',
  '',
].join('\n')

let tmp: string
let app: ElectronApplication
let page: Page
let base: string
const pageErrors: string[] = []

const open = async (rel: string) => page.goto(`${base}/files/${(await fileByPath(page, base, rel)).id}`)
const openLinksTab = async () => {
  await expect(async () => {
    await page.getByTestId('file-side-tab-links').click()
    await expect(page.getByTestId('file-side-tab-links')).toHaveAttribute('aria-selected', 'true', { timeout: 2000 })
  }).toPass({ timeout: 30_000 })
}

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return
  const log = path.join(tmp ?? '', 'userData', 'logs', 'server.log')
  if (tmp && fs.existsSync(log)) {
    await testInfo.attach('server.log', { body: fs.readFileSync(log, 'utf8').slice(-200_000), contentType: 'text/plain' })
  }
  try {
    await testInfo.attach('page-text', { body: (await page.locator('body').innerText({ timeout: 5000 })).slice(0, 20_000), contentType: 'text/plain' })
  } catch {
    /* window may be closed */
  }
})

test.beforeAll(async () => {
  test.setTimeout(600_000)
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-e2e-godot-mat-'))
  const project = path.join(tmp, 'project')
  const files: Record<string, Uint8Array | string> = {
    'project.godot': 'config_version=5\n',
    'textures/brick_albedo.png': await pngBytes(16, 16),
    'materials/brick.tres': BRICK_MAT,
    'materials/tint_mat.tres': SHADER_MAT,
    'shaders/common.gdshaderinc': COMMON_INC,
    'shaders/rim.gdshader': RIM_SHADER,
    'shaders/sparks.gdshader': PARTICLES_SHADER,
    'scenes/stage.tscn': STAGE_SCENE,
    'scripts/player.gd': 'extends Node\nvar secret = 1\n',
  }
  for (const [rel, bytes] of Object.entries(files)) {
    const abs = path.join(project, ...rel.split('/'))
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, bytes)
  }
  // Keep WebGL rAF/compositor rendering active on Windows DWM via secondary display `showInactive()`.
  const launched = await launchApp(path.join(tmp, 'userData'), { GG_TEST_HEADLESS: '0' })
  app = launched.app
  page = launched.page
  base = launched.base
  page.on('pageerror', (e) => pageErrors.push(String(e)))
  await ensureProfile(page, base, 'Tester')
  await addFolder(page, base, 'e2e-godot-mat-fixture', project)
  await waitSettled(page, base)
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('Files browser shows Godot material/shader subtypes and icons while keeping .gd excluded', async () => {
  await page.goto(`${base}/files`)

  const brickRow = page.getByTestId('file-row').filter({ hasText: 'brick.tres' })
  await expect(brickRow).toBeVisible({ timeout: 60_000 })
  await expect(brickRow).toContainText('StandardMaterial3D')
  await expect(brickRow.locator('[data-testid="type-icon"][data-group="material"]').first()).toBeVisible()

  const shaderMatRow = page.getByTestId('file-row').filter({ hasText: 'tint_mat.tres' })
  await expect(shaderMatRow).toBeVisible()
  await expect(shaderMatRow).toContainText('ShaderMaterial')
  await expect(shaderMatRow.locator('[data-testid="type-icon"][data-group="material"]').first()).toBeVisible()

  const shaderRow = page.getByTestId('file-row').filter({ hasText: 'rim.gdshader' })
  await expect(shaderRow).toBeVisible()
  await expect(shaderRow).toContainText('spatial shader')
  await expect(shaderRow.locator('[data-testid="type-icon"][data-group="shader"]').first()).toBeVisible()

  // Scripts remain excluded from the Files browser and raw download route.
  await expect(page.getByTestId('file-row').filter({ hasText: 'player.gd' })).toHaveCount(0)
  const gd = await fileByPath(page, base, 'scripts/player.gd')
  const rawRes = await page.request.get(`${base}/files/${gd.id}/raw`)
  expect(rawRes.status()).toBe(403)
})

test('StandardMaterial3D renders interactive Three.js preview, facts card, and texture links', async () => {
  await open('materials/brick.tres')

  const preview = page.getByTestId('preview')
  await expect(preview).toHaveAttribute('data-kind', 'godot-material', { timeout: 60_000 })
  await expect(preview).toHaveAttribute('data-rendered', 'true', { timeout: 60_000 })

  const viewer = page.getByTestId('godot-material-viewer')
  await expect(viewer.locator('canvas')).toBeVisible()

  const shapeBar = page.getByTestId('material-shape-bar')
  await expect(shapeBar).toHaveAttribute('role', 'group')
  const cubeBtn = page.getByTestId('shape-cube')
  await cubeBtn.click()
  await expect(cubeBtn).toHaveAttribute('aria-pressed', 'true')

  const tileBtn = page.getByTestId('material-tiling-toggle')
  await tileBtn.click()
  await expect(tileBtn).toHaveAttribute('aria-pressed', 'true')

  const card = page.getByTestId('godot-facts')
  await expect(card).toContainText('Godot material')
  await expect(card).toContainText('StandardMaterial3D')
  await expect(card).toContainText('Albedo')
  await expect(card).toContainText('Texture slots')

  await openLinksTab()
  const uses = page.getByTestId('uses-panel')
  await expect(uses).toContainText('Uses texture')
  await expect(uses).toContainText('brick_albedo.png')
})

test('standalone .gdshader with #include renders live WebGL2 preview, uniform controls, and references', async () => {
  await open('shaders/rim.gdshader')

  const preview = page.getByTestId('preview')
  await expect(preview).toHaveAttribute('data-kind', 'godot-shader', { timeout: 60_000 })
  await expect(preview).toHaveAttribute('data-rendered', 'true', { timeout: 60_000 })
  await expect(page.getByTestId('shader-fallback')).toHaveCount(0)
  await expect(page.getByTestId('godot-shader-viewer').locator('canvas')).toBeVisible()

  // Playback and uniform controls render cleanly and respond to interaction.
  const playBtn = page.getByTestId('shader-play-toggle')
  await expect(playBtn).toBeVisible()
  await playBtn.click()
  await expect(page.getByTestId('shader-time-reset')).toBeVisible()
  await page.getByTestId('shader-time-reset').click()

  const uniforms = page.getByTestId('shader-uniform-controls')
  await expect(uniforms).toBeVisible()
  await expect(uniforms).toContainText('Preview uniforms (display only)')
  await expect(uniforms).toContainText('rim_power')
  await page.getByTestId('shader-uniforms-reset').click()

  const card = page.getByTestId('godot-facts')
  await expect(card).toContainText('Godot shader')
  await expect(card).toContainText('spatial')
  await expect(card).toContainText('Uniforms')

  await openLinksTab()
  const uses = page.getByTestId('uses-panel')
  await expect(uses).toContainText('Includes')
  await expect(uses).toContainText('common.gdshaderinc')

  const usedBy = page.getByTestId('used-by-panel')
  await expect(usedBy).toContainText('Used as shader by')
  await expect(usedBy).toContainText('tint_mat.tres')
})

test('ShaderMaterial binds its .gdshader + parameters, and unsupported particles shader shows fallback', async () => {
  await open('materials/tint_mat.tres')

  const preview = page.getByTestId('preview')
  await expect(preview).toHaveAttribute('data-kind', 'godot-shader', { timeout: 60_000 })
  await expect(preview).toHaveAttribute('data-rendered', 'true', { timeout: 60_000 })
  await expect(page.getByTestId('shader-fallback')).toHaveCount(0)

  const card = page.getByTestId('godot-facts')
  await expect(card).toContainText('Godot material')
  await expect(card).toContainText('ShaderMaterial')
  await expect(card).toContainText('Shader parameters')

  await openLinksTab()
  const uses = page.getByTestId('uses-panel')
  await expect(uses).toContainText('Uses shader')
  await expect(uses).toContainText('rim.gdshader')

  await open('shaders/sparks.gdshader')
  await expect(preview).toHaveAttribute('data-kind', 'godot-shader', { timeout: 60_000 })
  await expect(preview).toHaveAttribute('data-rendered', 'true', { timeout: 60_000 })
  await expect(page.getByTestId('shader-fallback')).toBeVisible()
  await expect(page.getByTestId('shader-fallback')).toContainText('particles')
  await expect(page.getByTestId('godot-facts')).toContainText('particles')
})

test('3D .tscn scene renders Three.js composition, unresolved notice, lighting toggle, and 3D facts', async () => {
  await open('scenes/stage.tscn')

  const preview = page.getByTestId('preview')
  await expect(preview).toHaveAttribute('data-kind', 'godot-scene', { timeout: 60_000 })
  await expect(preview).toHaveAttribute('data-rendered', 'true', { timeout: 60_000 })

  const viewer = page.getByTestId('godot-scene-viewer')
  await expect(viewer).toBeVisible()
  const canvas = viewer.locator('canvas')
  await expect(canvas).toBeVisible()
  const box = await canvas.boundingBox()
  expect(box).not.toBeNull()
  expect(box!.width).toBeGreaterThan(0)
  expect(box!.height).toBeGreaterThan(0)

  const summary = page.getByTestId('godot-scene-summary')
  await expect(summary).toContainText('2 meshes')
  await expect(summary).toContainText('5 nodes')
  await expect(summary).toContainText('1 light')

  const notices = page.getByTestId('godot-scene-notices')
  await expect(notices).toBeVisible()
  await expect(notices).toContainText('res://models/missing_prop.glb')

  const studioToggle = page.getByTestId('studio-lights-toggle')
  const sceneToggle = page.getByTestId('scene-lights-toggle')
  await expect(studioToggle).toHaveAttribute('aria-pressed', 'true')
  await expect(sceneToggle).toHaveAttribute('aria-pressed', 'false')
  await sceneToggle.click()
  await expect(sceneToggle).toHaveAttribute('aria-pressed', 'true')
  await expect(studioToggle).toHaveAttribute('aria-pressed', 'false')
  await studioToggle.click()
  await expect(studioToggle).toHaveAttribute('aria-pressed', 'true')
  await expect(sceneToggle).toHaveAttribute('aria-pressed', 'false')

  const card = page.getByTestId('godot-facts')
  await expect(card).toContainText('Godot scene')
  await expect(card).toContainText('3D composition')
  await expect(card).toContainText('3 meshes · 1 light · 1 inline material')

  expect(pageErrors).toEqual([])
})

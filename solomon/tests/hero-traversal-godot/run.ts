import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HERO_CAMERA_GD, HERO_INPUT_ACTIONS, HERO_TRAVERSAL_GD } from '../../server/src/runtime/hero-traversal-godot.js';
import { getGodotToolchainReport } from '../../server/src/runtime/godot/godot-toolchain.js';

const report = getGodotToolchainReport();
if (report.status !== 'AVAILABLE' || !report.binary) {
  console.log(`SKIP hero-traversal-godot — ${report.reason}`);
  process.exit(0);
}

const root = mkdtempSync(join(tmpdir(), 'solomon-hero-godot-'));
writeFileSync(join(root, 'hero.gd'), HERO_TRAVERSAL_GD);
writeFileSync(join(root, 'camera.gd'), HERO_CAMERA_GD);
const input = HERO_INPUT_ACTIONS.map((name) => `${name}={"deadzone":0.2,"events":[]}`).join('\n');
writeFileSync(join(root, 'project.godot'), `[application]\nconfig/name="Solomon Hero Traversal Proof"\nrun/main_scene="res://main.tscn"\n[display]\nwindow/size/viewport_width=640\nwindow/size/viewport_height=360\n[input]\n${input}\n`);
writeFileSync(join(root, 'main.tscn'), `[gd_scene load_steps=3 format=3]\n\n[ext_resource type="Script" path="res://hero.gd" id="1"]\n[ext_resource type="Script" path="res://camera.gd" id="2"]\n\n[node name="Main" type="Node3D"]\n[node name="Hero" type="CharacterBody3D" parent="."]\nscript = ExtResource("1")\n[node name="Camera" type="Camera3D" parent="."]\nscript = ExtResource("2")\ntarget_path = NodePath("../Hero")\n`);

const output = execFileSync(report.binary, ['--headless', '--editor', '--path', root, '--quit'], { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
assert.ok(!/Parse Error|SCRIPT ERROR|Failed to load script/i.test(output), output);
console.log('PASS hero-traversal-godot — Godot parsed the fixed state machine and speed-aware camera in a real project');

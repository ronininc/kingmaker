// URDF emitter for a standard-DH chain — pure string generation, no ROS toolchain needed.
//
// Mapping (exact, not approximate): standard DH gives
//   world ← i = world ← (i-1) · Rz(θ0) · Rz(q) · Tz(d) · Tx(a) · Rx(α)     (revolute)
//   world ← i = world ← (i-1) · Rz(θ)  · Tz(d0) · Tz(q) · Tx(a) · Rx(α)    (prismatic)
// URDF applies a joint's <origin> BEFORE its motion about <axis>, so each URDF joint i gets
//   origin_i = post_{i-1} · (Rz(θ0) | Rz(θ)·Tz(d0)),  axis = z
// where post_i is the part of the DH transform after the motion (Tz(d)Tx(a)Rx(α) for revolute,
// Tx(a)Rx(α) for prismatic) and post_0 = the chain base. A final fixed joint carries post_n·tool.
// The URDF therefore reproduces forwardKinematics() exactly (the proof re-derives FK from the XML).

import { dhTransform, identity4, multiply4, type KinematicChain, type Mat4 } from './kinematics.js';
import { sha256Hex } from './seeded-rng.js';

export interface UrdfLinkMesh {
  /** Mesh URI as it should appear in the URDF (e.g. "package://solomon/meshes/link1.stl" or a relative path). */
  filename: string;
  scale?: [number, number, number];
}

export interface UrdfEmitOptions {
  robotName?: string;
  /** Optional STL (or other) mesh reference per link index (0 = base_link, i = link after joint i). */
  linkMeshes?: Record<number, UrdfLinkMesh>;
  /** Default effort limit written to <limit> when a joint declares no tauMax (URDF requires one). */
  effort?: number;
}

export interface UrdfEmitResult {
  xml: string;
  sha256: string;
  jointCount: number;
  movableJointCount: number;
  linkNames: string[];
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function safeName(value: string, fallback: string): string {
  const cleaned = String(value ?? '').replace(/[^A-Za-z0-9_\-]/g, '_').slice(0, 64);
  return cleaned || fallback;
}

function fmt(value: number): string {
  const rounded = Math.abs(value) < 1e-12 ? 0 : value;
  return Number(rounded.toPrecision(12)).toString();
}

/** URDF rpy is fixed-axis roll(X), pitch(Y), yaw(Z): R = Rz(yaw) · Ry(pitch) · Rx(roll). */
export function matrixToXyzRpy(m: Mat4): { xyz: [number, number, number]; rpy: [number, number, number] } {
  const r00 = m[0], r10 = m[4], r20 = m[8], r21 = m[9], r22 = m[10], r01 = m[1], r11 = m[5];
  const pitch = Math.atan2(-r20, Math.hypot(r00, r10));
  let roll: number;
  let yaw: number;
  if (Math.hypot(r00, r10) < 1e-10) {
    // Gimbal lock (pitch = ±π/2): yaw is not separable from roll; fix yaw = 0 and solve roll
    // from R = Ry(±π/2)·Rx(roll), whose row 0 is [0, ±sin r, ±cos r] and r11 = cos r.
    yaw = 0;
    roll = pitch > 0 ? Math.atan2(r01, r11) : Math.atan2(-r01, r11);
  } else {
    roll = Math.atan2(r21, r22);
    yaw = Math.atan2(r10, r00);
  }
  return { xyz: [m[3], m[7], m[11]], rpy: [roll, pitch, yaw] };
}

/** Inverse of matrixToXyzRpy — exported so the proof can recompose FK from the emitted XML. */
export function xyzRpyToMatrix(xyz: [number, number, number], rpy: [number, number, number]): Mat4 {
  const [r, p, y] = rpy;
  const cr = Math.cos(r), sr = Math.sin(r), cp = Math.cos(p), sp = Math.sin(p), cy = Math.cos(y), sy = Math.sin(y);
  return [
    cy * cp, cy * sp * sr - sy * cr, cy * sp * cr + sy * sr, xyz[0],
    sy * cp, sy * sp * sr + cy * cr, sy * sp * cr - cy * sr, xyz[1],
    -sp, cp * sr, cp * cr, xyz[2],
    0, 0, 0, 1,
  ];
}

function originTag(m: Mat4): string {
  const { xyz, rpy } = matrixToXyzRpy(m);
  return `<origin xyz="${xyz.map(fmt).join(' ')}" rpy="${rpy.map(fmt).join(' ')}"/>`;
}

interface UrdfInertial { xyz: [number, number, number]; mass: number; inertia: number[] }

/**
 * A DH link inertial re-expressed in the URDF link frame. The URDF link frame after joint i differs from
 * DH frame i by post_i (DH frame i = URDF link frame · post_i), so com_urdf = post_i · com and
 * I_urdf = R_post · I · R_postᵀ.
 */
function urdfInertial(post: Mat4, joint: KinematicChain['joints'][number]): UrdfInertial | null {
  if (joint.mass === undefined) return null;
  const com = joint.com ?? [0, 0, 0];
  const r = [post[0], post[1], post[2], post[4], post[5], post[6], post[8], post[9], post[10]];
  const xyz: [number, number, number] = [0, 1, 2].map((row) => r[row * 3] * com[0] + r[row * 3 + 1] * com[1] + r[row * 3 + 2] * com[2] + post[row * 4 + 3]) as [number, number, number];
  const local = joint.inertia ?? [0, 0, 0, 0, 0, 0, 0, 0, 0];
  const inertia = new Array<number>(9).fill(0);
  for (let i = 0; i < 3; i += 1) for (let j = 0; j < 3; j += 1) {
    let sum = 0;
    for (let k = 0; k < 3; k += 1) for (let l = 0; l < 3; l += 1) sum += r[i * 3 + k] * local[k * 3 + l] * r[j * 3 + l];
    inertia[i * 3 + j] = sum;
  }
  return { xyz, mass: joint.mass, inertia };
}

function linkTag(name: string, mesh: UrdfLinkMesh | undefined, inertial: UrdfInertial | null = null): string {
  if (!mesh && !inertial) return `  <link name="${escapeXml(name)}"/>`;
  const lines = [`  <link name="${escapeXml(name)}">`];
  if (inertial) {
    const [ixx, ixy, ixz, , iyy, iyz, , , izz] = inertial.inertia;
    lines.push(
      '    <inertial>',
      `      <origin xyz="${inertial.xyz.map(fmt).join(' ')}" rpy="0 0 0"/>`,
      `      <mass value="${fmt(inertial.mass)}"/>`,
      `      <inertia ixx="${fmt(ixx)}" ixy="${fmt(ixy)}" ixz="${fmt(ixz)}" iyy="${fmt(iyy)}" iyz="${fmt(iyz)}" izz="${fmt(izz)}"/>`,
      '    </inertial>',
    );
  }
  if (mesh) {
    const scale = mesh.scale ? ` scale="${mesh.scale.map(fmt).join(' ')}"` : '';
    const geometry = `<geometry><mesh filename="${escapeXml(mesh.filename)}"${scale}/></geometry>`;
    lines.push(`    <visual>${geometry}</visual>`, `    <collision>${geometry}</collision>`);
  }
  lines.push('  </link>');
  return lines.join('\n');
}

export function emitUrdf(chain: KinematicChain, options: UrdfEmitOptions = {}): UrdfEmitResult {
  const robotName = safeName(options.robotName ?? chain.name, 'solomon_robot');
  const effort = options.effort ?? 100;
  const meshes = options.linkMeshes ?? {};
  const linkNames = ['base_link', ...chain.joints.map((_, i) => `link_${i + 1}`), 'tool0'];
  const lines: string[] = [
    '<?xml version="1.0"?>',
    `<!-- Emitted by Solomon urdf-emitter from standard-DH chain "${escapeXml(chain.name)}". SIMULATION/PLANNING artifact; not a machine binding. -->`,
    `<robot name="${escapeXml(robotName)}">`,
  ];
  // post_i for every joint (the part of the DH transform after the joint's motion).
  const posts: Mat4[] = chain.joints.map((joint) => (joint.type === 'revolute'
    ? dhTransform(0, joint.d, joint.a, joint.alpha)
    : dhTransform(0, 0, joint.a, joint.alpha)));
  linkNames.forEach((name, i) => lines.push(linkTag(name, meshes[i], i >= 1 && i <= chain.joints.length ? urdfInertial(posts[i - 1], chain.joints[i - 1]) : null)));

  let post: Mat4 = chain.base ? [...chain.base] : identity4();
  chain.joints.forEach((joint, i) => {
    const pre = joint.type === 'revolute'
      ? dhTransform(joint.theta, 0, 0, 0)
      : multiply4(dhTransform(joint.theta, 0, 0, 0), dhTransform(0, joint.d, 0, 0));
    const origin = multiply4(post, pre);
    const jointName = safeName(joint.name ?? '', `joint_${i + 1}`);
    const velocity = joint.vMax ?? 1;
    lines.push(
      `  <joint name="${escapeXml(jointName)}" type="${joint.type}">`,
      `    <parent link="${linkNames[i]}"/>`,
      `    <child link="${linkNames[i + 1]}"/>`,
      `    ${originTag(origin)}`,
      '    <axis xyz="0 0 1"/>',
      `    <limit lower="${fmt(joint.min)}" upper="${fmt(joint.max)}" effort="${fmt(joint.tauMax ?? effort)}" velocity="${fmt(velocity)}"/>`,
      '  </joint>',
    );
    post = joint.type === 'revolute'
      ? dhTransform(0, joint.d, joint.a, joint.alpha)
      : dhTransform(0, 0, joint.a, joint.alpha);
  });
  const toolOrigin = chain.tool ? multiply4(post, chain.tool) : post;
  lines.push(
    '  <joint name="tool0_fixed" type="fixed">',
    `    <parent link="${linkNames[chain.joints.length]}"/>`,
    '    <child link="tool0"/>',
    `    ${originTag(toolOrigin)}`,
    '  </joint>',
    '</robot>',
    '',
  );
  const xml = lines.join('\n');
  return {
    xml,
    sha256: sha256Hex(xml),
    jointCount: chain.joints.length + 1,
    movableJointCount: chain.joints.length,
    linkNames,
  };
}

import type { ProjectedPoint, Vec3 } from './types.js';

export const DEG = Math.PI / 180;
export const TAU = Math.PI * 2;
export const ELEVATION_DEG = 22;
export const ELEVATION_RAD = ELEVATION_DEG * DEG;
export const SIN_ELEV = Math.sin(ELEVATION_RAD);
export const COS_ELEV = Math.cos(ELEVATION_RAD);

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0;
  if (Math.abs(denom) < 1e-12) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / denom, 0, 1);
  return t * t * (3 - 2 * t);
}

export function wrapAngle(a: number): number {
  let r = (a + Math.PI) % TAU;
  if (r < 0) r += TAU;
  return r - Math.PI;
}

export function vec3(x = 0, y = 0, z = 0): Vec3 {
  return { x, y, z };
}

export function add3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function sub3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function dot3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function len3(a: Vec3): number {
  return Math.hypot(a.x, a.y, a.z);
}

export function norm3(a: Vec3): Vec3 {
  const l = Math.hypot(a.x, a.y, a.z);
  if (l < 1e-8) return { x: 0, y: 0, z: 0 };
  const inv = 1 / l;
  return { x: a.x * inv, y: a.y * inv, z: a.z * inv };
}

export function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  };
}

export function cross3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function quadBezier3(a: Vec3, b: Vec3, c: Vec3, t: number): Vec3 {
  const u = 1 - t;
  const uu = u * u;
  const ut2 = 2 * u * t;
  const tt = t * t;
  return {
    x: uu * a.x + ut2 * b.x + tt * c.x,
    y: uu * a.y + ut2 * b.y + tt * c.y,
    z: uu * a.z + ut2 * b.z + tt * c.z,
  };
}

export function rotateAroundAxis(v: Vec3, axis: Vec3, angle: number): Vec3 {
  if (Math.abs(angle) < 1e-12) return { x: v.x, y: v.y, z: v.z };
  const k = norm3(axis);
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const kv = dot3(k, v);
  const oneMinusC = 1 - c;
  // Rodrigues' rotation formula: v*cos + (k x v)*sin + k*(k.v)*(1 - cos)
  const cx = k.y * v.z - k.z * v.y;
  const cy = k.z * v.x - k.x * v.z;
  const cz = k.x * v.y - k.y * v.x;
  return {
    x: v.x * c + cx * s + k.x * kv * oneMinusC,
    y: v.y * c + cy * s + k.y * kv * oneMinusC,
    z: v.z * c + cz * s + k.z * kv * oneMinusC,
  };
}

export function projectPoint(p: Vec3): ProjectedPoint {
  return {
    x: p.x,
    y: p.z * SIN_ELEV - p.y * COS_ELEV,
    depth: p.z * COS_ELEV + p.y * SIN_ELEV,
  };
}

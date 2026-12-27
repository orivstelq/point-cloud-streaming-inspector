import type { Box, Vec3 } from './copc';

const FOV = Math.PI / 4;
export const add = (a: Vec3, b: Vec3): Vec3 => a.map((x, i) => x + b[i]) as Vec3;
export const sub = (a: Vec3, b: Vec3): Vec3 => a.map((x, i) => x - b[i]) as Vec3;
export const mul = (a: Vec3, v: number): Vec3 => a.map(x => x * v) as Vec3;
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec3) => mul(a, 1 / Math.hypot(...a));
export const midpoint = (box: Box) => mul(add(box.min, box.max), 0.5);
export const intersect = (a: Box, b: Box): Box => ({
  min: a.min.map((n, i) => Math.max(n, b.min[i])) as Vec3,
  max: a.max.map((n, i) => Math.min(n, b.max[i])) as Vec3,
});

export interface Pose { target: Vec3; distance: number; yaw: number; pitch: number }
export class Camera {
  pose: Pose = { target: [0, 0, 0], distance: 10, yaw: -0.95, pitch: 0.66 };
  overview: Pose = this.pose;
  extent = 10;
  private bounds?: Box;
  // Keep historical workloads comparable even when the initial framing changes.
  benchmarkFraming = false;
  width = 1;
  height = 1;

  fit(box: Box) {
    this.bounds = box;
    this.extent = Math.max(Math.hypot(...sub(box.max, box.min)), 0.01);
    const target = midpoint(box);
    target[2] = box.min[2] + (box.max[2] - box.min[2]) * 0.4;
    this.overview = { target, yaw: -1.14, pitch: 0.67, distance: this.extent };
    this.overview.distance = this.fitDistance();
    this.reset();
  }
  resize(width: number, height: number) {
    const { target, distance, yaw, pitch } = this.overview;
    const fitted = this.pose.target === target && this.pose.distance === distance &&
      this.pose.yaw === yaw && this.pose.pitch === pitch;
    this.width = width;
    this.height = height;
    this.overview = { ...this.overview, distance: this.fitDistance() };
    if (fitted) this.reset();
  }
  private fitDistance() {
    if (!this.bounds || this.benchmarkFraming) return this.extent * 1.08 * Math.max(1, 1.23 * this.height / this.width);
    const { right, up, back, sx, f } = this.view(this.overview);
    let distance = this.extent * .1;
    for (let bits = 0; bits < 8; bits++) {
      const corner = [0, 1, 2].map(i => (bits & (1 << i) ? this.bounds!.max : this.bounds!.min)[i]) as Vec3;
      const v = sub(corner, this.overview.target);
      distance = Math.max(distance, dot(v, back) + 1.08 * Math.max(Math.abs(dot(v, right) * sx), Math.abs(dot(v, up) * f)));
    }
    return distance;
  }
  reset() { this.pose = { ...this.overview }; }
  orbit(dx: number, dy: number) {
    this.pose.yaw -= dx * 0.006;
    this.pose.pitch = Math.max(-1.50, Math.min(1.50, this.pose.pitch + dy * 0.006));
  }
  pan(dx: number, dy: number) {
    const { right, up, focal } = this.view();
    this.pose.target = add(this.pose.target,
      mul(add(mul(right, -dx), mul(up, dy)), this.pose.distance / focal));
  }
  zoom(delta: number) {
    this.pose.distance = Math.min(this.extent * 20,
      Math.max(this.extent / 16000, this.pose.distance * Math.exp(delta * 0.0014)));
  }
  view(pose = this.pose) {
    const { target, distance, yaw, pitch } = pose;
    const back: Vec3 = [Math.cos(yaw) * Math.cos(pitch), Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch)];
    const eye = add(target, mul(back, distance));
    const right = unit(cross([0, 0, 1], back));
    const up = cross(back, right);
    const near = this.extent * 0.000012;
    const far = this.extent * 40;
    const f = 1 / Math.tan(FOV / 2);
    const sx = f * this.height / this.width;
    const a = (far + near) / (far - near), b = 2 * far * near / (far - near);
    const matrix = new Float32Array(16);
    for (let i = 0; i < 3; i++) {
      matrix.set([right[i] * sx, up[i] * f, -back[i] * a, -back[i]], 4 * i);
    }
    matrix.set([-dot(right, eye) * sx, -dot(up, eye) * f, dot(back, eye) * a - b, dot(back, eye)], 12);
    return { eye, back, right, up, near, far, sx, f, matrix, focal: this.height * f * 0.5 };
  }
}
export type View = ReturnType<Camera['view']>;

export function projectSpacing(view: View, box: Box, spacing: number): number {
  if (box.min.some((n, i) => n > box.max[i])) return -1;
  const center = midpoint(box);
  const half = mul(sub(box.max, box.min), 0.5);
  const relative = sub(center, view.eye);
  const forward = mul(view.back, -1);
  const extent = (axis: Vec3) => Math.abs(axis[0]) * half[0] + Math.abs(axis[1]) * half[1] + Math.abs(axis[2]) * half[2];
  const distance = dot(relative, forward);
  const depthRadius = extent(forward);
  if (distance + depthRadius < view.near || distance - depthRadius > view.far) return -1;
  const vertical = mul(view.up, view.f), horizontal = mul(view.right, view.sx);
  for (const normal of [add(forward, vertical), sub(forward, vertical), add(forward, horizontal), sub(forward, horizontal)]) {
    if (dot(relative, normal) + extent(normal) < 0) return -1;
  }
  return spacing * view.focal / Math.max(view.near, distance - depthRadius, Math.hypot(...half) * 0.25);
}

export function divePose(overview: Pose, focus: Vec3, seconds: number): Pose {
  const ease = (t: number) => { const u = Math.min(1, Math.max(0, t)); return u * u * (3 - 2 * u); };
  const dive = ease((seconds - 0.45) / 1.95);
  const orbit = ease((seconds - 2.4) / 2.65);
  return {
    target: add(mul(overview.target, 1 - dive), mul(focus, dive)),
    distance: overview.distance * Math.exp(Math.log(0.024) * dive),
    yaw: overview.yaw + 1.25 * orbit,
    pitch: overview.pitch + 0.48 * dive - 0.14 * orbit,
  };
}

/**
 * What is soft on a character (fur, a cloak) stays behind when the body moves and catches up on a spring.
 * This measures the body's movement in its own directions; the shaders bend by it.
 */
import * as THREE from "three";

export type TrailUniforms = {
  uWind: { value: THREE.Vector3 };
  uSpin: { value: number };
  uTime: { value: number };
};
export const trailUniforms = (): TrailUniforms => ({
  uWind: { value: new THREE.Vector3() },
  uSpin: { value: 0 },
  uTime: { value: 0 },
});

export class Trail {
  private last = new THREE.Vector3();
  private lastYaw = 0;
  private started = false;
  private windV = new THREE.Vector3();
  private spinV = 0;
  private at = new THREE.Vector3();
  private turn = new THREE.Quaternion();
  private ahead = new THREE.Vector3();

  /** Follows `body` by the point `middle` above its origin, and writes into `u`. */
  constructor(
    private body: THREE.Object3D,
    private middle: number,
    private u: TrailUniforms,
  ) {}

  update(dt: number, calm: boolean) {
    const d = Math.max(dt, 1e-3),
      { uWind, uSpin, uTime } = this.u;
    this.body.updateWorldMatrix(true, false);
    this.at.set(0, this.middle, 0).applyMatrix4(this.body.matrixWorld);
    this.body.getWorldQuaternion(this.turn);
    this.ahead.set(0, 0, 1).applyQuaternion(this.turn);
    const yaw = Math.atan2(this.ahead.x, this.ahead.z),
      turned = Math.atan2(Math.sin(yaw - this.lastYaw), Math.cos(yaw - this.lastYaw)) / d;
    const go = this.at.clone().sub(this.last).divideScalar(d);
    this.last.copy(this.at);
    this.lastYaw = yaw;
    if (!this.started || go.length() > 14) {
      this.started = true;
      return;
    } // it appeared somewhere else
    if (calm) return;
    go.applyQuaternion(this.turn.invert()).multiplyScalar(-0.5).clampLength(0, 1.1);
    this.windV.addScaledVector(go.sub(uWind.value), 130 * dt).multiplyScalar(Math.exp(-11 * dt));
    uWind.value.addScaledVector(this.windV, dt);
    this.spinV =
      (this.spinV + 130 * (THREE.MathUtils.clamp(-turned * 0.28, -1.4, 1.4) - uSpin.value) * dt) *
      Math.exp(-11 * dt);
    uSpin.value += this.spinV * dt;
    uTime.value += dt;
  }
}

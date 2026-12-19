import { describe, expect, it } from 'vitest';
import { CameraRig } from '../../src/render/camera';

/** Phase angle (deg) between the camera's offset from its focus and the light direction. */
function phase(rig: CameraRig, light: number[]): number {
  const y = rig.yaw.target;
  const p = rig.pitch.target;
  const u = [Math.cos(p) * Math.cos(y), Math.cos(p) * Math.sin(y), Math.sin(p)];
  const n = Math.hypot(...light);
  return (
    (Math.acos((u[0]! * light[0]! + u[1]! * light[1]! + u[2]! * light[2]!) / n) * 180) / Math.PI
  );
}

describe('camera rig', () => {
  it('swings round to the lit side when a followed body would show its night side', () => {
    const rig = new CameraRig(1.6);
    rig.set({ distance: 10, pitch: 0.3, yaw: 0 });
    const light = [-1, 0.1, 0]; // star almost exactly behind the body
    expect(phase(rig, light)).toBeGreaterThan(150);
    rig.follow(() => [0, 0, 0], 0.01, light);
    expect(phase(rig, light)).toBeLessThan(60);
    // The shorter way round: the turn is less than half a revolution.
    expect(Math.abs(rig.yaw.target)).toBeLessThan(Math.PI);
  });

  it('leaves the view alone when the lit side already faces the camera', () => {
    const rig = new CameraRig(1.6);
    rig.set({ distance: 10, pitch: 0.3, yaw: 0.4 });
    rig.follow(() => [0, 0, 0], 0.01, [1, 0, 0]);
    expect(rig.yaw.target).toBe(0.4);
  });

  it('brings the camera in to frame the body but never pushes it out', () => {
    const rig = new CameraRig(1.6);
    rig.set({ distance: 10, pitch: 0, yaw: 0 });
    rig.follow(() => [0, 0, 0], 0.01);
    expect(Math.exp(rig.logDist.target)).toBeCloseTo(0.15, 10);
    rig.set({ distance: 0.05, pitch: 0, yaw: 0 });
    rig.follow(() => [0, 0, 0], 0.01);
    expect(Math.exp(rig.logDist.target)).toBeCloseTo(0.05, 10);
  });
});

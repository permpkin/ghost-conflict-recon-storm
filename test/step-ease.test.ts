import { expect, it } from "vitest";
import { StepEase } from "../client/step-ease";

const DT = 1 / 60;

it("follows slopes exactly and spreads out the jump onto a step", () => {
  const ease = new StepEase();
  let x = 0;
  for (; x < 2; x += 0.07) expect(ease.update({ x, y: x * 0.8, z: 0 }, DT)).toBeCloseTo(x * 0.8);
  let last = ease.update({ x, y: x * 0.8, z: 0 }, DT);
  const top = last + 0.4;
  for (let i = 0; i < 60; i++) {
    const y = ease.update({ x, y: top, z: 0 }, DT);
    expect(y - last).toBeLessThan(0.17);
    last = y;
  }
  expect(last).toBeCloseTo(top, 3);
});

it("goes straight to another place", () => {
  const ease = new StepEase();
  ease.update({ x: 0, y: 0, z: 0 }, DT);
  expect(ease.update({ x: 30, y: 5, z: 0 }, DT)).toBe(5);
});

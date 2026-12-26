import { describe, expect, it } from "vitest";
import { BURST, gunIn, type Guns } from "../shared/loadout";
import type { GameMap } from "../shared/map";
import { createDesertMap } from "../shared/maps";
import { type Body, Button, createBody, eyePosition, fireMode, sightOrigin, Stance, stepBody, stepRider } from "../shared/soldier";

const flat: GameMap = { ...createDesertMap(), heights: new Float32Array(91 * 91), boxes: [] };
const RIFLE: Guns = { primary: "rifle", secondary: "pistol" };
const soldier = (guns = RIFLE) => createBody(guns, 0, 0, 0, 0);

/** Shots fired over some ticks with these buttons. */
function shoot(b: Body, ticks: number, buttons: number, guns = RIFLE): number {
  let shots = 0;
  for (let i = 0; i < ticks; i++) {
    if (stepBody(flat, b, guns, { seq: 0, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons, stance: Stance.Stand }).fired) shots++;
  }
  return shots;
}

describe("fire modes", () => {
  it("keep firing on automatic, which is what a rifle starts on", () => {
    expect(shoot(soldier(), 30, Button.Fire)).toBeGreaterThan(9);
  });

  it("fire once for each pull on single shot", () => {
    const b = soldier();
    expect(shoot(b, 30, Button.Fire | Button.Single)).toBe(1);
    expect(shoot(b, 5, Button.Single)).toBe(0);
    expect(shoot(b, 30, Button.Fire | Button.Single)).toBe(1);
  });

  it("fire three for each pull on burst, even after a short click", () => {
    const b = soldier();
    expect(shoot(b, 1, Button.Fire | Button.Burst) + shoot(b, 30, Button.Burst)).toBe(BURST);
    expect(shoot(b, 30, Button.Fire | Button.Burst)).toBe(BURST);
  });

  it("end a burst with the magazine, or with a fall", () => {
    const empty = { ...soldier(), ammo: 2, reserve: 0 };
    expect(shoot(empty, 30, Button.Fire | Button.Burst)).toBe(2);
    const hit = soldier();
    expect(shoot(hit, 1, Button.Fire | Button.Burst)).toBe(1);
    hit.knock = 1;
    expect(shoot(hit, 60, Button.Burst)).toBe(0);
  });

  it("don't go on by themselves after a turret or a swap", () => {
    const b = soldier();
    shoot(b, 1, Button.Fire | Button.Burst);
    expect(shoot(b, 40, Button.Burst | Button.Sidearm)).toBe(0);
    const rider = soldier();
    shoot(rider, 1, Button.Fire | Button.Burst);
    const turret = { gun: undefined, interval: 1, pitch: [-1, 1] } as never;
    const still = { seq: 0, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: Button.Burst, stance: Stance.Crouch };
    expect(stepRider(rider, RIFLE, still, 0, { driving: false, shut: true, turret })).toBe(false);
    expect(rider.pulled).toBe(0);
  });

  it("fall back to what the gun has", () => {
    const guns: Guns = { primary: "carbine", secondary: "pistol" };
    expect(fireMode(gunIn(guns, 0), Button.Burst)).toBe("auto");
    expect(fireMode(gunIn(guns, 0), Button.Single)).toBe("semi");
    expect(fireMode(gunIn(guns, 1), Button.Single)).toBeNull();
    expect(shoot({ ...soldier(guns), slot: 1, ammo: 12 }, 30, Button.Fire | Button.Single | Button.Sidearm, guns)).toBeGreaterThan(3);
  });
});

describe("first person", () => {
  it("aims from the eye instead of over the shoulder", () => {
    const b = soldier();
    expect(sightOrigin(flat, { ...b, buttons: Button.FirstPerson })).toEqual(eyePosition(b));
    expect(sightOrigin(flat, b).x).toBeGreaterThan(0.4);
  });
});

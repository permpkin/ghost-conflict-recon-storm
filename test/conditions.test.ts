import { describe, expect, it } from "vitest";
import { AiDirector } from "../shared/ai";
import { ALERT } from "../shared/awareness";
import { CLIMATES, conditionsIn, TIMES, under, WEATHERS, windIn } from "../shared/conditions";
import { inTorchlight, lampLight, LAMPS, TORCH } from "../shared/lamps";
import { type MapFile, parseMapFile } from "../shared/map-file";
import { buildMap, mapProblems } from "../shared/map-build";
import { BUILT_IN, BUILT_IN_IDS } from "../shared/maps";
import { seededRandom } from "../shared/math";
import { Button, type Input, Stance } from "../shared/soldier";
import { lightAt, standsOut } from "../shared/stealth";
import { isDark } from "../shared/sun";
import { World } from "../shared/world";

const pick = (query: string) => conditionsIn(new URLSearchParams(query));
const at = (id: (typeof BUILT_IN_IDS)[number], query: string) => windIn(buildMap(under(BUILT_IN[id](), pick(query))));

describe("the time and weather of a match", () => {
  it("come from the address, and anything unknown leaves them to the map", () => {
    expect(pick("time=sunset&weather=heavyRain")).toEqual({ time: "sunset", weather: "heavyRain" });
    expect(pick("time=toString&weather=lava")).toEqual({ time: null, weather: null });
    const file = BUILT_IN.forest();
    expect(under(file, pick(""))).toEqual(file);
  });

  it("travel with the map, and can be saved in it", () => {
    const sent = JSON.parse(JSON.stringify(under(BUILT_IN.city(), pick("time=midday&weather=lightSnow")))) as MapFile;
    const read = parseMapFile(sent);
    expect("file" in read && read.file).toMatchObject({ hour: TIMES.midday, weather: "lightSnow" });
    expect("error" in parseMapFile({ ...sent, weather: "lava" })).toBe(true);
  });

  it("make enemies see less far, never further, than on a clear day", () => {
    const clear = at("desert", "time=midday").sight;
    expect(at("desert", "time=midday&weather=sunny").sight).toBe(clear);
    for (const w of WEATHERS) expect(at("desert", `time=midday&weather=${w}`).sight).toBeCloseTo(clear * CLIMATES[w].sight);
    expect(at("desert", "time=midnight").sight).toBeLessThan(clear * 0.6);
    expect(at("desert", "time=midnight&weather=heavyRain").sight).toBeLessThan(at("desert", "time=midnight").sight);
  });

  it("bring at least their own wind, the way it blew already", () => {
    const calm = at("forest", "");
    const storm = at("forest", "weather=sandstorm");
    expect(storm.wind).toEqual({ speed: CLIMATES.sandstorm.wind, toward: calm.wind.toward });
    expect(at("forest", "weather=lightRain").wind).toEqual(calm.wind);
  });

  it("dim the light in the open", () => {
    const [sunny, rainy] = ["sunny", "heavyRain"].map((w) => at("desert", `time=midday&weather=${w}`));
    const spot = { x: 0, y: 60, z: 0 };
    expect(lightAt(rainy, spot)).toBeLessThan(lightAt(sunny, spot) - 0.3);
  });

  it("muffle footsteps and shots", () => {
    const heard = (weather: string) => {
      const map = at("desert", `time=midday&weather=${weather}`);
      let best = 0;
      for (let d = 5; d <= ALERT.hearing + 5; d += 5) {
        const w = new World("coop", seededRandom(2), { ...map, zones: [], guards: [{ x: 0, z: 0, yaw: 0 }] });
        const { id, body: { x, y, z } } = w.soldiers.find((s) => s.team === 1)!;
        w.awareness.heard(0, { x: x + d, y, z }, ALERT.hearing);
        if (w.awareness.rows().some((r) => r[0] === id)) best = d;
      }
      return best;
    };
    expect(heard("heavyRain")).toBeLessThan(heard("sunny"));
  });
});

describe("lamps", () => {
  const night = at("city", "time=midnight");
  const street = night.lamps.find((l) => l.kind === "street")!;
  const below = { x: street.x + 0.8, y: street.y - 2.5, z: street.z + 0.8 };

  it("stand on every built-in map, which can still be played", () => {
    for (const id of BUILT_IN_IDS) {
      expect(buildMap(BUILT_IN[id]()).lamps.length, id).toBeGreaterThan(0);
      expect(mapProblems(BUILT_IN[id]()), id).toEqual([]);
    }
  });

  it("light up what is near them, only in the dark", () => {
    expect(lampLight(night, below)).toBeGreaterThan(0.5);
    expect(lampLight(night, { ...below, x: street.x + LAMPS.street.reach + 1 })).toBeLessThan(0.5);
    expect(isDark(at("city", "time=midday"))).toBe(false);
    expect(lampLight(at("city", "time=midday"), below)).toBe(0);
  });

  it("go out once their glass is shot", () => {
    const broken = { ...night, boxes: night.boxes.filter((b) => !(b.kind === "glass" && b.x === street.x && b.z === street.z)) };
    expect(lampLight(broken, below)).toBe(0);
  });
});

describe("torches", () => {
  const night = at("desert", "time=midnight");
  const day = at("desert", "time=midday&weather=sunny");

  it("give away whoever holds one, in the dark", () => {
    const spot = { x: 0, y: 60, z: 0 };
    const low = { stance: Stance.Prone, speed: 0, flashed: false };
    expect(standsOut(night, spot, { ...low, torch: true })).toBeGreaterThan(standsOut(night, spot, { ...low, torch: false }) * 2);
    expect(standsOut(day, spot, { ...low, torch: true })).toBe(standsOut(day, spot, { ...low, torch: false }));
  });

  it("only reach what they point at", () => {
    const holder = { x: 0, y: 0, z: 0, yaw: 0 };
    expect(inTorchlight(holder, { x: 0, y: 0, z: -10 })).toBe(true);
    expect(inTorchlight(holder, { x: 0, y: 0, z: 10 })).toBe(false);
    expect(inTorchlight(holder, { x: 8, y: 0, z: -10 })).toBe(false);
    expect(inTorchlight(holder, { x: 0, y: 0, z: -TORCH.reach - 1 })).toBe(false);
  });

  it("are carried by some guards at night and none by day, and squad mates follow their leader", () => {
    const lit = (map: typeof night, buttons: number) => {
      const w = new World("coop", seededRandom(3), map);
      w.addPlayer(1, "A");
      const ai = new AiDirector(w.map, seededRandom(3));
      const input: Input = { seq: 1, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons, stance: Stance.Stand };
      for (let i = 1; i <= 9; i++) {
        w.queueInput(1, { ...input, seq: i }, w.tick);
        w.step();
      }
      const on = ai.think(0.1, w.roster(), w.rows(), w.orderRows(1), [], []).filter((a) => a.input.buttons & Button.Torch).map((a) => w.soldiers[a.id].team);
      return { mates: on.filter((t) => t === 0).length, guards: on.filter((t) => t === 1).length };
    };
    const dark = lit(night, 0);
    expect(dark.mates).toBe(0);
    expect(dark.guards).toBeGreaterThan(2);
    expect(lit(night, Button.Torch).mates).toBe(3);
    expect(lit(day, Button.Torch)).toEqual({ mates: 0, guards: 0 });
  });
});

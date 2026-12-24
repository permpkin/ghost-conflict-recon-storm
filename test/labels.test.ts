import { expect, it } from "vitest";
import { type LabelBox, stackLabel } from "../client/label-stack";
import { seededRandom } from "../shared/math";

it("places a label under one at the top of the screen, where rounding once froze the game", () => {
  const first = { x: 465.4679718115597, y: 77.94164541076852, w: 115, h: 57 };
  expect(stackLabel(first, [first])).toBeCloseTo(first.y + 57);
});

it("never lets labels cover each other, wherever their markers are", () => {
  const random = seededRandom(1);
  for (let i = 0; i < 5000; i++) {
    const taken: LabelBox[] = [];
    // Markers close together, as when a whole team is sent to one vehicle.
    const [x, y] = [400 + random() * 200, 56 + random() * 300];
    for (let n = 0; n < 7; n++) {
      const box = { x: x + random() * 150, y: y + random() * 60, w: 60 + random() * 100, h: 30 + random() * 30 };
      box.y = stackLabel(box, taken);
      for (const o of taken) {
        const apart = Math.abs(o.x - box.x) >= (o.w + box.w) / 2;
        const shared = Math.min(o.y, box.y) - Math.max(o.y - o.h, box.y - box.h);
        expect(apart || shared < 1e-6).toBe(true);
      }
      taken.push(box);
    }
  }
});

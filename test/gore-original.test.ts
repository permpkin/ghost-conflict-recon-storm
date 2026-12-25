import * as THREE from "three";
import { expect, it, vi } from "vitest";
import type { OriginalSoldier } from "../client/originals";
import { BONE_NAMES, boneOffset, createPose, createRig, parentBone } from "../client/rig";

/** An arm along Y in one skin, like those of the original models, which are bound in a space of their own. */
const arm = (): OriginalSoldier => {
  const geometry = new THREE.CylinderGeometry(0.05, 0.05, 0.5, 8, 10);
  geometry.clearGroups();
  geometry.addGroup(0, geometry.index!.count, 0);
  const { position } = geometry.attributes;
  const upper = Array.from({ length: position.count }, (_, i) => THREE.MathUtils.clamp(0.5 - position.getY(i) * 6, 0, 1));
  geometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(upper.flatMap(() => [0, 1, 0, 0]), 4));
  geometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute(upper.flatMap((w) => [w, 1 - w, 0, 0]), 4));
  const inverse = (y: number) => new THREE.Matrix4().makeTranslation(0, y, 0);
  return { geometry, materials: [new THREE.MeshLambertMaterial()], bones: [{ name: "RBicep", inverse: inverse(0.247) }, { name: "RForearm", inverse: inverse(0) }] };
};

vi.mock("../client/originals", () => ({ originalSoldier: () => arm(), originalWeapon: () => undefined, originalCover: () => undefined }));

const kit = { role: "assault", model: "rifleman", camo: "auto", tone: "tan", radio: false } as const;

it("wounds sit in the middle of the cut on both sides of an original model, also once they are apart", () => {
  const rig = createRig({ ...kit, side: "hostile", cloth: "hostile", band: null });
  const whole = rig.mesh.geometry;
  const pose = createPose();
  for (const n of BONE_NAMES) {
    const parent = parentBone(n);
    pose[n].p.copy(boneOffset(n)).add(parent ? pose[parent].p : new THREE.Vector3());
  }
  pose.foreR.p.x += 2;
  pose.foreR.q.setFromAxisAngle(new THREE.Vector3(1, 0, 0), 1);
  rig.tear(["foreR"], []);
  rig.apply(pose);
  rig.mesh.updateMatrixWorld(true);
  const stumps: THREE.Vector3[] = [];
  rig.mesh.traverse((o) => {
    if (o !== rig.mesh && o instanceof THREE.Mesh) stumps.push(o.getWorldPosition(new THREE.Vector3()));
  });
  expect(stumps).toHaveLength(2);
  const { index, groups } = rig.mesh.geometry;
  const lid = groups.at(-1)!;
  expect((rig.mesh.material as THREE.Material[])[lid.materialIndex!]).toBeDefined();
  // The last corner of each closing face is the middle of a wound.
  const middles = new Set(Array.from({ length: lid.count / 3 }, (_, i) => index!.getX(lid.start + i * 3 + 2)));
  expect(middles.size).toBe(2);
  for (const v of middles) {
    const at = rig.mesh.getVertexPosition(v, new THREE.Vector3());
    expect(Math.min(...stumps.map((s) => s.distanceTo(at)))).toBeLessThan(1e-5);
  }
  expect(stumps[0].distanceTo(stumps[1])).toBeGreaterThan(1.5);
  rig.mend();
  expect(rig.mesh.geometry).toBe(whole);
  expect(rig.mesh.material).toHaveLength(1);
});

it("armbands go with an arm that is gone, and come back with it", () => {
  const rig = createRig({ ...kit, side: "squad", cloth: "desert", band: 0x2060c0 });
  const bands = rig.mesh.children.find((c) => c instanceof THREE.SkinnedMesh) as THREE.SkinnedMesh;
  const whole = bands.geometry;
  const faces = whole.index!.count;
  rig.tear(["armL"], []);
  expect(bands.geometry.index!.count).toBe(faces);
  rig.tear([], ["armL"]);
  expect(bands.geometry.index!.count).toBe(faces / 2);
  rig.mend();
  expect(bands.geometry).toBe(whole);
});

it("recon and breacher wear gear of their own over an original body, which goes with a lost arm", () => {
  const gearOf = (model: "rifleman" | "recon" | "breacher") => {
    const rig = createRig({ ...kit, model, side: "squad", cloth: "desert", band: null });
    return { rig, gear: rig.mesh.children.filter((c) => c instanceof THREE.SkinnedMesh) as THREE.SkinnedMesh[] };
  };
  expect(gearOf("rifleman").gear).toHaveLength(0);
  expect(gearOf("recon").gear).toHaveLength(1);
  const { rig, gear } = gearOf("breacher");
  const faces = gear[0].geometry.index!.count;
  rig.tear([], ["armL"]);
  expect(gear[0].geometry.index!.count).toBeLessThan(faces);
  rig.mend();
  expect(gear[0].geometry.index!.count).toBe(faces);
});

import type { Foliage, GameMap } from "../shared/map";
import { type Prop, type PropChange, Props } from "../shared/sandbox";
import type { Scenery } from "../shared/scenery";
import type { Leaves } from "./leaves";
import type { Lights } from "./lights";

/** Things put on the debug map during a match. `SceneryView` draws what is solid about them by itself. */
export class PropsView {
  private readonly props: Props;
  private readonly plants = new Map<number, () => void>();

  constructor(
    map: GameMap,
    scenery: Scenery,
    private readonly grow: (list: readonly Foliage[]) => () => void,
    private readonly leaves: Leaves,
    private readonly lights: Lights,
  ) {
    this.props = new Props(map, scenery);
  }

  get all(): ReadonlyMap<number, Prop> {
    return this.props.all;
  }

  apply(changes: readonly PropChange[]): void {
    for (const change of changes) {
      if (change === "clear") for (const prop of this.props.clear()) this.gone(prop);
      else if ("add" in change) this.came(this.props.add(change.add));
      else {
        const prop = this.props.remove(change.remove);
        if (prop) this.gone(prop);
      }
    }
  }

  private came({ id, plants, pieces, lamps }: Prop): void {
    if (plants.length > 0) this.plants.set(id, this.grow(plants));
    this.leaves.grow(plants, pieces);
    if (lamps.length > 0) this.lights.lampsChanged();
  }

  private gone({ id, plants, pieces, lamps }: Prop): void {
    this.plants.get(id)?.();
    this.plants.delete(id);
    this.leaves.forget(plants, pieces);
    if (lamps.length > 0) this.lights.lampsChanged();
  }
}

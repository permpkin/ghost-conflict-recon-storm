/** Reads the parts of missions and surroundings that this game uses. Both are plain text in the style of XML. */

export interface Zone {
  /** Two opposite corners. */
  corners: [number[], number[]];
  facing: number;
}

export interface Actor {
  at: number[];
  facing: number;
  /** The plan their team follows, or null. */
  plan: string | null;
}

export interface Mission {
  name: string;
  environment: string;
  hour: number;
  /** Where the squad can start. */
  starts: Zone[];
  /** Hostile soldiers who are there from the start on normal difficulty. */
  enemies: Actor[];
  /** The paths of plans that have one, by plan. */
  paths: Map<string, number[][]>;
}

export interface Surroundings {
  map: string;
  sky: string | null;
  fog: { color: number; near: number; far: number };
}

const tag = (text: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`, "i").exec(text)?.[1].trim();
const attributes = (text: string) =>
  new Map([...text.matchAll(/(\w+)\s*=\s*"([^"]*)"/g)].map(([, key, value]) => [key.toLowerCase(), value]));
/** The start of every element of a kind, with its attributes, and what is in it. */
const elements = (text: string, name: string) =>
  [...text.matchAll(new RegExp(`<${name}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${name}>)`, "g"))].map(([, own, inside]) => ({ own: attributes(own), inside: inside ?? "" }));

function place(text: string | undefined): number[] {
  const numbers = (text ?? "").split(";").slice(0, 3).map(Number);
  if (numbers.length < 3 || !numbers.every(Number.isFinite)) throw new Error(`"${text}" is not a place`);
  return numbers;
}

function number(text: string | undefined, fallback: number): number {
  const v = Number(text ?? fallback);
  return Number.isFinite(v) ? v : fallback;
}

export function parseMission(text: string): Mission {
  const [hours, minutes] = (tag(text, "TimeText") ?? "12:00").split(":").map(Number);
  const environment = tag(text, "Environment");
  if (!environment) throw new Error("The mission doesn't say where it is");
  const zones = elements(text, "Zone");
  const insertions = zones.filter((z) => z.own.get("insertion") === "1");
  // Levels made for several teams have four bases instead. Places to start again have higher numbers.
  const starts = (insertions.length > 0 ? insertions : zones.filter((z) => ["0", "1", "2", "3"].includes(z.own.get("base") ?? ""))).map(({ own }): Zone => ({
    corners: [place(own.get("pos0")), place(own.get("pos1"))],
    facing: number(own.get("facing"), 0),
  }));
  const enemies = elements(text, "Company").filter((c) => c.own.get("allied") !== "1").flatMap((c) =>
    elements(c.inside, "Team").filter((t) => !/reinforcement/i.test(t.own.get("name") ?? "")).flatMap((t) =>
      elements(t.inside, "Actor").filter((a) => a.own.get("normal") !== "0").map((a): Actor => ({
        at: place(a.own.get("pos")),
        facing: number(a.own.get("facing"), 0),
        plan: t.own.get("plan") ?? null,
      })),
    ),
  );
  const paths = new Map(elements(text, "Plan").flatMap(({ own, inside }) => {
    const points = elements(inside, "Point").map((p) => place(p.own.get("pos")));
    const id = own.get("igorid");
    return id && points.length > 1 ? [[id, points] as const] : [];
  }));
  return { name: tag(text, "MapName") ?? environment, environment, hour: ((hours || 0) + (minutes || 0) / 60) % 24, starts, enemies, paths };
}

export function parseSurroundings(text: string): Surroundings {
  const map = tag(text, "MapFileName")?.split(/[\\/]/).pop();
  if (!map) throw new Error("The surroundings don't name a map");
  const fog = attributes(/<Fog\b([^>]*)>/i.exec(text)?.[1] ?? "");
  const channel = (name: string) => Math.round(Math.min(255, Math.max(0, number(fog.get(name), 160))));
  const plane = number(tag(text, "FarPlane"), 180);
  const far = Math.min(plane, number(fog.get("far"), plane));
  return {
    map,
    sky: tag(text, "SkyboxFileName") ?? null,
    fog: {
      color: (channel("red") << 16) | (channel("green") << 8) | channel("blue"),
      // Some start their fog past where the view ends, to have none.
      near: Math.min(number(fog.get("near"), far * 0.1), far * 0.9),
      far,
    },
  };
}

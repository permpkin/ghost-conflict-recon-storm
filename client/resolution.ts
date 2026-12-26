const SETTING = "lines";

/** How many lines the 3D picture has, from the screens of the game's era up. 0 is as sharp as the screen allows. */
export const RESOLUTIONS = [480, 600, 768, 960, 0] as const;
export type Lines = (typeof RESOLUTIONS)[number];
/** 1024 x 768 on a screen of that shape. */
const DEFAULT: Lines = 768;

const saved = localStorage.getItem(SETTING);
let chosen: Lines = RESOLUTIONS.find((n) => String(n) === saved) ?? DEFAULT;

export const chosenLines = (): Lines => chosen;
export function chooseLines(lines: Lines): void {
  chosen = lines;
  localStorage.setItem(SETTING, String(lines));
}

/** Pixels drawn for each one of the page. Never more than the screen shows, or than is worth the work. */
export function drawnRatio(lines = chosen): number {
  const sharpest = Math.min(devicePixelRatio, 1.5);
  return lines === 0 ? sharpest : Math.min(sharpest, lines / Math.max(1, innerHeight));
}

/** The classic name of a resolution, and what it comes to in the shape of this window. */
export function describe(lines: Lines): string {
  const ratio = drawnRatio(lines);
  const size = `${Math.round(innerWidth * ratio)} × ${Math.round(innerHeight * ratio)}`;
  return lines === 0 ? `Full: ${size}` : `${Math.round((lines * 4) / 3)} × ${lines} class: ${size}`;
}

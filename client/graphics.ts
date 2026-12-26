import { find, make } from "./dom";

const SETTING = "graphics";

interface Choice<T extends string> {
  label: string;
  note?: string;
  options: readonly (readonly [T, string])[];
  usual: T;
}
const choice = <const T extends string>(label: string, usual: NoInfer<T>, options: readonly (readonly [T, string])[], note?: string): Choice<T> => ({ label, options, usual, note });
const onOff = (label: string, usual: "on" | "off", note?: string) => choice(label, usual, [["on", "On"], ["off", "Off"]], note);

/** What costs much per frame is off until somebody turns it on. */
const CHOICES = {
  shadows: choice("Sun and moon shadows", "normal", [["off", "Off"], ["normal", "Normal"], ["fine", "Fine"]]),
  lights: choice("Lights at once", "4", [["2", "2"], ["4", "4"], ["8", "8"]], "Torches, lamps and headlights that light up what is around them, the nearest first"),
  lightShadows: onOff("Shadows from the nearest light", "off"),
  flash: choice("Muzzle flash", "light", [["off", "Off"], ["light", "Light"], ["shadows", "With shadows"]]),
  focus: onOff("Focus blur while aiming", "off"),
  distance: onOff("Distance blur", "off"),
  weather: choice("Rain, snow and sand", "full", [["thin", "Thin"], ["full", "Full"]]),
} as const;
type Choices = typeof CHOICES;
export type Graphics = { -readonly [K in keyof Choices]: Choices[K]["options"][number][0] };

function read(): Graphics {
  let saved: Record<string, unknown> = {};
  try {
    saved = Object(JSON.parse(localStorage.getItem(SETTING) ?? "{}")) as Record<string, unknown>;
  } catch {
    // Somebody edited it by hand. The usual choices are fine then.
  }
  return Object.fromEntries(Object.entries(CHOICES).map(([key, { options, usual }]) => [key, options.find(([id]) => id === saved[key])?.[0] ?? usual])) as Graphics;
}

export const graphics: Readonly<Graphics> = read();

/** Fill in the settings screen. `changed` is called after each choice. */
export function graphicsMenu(changed: () => void): void {
  find("graphics").replaceChildren(
    ...Object.entries(CHOICES).map(([key, { label, note, options }]) => {
      const picks = options.map(([id, name]) => {
        const pick = make("input", "");
        Object.assign(pick, { type: "radio", name: `graphics-${key}`, value: id, checked: graphics[key as keyof Graphics] === id });
        pick.addEventListener("change", () => {
          Object.assign(graphics, { [key]: id });
          localStorage.setItem(SETTING, JSON.stringify(graphics));
          changed();
        });
        return make("label", "pick", pick, make("span", "", name));
      });
      return make("fieldset", "across", make("legend", "", label, ...(note ? [make("small", "", note)] : [])), ...picks);
    }),
  );
}

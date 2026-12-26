import { find, make, makeButton } from "../dom";
import { MODE_NAMES } from "../menu";
import { TICK_RATE } from "../../shared/soldier";
import { REPLAY_EXTENSION } from "./file";
import type { Outcome, ReplayInfo } from "./format";
import { deleteReplay, listReplays, MOST_KEPT, type StoredReplay } from "./store";

const OUTCOME_TEXT: Record<Outcome, string> = { won: "Won", lost: "Lost", draw: "Draw", left: "Left after dying" };

export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

export const describe = (r: ReplayInfo) => `${OUTCOME_TEXT[r.outcome]}, ${r.title}`;

/** Hand a replay to the browser as a download. */
export function saveFile(info: ReplayInfo, file: Blob): void {
  const url = URL.createObjectURL(file);
  const day = new Date(info.at).toLocaleString("sv").replace(" ", "-").replaceAll(":", "");
  const name = info.title.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || "mission";
  const a = make("a", "");
  [a.href, a.download] = [url, `${name}-${day}${REPLAY_EXTENSION}`];
  a.click();
  // Give the download time to start.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** The menu's tab with the replays kept in this browser. */
export class ReplayList {
  private readonly root = find("replays");

  constructor(private readonly links: { watch(file: Blob): void; notice(text: string): void }) {
    const picker = find<HTMLInputElement>("replay-file");
    picker.accept = REPLAY_EXTENSION;
    find("replay-open").addEventListener("click", () => picker.click());
    picker.addEventListener("change", () => {
      const file = picker.files?.[0];
      // So that choosing the same file again counts as a change.
      picker.value = "";
      if (file) links.watch(file);
    });
  }

  refresh(): void {
    listReplays().then(
      (all) => this.root.replaceChildren(
        ...(all.length ? all.map((r) => this.entry(r)) : [`Finished missions appear here. This browser keeps the last ${MOST_KEPT}.`]),
      ),
      (error: unknown) => {
        console.error("Couldn't list replays", error);
        this.root.replaceChildren("This browser doesn't let the game keep replays. Replay files still open.");
      },
    );
  }

  private entry(r: StoredReplay): HTMLElement {
    const { info, file } = r;
    const when = new Date(info.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    const size = file.size < 2 ** 20 ? `${Math.ceil(file.size / 1024)} KB` : `${(file.size / 2 ** 20).toFixed(1)} MB`;
    return make(
      "div",
      "match",
      make("strong", "", describe(info)),
      make("small", "", `${MODE_NAMES[info.mode]}. ${when}, ${clock((info.to - info.from) / TICK_RATE)}, ${size}`),
      make(
        "p",
        "row",
        makeButton("Watch", () => this.links.watch(file)),
        makeButton("Save as file", () => saveFile(info, file)),
        makeButton("Delete", () => {
          deleteReplay(r.id).then(() => this.refresh(), (error: unknown) => {
            console.error("Couldn't delete a replay", error);
            this.links.notice("That replay couldn't be deleted.");
          });
        }),
      ),
    );
  }
}

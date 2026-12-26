import { type Difficulty, DIFFICULTY_NAMES } from "../shared/difficulty";
import { type MatchSummary, type Me, type Mode, type RoomInfo, TEAM_NAMES } from "../shared/protocol";
import { ApiError, call } from "./api";
import { tallies } from "./board";
import { find, make, makeButton } from "./dom";

const HISTORY = "matches";
const HISTORY_LIMIT = 20;
const REFRESH_MS = 5000;

const SIGN_IN_PROBLEMS: Record<string, string> = {
  expired: "That sign-in took too long. Try again.",
  cancelled: "Sign-in was cancelled.",
  failed: "Sign-in didn't work. Try again.",
};

export const MODE_NAMES: Record<Mode, string> = { coop: "Co-op", waves: "Waves", versus: "Versus" };

/** The mode, with the difficulty where there is one. */
const modeOf = (mode: Mode, difficulty?: Difficulty) =>
  mode === "versus" || !difficulty ? MODE_NAMES[mode] : `${MODE_NAMES[mode]} on ${DIFFICULTY_NAMES[difficulty].toLowerCase()}`;

/** Both use the same screen. Classes in `index.html` say which choices belong to only one of them. */
const SETUPS: Record<string, { title: string; from: string }> = {
  solo: { title: "Single player", from: "main" },
  host: { title: "Host a match", from: "multiplayer" },
};

export interface MenuLinks {
  /** The choices for a new match are on show, for one player or for several. */
  openSetup(): void;
  notice(text: string): void;
  joinListed(room: RoomInfo): void;
  /** The screen with replays is on show. */
  openReplays(): void;
  /** Open a public match with the choices under Host a match. */
  openPublic(): void;
}

/** The screens shown outside a match, with the account, public matches and history on them. */
export class Menu {
  me: Me = { account: null, providers: [] };
  private readonly root = find("menu");
  private readonly account = find("account");
  private readonly rooms = find("rooms");
  private readonly history = find("history");
  /** Which one shows, by what follows "screen-" in its id, or one of `SETUPS`. */
  screen = "main";
  private listed: RoomInfo[] = [];

  constructor(private readonly links: MenuLinks) {
    for (const b of this.root.querySelectorAll<HTMLElement>("[data-open]")) b.addEventListener("click", () => this.show(b.dataset.open!));
    find("menu-back").addEventListener("click", () => this.back());
    addEventListener("keydown", (e) => this.key(e));
    find("quick").addEventListener("click", () => this.quickMatch());
    setInterval(() => {
      if (this.screen === "multiplayer" && !this.root.hidden && !document.hidden) void this.loadRooms();
    }, REFRESH_MS);
    const query = new URLSearchParams(location.search);
    const problem = query.get("signin");
    if (problem) {
      links.notice(SIGN_IN_PROBLEMS[problem] ?? SIGN_IN_PROBLEMS.failed);
      query.delete("signin");
      history.replaceState(null, "", `?${query}`);
    }
  }

  async loadAccount(): Promise<void> {
    this.me = await call<Me>("/me");
    this.drawAccount();
  }

  // -- Screens -----------------------------------------------------------------

  private get shown(): HTMLElement {
    return find(`screen-${this.screen in SETUPS ? "setup" : this.screen}`);
  }

  private get about(): { title?: string; from?: string } {
    return SETUPS[this.screen] ?? this.shown.dataset;
  }

  show(screen: string): void {
    this.screen = screen;
    for (const s of this.root.querySelectorAll<HTMLElement>(".screen")) s.hidden = s !== this.shown;
    this.root.classList.toggle("alone", screen === "solo");
    const { title = "", from } = this.about;
    find("menu-title").textContent = title;
    find("menu-back").hidden = from === undefined;
    if (screen in SETUPS) this.links.openSetup();
    if (screen === "multiplayer") void this.loadRooms();
    if (screen === "record") void this.loadHistory();
    if (screen === "replays") this.links.openReplays();
  }

  private back(): void {
    const left = this.screen;
    const { from } = this.about;
    if (from === undefined) return;
    this.show(from);
    this.root.querySelector<HTMLElement>(`[data-open="${left}"]`)?.focus();
  }

  /** Escape goes back. The arrows walk through a list. */
  private key(e: KeyboardEvent): void {
    if (this.root.hidden || e.defaultPrevented) return;
    if (e.key === "Escape") return this.back();
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    const list = this.shown;
    if (!step || !list.classList.contains("list")) return;
    e.preventDefault();
    const entries = [...list.querySelectorAll<HTMLElement>("button, a")].filter((x) => !x.hidden);
    const at = entries.indexOf(document.activeElement as HTMLElement);
    entries.at(at < 0 && step < 0 ? -1 : (at + step) % entries.length)?.focus();
  }

  // -- Account ---------------------------------------------------------------

  private drawAccount(): void {
    const { account, providers } = this.me;
    find("public-note").hidden = account !== null;
    find("public-note").textContent = providers.length
      ? "Sign in to play with strangers. Friends with an invite link don't need to."
      : "Sign-in isn't set up on this server yet, so public matches are closed.";
    find<HTMLButtonElement>("quick").disabled = account === null;
    const open = this.root.querySelector<HTMLInputElement>('[name="visit"][value="public"]')!;
    open.disabled = account === null;
    if (account) {
      this.account.replaceChildren(`Signed in as ${account.name} `, makeButton("Sign out", () => void this.signOut()));
      return;
    }
    if (open.checked) this.root.querySelector<HTMLInputElement>('[name="visit"][value="private"]')!.checked = true;
    this.account.replaceChildren(
      "Playing as a guest ",
      ...providers.map(({ id, label }) =>
        makeButton(`Sign in with ${label}`, () => {
          location.href = `/auth/${id}/start?${new URLSearchParams({ next: location.pathname + location.search })}`;
        }),
      ),
    );
  }

  private async signOut(): Promise<void> {
    try {
      await call("/sign-out", { method: "POST" });
      await this.loadAccount();
      if (this.screen === "multiplayer") this.drawRooms();
    } catch (error) {
      this.links.notice(problemOf(error));
    }
  }

  // -- Public matches ----------------------------------------------------------

  private async loadRooms(): Promise<void> {
    try {
      const rooms = await call<RoomInfo[]>("/rooms");
      // Leave the buttons alone while nothing changed, so a click never lands on one being replaced.
      if (this.rooms.childNodes.length > 0 && JSON.stringify(rooms) === JSON.stringify(this.listed)) return;
      this.listed = rooms;
      this.drawRooms();
    } catch (error) {
      this.rooms.replaceChildren(problemOf(error));
    }
  }

  private drawRooms(): void {
    if (this.listed.length === 0) {
      this.rooms.replaceChildren("No public matches right now. Quick match opens one.");
      return;
    }
    this.rooms.replaceChildren(
      ...this.listed.map((r) => {
        const detail = { coop: "", waves: `, wave ${Math.max(1, r.score[0])}`, versus: `, ${r.score[0]} to ${r.score[1]}` }[r.mode];
        const what = `${modeOf(r.mode, r.difficulty)}${detail}`;
        const join = makeButton("Join", () => this.links.joinListed(r));
        join.disabled = this.me.account === null || r.players >= r.max;
        join.setAttribute("aria-label", `Join ${r.map}, ${what}`);
        return make(
          "div",
          "room",
          make("div", "", make("strong", "", r.map), make("small", "", `${what}. ${r.players} of ${r.max} players`)),
          join,
        );
      }),
    );
  }

  /** The fullest match that still has room, or a new one. */
  private quickMatch(): void {
    call<RoomInfo[]>("/rooms").then(
      (rooms) => {
        const room = rooms.filter((r) => r.players < r.max).sort((a, b) => b.players - a.players)[0];
        if (room) this.links.joinListed(room);
        else this.links.openPublic();
      },
      (error: unknown) => this.links.notice(problemOf(error)),
    );
  }

  // -- History -----------------------------------------------------------------

  /** Keep a finished match in this browser, for people playing as guests. */
  remember(match: MatchSummary): void {
    localStorage.setItem(HISTORY, JSON.stringify([match, ...this.remembered()].slice(0, HISTORY_LIMIT)));
  }

  private remembered(): MatchSummary[] {
    return JSON.parse(localStorage.getItem(HISTORY) ?? "[]") as MatchSummary[];
  }

  private async loadHistory(): Promise<void> {
    try {
      const saved = this.me.account ? await call<MatchSummary[]>("/matches") : [];
      const known = new Set(saved.map((m) => m.id));
      const all = [...saved, ...this.remembered().filter((m) => !known.has(m.id))].sort((a, b) => b.ended - a.ended);
      this.history.replaceChildren(...(all.length ? all.map(matchEntry) : ["Matches you finish appear here."]));
    } catch (error) {
      this.history.replaceChildren(problemOf(error));
    }
  }
}

function matchEntry(m: MatchSummary): HTMLElement {
  const mine = m.you === null ? null : (m.players[m.you]?.team ?? null);
  const outcome = m.mode === "waves" ? `Reached wave ${m.score[0]}` : m.winner === null ? "Draw" : mine === null ? `${TEAM_NAMES[m.winner]} won` : m.winner === mine ? "Won" : "Lost";
  const score = m.mode === "versus" ? ` ${m.score[mine ?? 0]} to ${m.score[mine === 1 ? 0 : 1]}` : "";
  const when = new Date(m.ended).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const minutes = Math.max(1, Math.round(m.seconds / 60));
  const kind = `${modeOf(m.mode, m.difficulty)}, ${m.open ? "public" : m.players.length > 1 ? "friends" : "alone"}`;
  return make(
    "details",
    "match",
    make("summary", "", make("strong", "", `${outcome}${score}, ${m.map}`), make("small", "", `${kind}. ${when}, ${minutes} min`)),
    tallies(m.players, m.mode, m.you),
  );
}

const problemOf = (error: unknown) =>
  error instanceof ApiError ? error.message : "Couldn't reach the server. Try again in a moment.";

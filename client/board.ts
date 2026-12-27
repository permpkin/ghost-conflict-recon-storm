import { DIFFICULTY_NAMES } from "../shared/difficulty";
import { ALONE, type MatchSummary, mostSquads, type PlayerInfo, SQUAD_SIZE, type Tally, type Team, TEAM_NAMES } from "../shared/protocol";
import { find, make, makeButton } from "./dom";
import type { Connection } from "./net";

export interface BoardLinks {
  net(): Connection | null;
  resume(): void;
  /** Go from the ground to commanding from above, or back. */
  toggleCommand(): void;
  leave(): void;
  /** Address that brings a friend into this match. */
  link(): string;
}

const LEAD_IN: Record<Team, string> = { 0: "a", 1: "b" };

/** Longest a table gets before the players are shown in columns. All of them have to fit, because nobody can scroll in a fight. */
const COLUMN = 16;

/** What each player did, grouped by side, in as many columns as it takes. */
export function tallies(players: Tally[], mode: string, you: number | null, extra?: (index: number) => Node): HTMLElement {
  if (players.length <= COLUMN) return tallyTable(players, mode, you, extra);
  const box = make("div", "columns");
  for (const team of [0, 1] as const) {
    const side = players.map((p, i) => ({ p, i })).filter(({ p }) => p.team === team).sort((a, b) => b.p.kills - a.p.kills);
    const columns = Math.ceil(side.length / (COLUMN * 2));
    for (let n = 0; n < columns; n++) {
      const part = side.slice(n * COLUMN * 2, (n + 1) * COLUMN * 2);
      const at = part.findIndex(({ i }) => i === you);
      box.append(tallyTable(part.map(({ p }) => p), mode, at < 0 ? null : at, extra && ((k) => extra(part[k].i))));
    }
  }
  return box;
}

/** One table of what each player did, grouped by side. */
function tallyTable(players: Tally[], mode: string, you: number | null, extra?: (index: number) => Node): HTMLElement {
  const table = make("table", "tally");
  const head = make("tr", "");
  for (const text of ["Player", "Downed", "Went down", "Revived", ...(extra ? [""] : [])]) head.append(make("th", "", text));
  table.append(make("thead", "", head));
  for (const team of [0, 1] as const) {
    const here = players.map((p, i) => ({ p, i })).filter(({ p }) => p.team === team);
    if (here.length === 0) continue;
    const body = make("tbody", LEAD_IN[team]);
    if (mode === "versus") {
      const title = make("th", "", TEAM_NAMES[team]);
      title.colSpan = extra ? 5 : 4;
      body.append(make("tr", "side", title));
    }
    for (const { p, i } of here.sort((x, y) => y.p.kills - x.p.kills)) {
      const row = make("tr", i === you ? "you" : "", make("td", "", p.name));
      for (const n of [p.kills, p.downs, p.revives]) row.append(make("td", "number", String(n)));
      if (extra) row.append(make("td", "", extra(i)));
      body.append(row);
    }
    table.append(body);
  }
  return table;
}

/** The panel shown while the mouse is free, while the scoreboard key is held, and after a match. */
export class Board {
  private readonly root = find("board");
  private readonly title = find("board-title");
  private readonly table = find("board-table");
  private readonly squads = find("board-squads");
  private readonly side = find("board-side");
  private readonly actions = find("board-actions");
  private readonly command = find("board-command");
  private readonly link = find<HTMLInputElement>("board-link");
  private readonly copy = find<HTMLButtonElement>("board-copy");
  private drawn = "";
  private result: MatchSummary | null = null;

  constructor(private readonly links: BoardLinks) {
    find("board-resume").addEventListener("click", links.resume);
    find("board-leave").addEventListener("click", links.leave);
    this.command.addEventListener("click", links.toggleCommand);
    this.link.addEventListener("focus", () => this.link.select());
    this.copy.addEventListener("click", () => {
      navigator.clipboard.writeText(this.link.value).then(
        () => (this.copy.textContent = "Copied"),
        () => this.link.focus(),
      );
      setTimeout(() => (this.copy.textContent = "Copy"), 2000);
    });
  }

  finished(match: MatchSummary): void {
    this.result = match;
  }

  reset(): void {
    this.result = null;
    this.drawn = "";
    this.root.hidden = true;
  }

  /** Called every frame. Redraws only when something changed, so buttons keep their focus. */
  update(show: { free: boolean; held: boolean }): void {
    const net = this.links.net();
    const latest = net?.latest;
    if (!net || !latest) {
      this.root.hidden = true;
      return;
    }
    if (!latest.over) this.result = null;
    this.root.hidden = !(show.free || show.held || latest.over);
    if (this.root.hidden) return;
    this.actions.hidden = !show.free;
    this.link.value = this.links.link();
    // Nobody can join a match in single player.
    this.squads.hidden = this.link.closest("label")!.hidden = net.size === ALONE;
    const state = JSON.stringify([net.players, latest.score, latest.over, show.free, net.you, this.result?.id, squadNow(net), net.roster.length]);
    if (state === this.drawn) return;
    this.drawn = state;
    this.draw(net, net.players, show.free);
  }

  private draw(net: Connection, players: PlayerInfo[], free: boolean): void {
    const { score, over, phase } = net.latest!;
    const me = players.find((p) => p.id === net.you);
    if (net.mode === "versus") {
      this.title.textContent = `${over ? "Final score: " : ""}${TEAM_NAMES[0]} ${score[0]}, ${TEAM_NAMES[1]} ${score[1]}`;
    } else if (net.mode === "waves") {
      this.title.textContent = over ? `You reached wave ${score[0]}` : score[0] === 0 ? "Get ready for the first wave" : `Wave ${score[0]}`;
    } else if (net.sandbox) {
      this.title.textContent = "Debug map";
    } else {
      this.title.textContent = over ? (phase === "won0" ? "Mission complete" : "Mission failed") : net.size === ALONE ? "Mission" : "Co-op mission";
    }
    if (net.mode !== "versus") this.title.append(` (${DIFFICULTY_NAMES[net.difficulty].toLowerCase()})`);
    // After a match, include the people who already left.
    if (this.result && !free) {
      this.table.replaceChildren(tallies(this.result.players, net.mode, this.result.you));
    } else {
      const you = players.findIndex((p) => p.id === net.you);
      this.table.replaceChildren(tallies(players, net.mode, you, free ? (i) => this.playerActions(net, players[i]) : undefined));
    }
    this.command.hidden = !net.commanders || net.sandbox;
    this.table.hidden = net.sandbox;
    this.command.textContent = net.commanded === null ? "Command my squad from above (O)" : "Fight as a soldier (O)";
    this.side.hidden = net.mode !== "versus" || !me;
    if (!me) return;
    this.drawSquads(net, players, me);
    const target: Team = (me.next ?? me.team) === 0 ? 1 : 0;
    const waiting = me.next !== null ? ` You move to ${TEAM_NAMES[me.next]} next round.` : "";
    this.side.replaceChildren(
      `You're on ${TEAM_NAMES[me.team]}.${waiting} `,
      makeButton(me.next !== null ? `Stay on ${TEAM_NAMES[me.team]}` : `Switch to ${TEAM_NAMES[target]}`, () => net.chooseTeam(target)),
    );
  }

  /** The squads on our side that people are in, and a way to change to another or to lead one. */
  private drawSquads(net: Connection, players: PlayerInfo[], me: PlayerInfo): void {
    const side = players.filter((p) => p.team === me.team);
    const now = squadNow(net) ?? me.squad;
    const led = [...new Set([...side.map((p) => p.squad), now])].sort((a, b) => a - b);
    const rows = led.map((squad) => {
      const people = side.filter((p) => p.squad === squad);
      const ai = SQUAD_SIZE - people.filter((p) => !p.commands).length;
      const who = [...people.map((p) => (!p.commands ? p.name : `${p.name} (commander)`)), ...(ai > 0 ? [`${ai} AI`] : [])].join(", ");
      const row = make("p", squad === me.squad ? "you" : "", make("span", "", make("strong", "", `Squad ${squad + 1}`), make("small", "", who)));
      if (squad !== me.squad && people.length < SQUAD_SIZE) row.append(makeButton(squad === now ? "Stay" : "Join", () => net.chooseSquad(squad)));
      return row;
    });
    const last = make("p", "wide");
    if (now !== me.squad) {
      const when = net.mode === "versus" ? "next round" : net.mode === "waves" ? "after this wave" : "next mission";
      last.append(`You fight with squad ${now + 1} for now, and with squad ${me.squad + 1} ${when}.`);
    }
    const places = net.mode === "versus" ? net.size / 2 : net.size;
    const shared = side.some((p) => p !== me && p.squad === me.squad);
    if (shared && new Set(side.map((p) => p.squad)).size < mostSquads(places)) {
      last.append(makeButton("Lead my own squad", () => net.chooseSquad(null)));
    }
    this.squads.replaceChildren(...rows, ...(last.hasChildNodes() ? [last] : []));
  }

  private playerActions(net: Connection, p: PlayerInfo): Node {
    const box = make("span", "row");
    if (p.id === net.you) return box;
    // Removing someone takes at least two votes, so it needs a third person.
    if (net.players.length > 2) {
      box.append(makeButton(p.votes ? `Vote to remove (${p.votes})` : "Vote to remove", () => net.voteRemove(p.id)));
    }
    if (net.open) box.append(makeButton("Report", () => net.report(p.id)));
    return box;
  }
}

/** Squad of the soldier we have right now. */
function squadNow(net: Connection): number | undefined {
  const mine = net.latest?.me?.id;
  if (net.commanded !== null) return net.commanded[0];
  return mine === undefined ? undefined : net.roster[mine]?.squad;
}

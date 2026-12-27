# Ghost Conflict: Recon Storm

Browser squad shooter for up to 64 players, in co-op, against waves or in versus. AI fills every empty slot.
Built with three.js, Cloudflare Workers and Durable Objects.

## Run it

Needs Node 22.19 or newer.

```sh
npm install
npm start          # builds the client, then serves the game on http://localhost:8787
```

The first start asks to set up the local map database. Press Enter to accept.

Open the page in several tabs or browsers with the same room code to play together.

For live reload, run `npm run build` once, then `npm run dev:server` and `npm run dev` in two
terminals and open http://localhost:5173.

| Command | What it checks |
| --- | --- |
| `npm test` | Game rules, maps, message validation, AI and sign-in |
| `npm run test:online` | Real connections, accounts, public matches and maps against a running local server |
| `npm run typecheck` | Client, shared and Worker code |
| `npm run load -- 64 versus desert 20` | How a running local server copes with that many simulated players, on that map, for that many seconds |

## Original Ghost Recon models

If you own Ghost Recon (2001), the game can show its soldiers, weapons, animations, vehicles, trees, grass, walls and props, play its
sounds and voices, and you can play its levels.

1. Copy the game's `Data` and `Mods` folders into `TEMP_DATA_AND_MODS`, next to this file. If the expansions Desert Siege
   and Island Thunder are installed, they are in `Mods` as `Mp1` and `Mp2`, and are converted too.
2. Run `npm run convert`. It writes to `.local/assets` and needs repeating only when the lists below change.
3. Run `npm start` and reload the page. `npm run dev` shows them too.

- **They go online with `npm run deploy`** from a computer that has them in `.local/assets`. The files belong to Ubisoft, so
  you need its permission for that. Move `.local/assets` away first to deploy the game with its own look.
- **Never in git:** it ignores the original folders, `.local/` and `dist/`. A build from a fresh clone has none of them.
- **Limits:** Cloudflare takes files of up to 25 MiB, and 20,000 of them on the free plan. A first visit downloads about
  26 MB of models and 8 MB of sounds, and each level adds its own files when it's opened.
- **On or off:** Settings, Game, Assets switches between "Default", the game's own look and sound, and "Ghost Recon". The
  browser remembers it, and the editors follow it. Each player sees their own choice, and nothing else about the match
  changes. Converted levels can be played with either, and keep their own look. Builds without converted files don't offer it.
- **More sets:** add a line to `ASSET_SETS` in `client/asset-set.ts` and a folder with files named like those in
  `.local/assets/ghost-recon`. Whatever a set lacks keeps the game's own look or sound.
- **Which ones are used** is listed in `client/model-list.ts` and `client/motion-list.ts`.
- **Without them**, or for anything missing, everything keeps its own look. Palms do
  without Desert Siege.
- **Looks:** desert maps and Desert Siege levels use the soldiers, weapons, truck, T-72, plants and surfaces of Desert Siege. Island Thunder
  levels use its soldiers, weapons and BMP. `LOOKS` in `client/model-list.ts` lists what they replace.
- **Walls, buildings, props, roads and painted ground** on every map, and in the editor's 3D view, wear the original's textures at their original size:
  `COVERS` in `client/model-list.ts` lists them for each landscape. Their shapes, where they stop people and bullets, and
  how they break stay the game's own, so maps play the same with and without the files. The original has no separate
  buildings to place: they are part of the ground of each level.
- **Vehicles** are scaled and moved to fit the game's wheels: `VEHICLE_MODELS` in `client/model-list.ts`. Only the look
  changes, never how they drive or where they can be hit.
- **Sounds** are listed in `client/sound-list.ts`: guns, reloads, bullets, blasts, engines, footsteps, wind and birds, cries of
  pain, and what teammates say. `sounds.bin` holds them at 4 bits per sample (`client/sound-pack.ts`). `client/foley.ts` decides
  when soldiers make a sound, `client/sound.ts` how loud it is. Without them, the game makes its own for shots, breaking
  things and engines, and is silent for the rest. Enemies only make a sound of
  noticing someone with the original's voices: they call out when they spot someone or a grenade lands, and chat on patrol.
- **The scope** shows the rings of the original's sniper sight around our crosshair. The original drew no lines.
- `tools/ghost-recon/` reads the original formats: `.wav` sounds, `.chr`, `.qob`, `.pob` and `.map` models, `.bmf` motions, `.rsb` textures,
  and `.mis` and `.env` missions.

### Levels

The 15 missions and 6 multiplayer maps are in the map menu under "Ghost Recon", and the 8 missions and 5 multiplayer maps of
each expansion under "Desert Siege" and "Island Thunder". The training ground is left out.

- **What comes across:** the level's own shapes, textures, baked light, sky, fog and time of day, where the squad starts,
  the enemies and their patrols, plants to hide in, and trees that can be felled.
- **What doesn't:** objectives and scripts, reinforcements, and where vehicles stood. Doors stand open. Multiplayer maps have no enemies
  of their own, so `levels.ts` spreads some out. Shells leave no craters on these levels.
- **How they work:** other maps have one height for each spot. A level is a set of triangles (`shared/level.ts`), so there can
  be tunnels, bridges and several storeys. It comes with a list of every place to walk that can be reached from the start
  (`shared/level-walk.ts`), which the AI uses to find its way (`shared/level-nav.ts`).
- The server reads the same files as the browser, so levels are only offered where both have them: with `npm start`, and online once deployed. `npm run dev` leaves them out.
- **Editing:** open a level in the map editor to change what is in it: starts, enemies, routes, wave entries, vehicles, crates
  and extra cover. The ground, buildings, trees and plants stay as they are. The plan shows the floor from above, and
  "Show up to" (or `[` and `]`) takes storeys off so you can place things inside and in tunnels.
- A saved copy (`LevelEdit` in `shared/map-file.ts`) holds only what was placed and the id of its level, so it plays only on
  a server that has the level. `shared/level-edit.ts` lists what stops one from being saved.
- Levels from the 3D level editor can be edited the same way.
- Vehicles need ways about 3 m wide. Wave vehicles come only from the vehicle entries you place.

### 3D level editor (experimental)

With `npm start`, open "3D level editor" under "Map editors" in the menu, or `/level-editor.html`. It makes levels from scratch and edits
copies of the converted ones, polygon by polygon. The map editor stays separate.

- **Starting:** "New" offers an empty level, or a copy of a Ghost Recon level or one of your own, which stays as it is. "Open"
  goes on with one of your own.
- **Choosing:** points, sides or polygons (1, 2, 3). Shift-click adds, dragging draws a box, L adds the rest of a flat surface.
- **Changing:** drag the handles to move (G), turn (R) or scale (S), or type X, Y and Z. Cut across a polygon (C), split it into
  pieces (K), pull it out (E), join (J), copy (Ctrl+D), delete (X). "Soft reach" pulls nearby points along, for hills.
- **Adding:** ground, slabs, walls, blocks, rooms, stairs, ramps, pillars, or single polygons corner by corner (P).
- **Materials:** the game's own, and on a copy of a converted level also that level's. "Works as" says whether a polygon is a
  floor, a wall, or stops only people or only bullets, and "Made of" how it sounds and sparks.
- **Moving around:** right-drag to look, with WASD, Q and E to fly. Scroll to go closer, Shift+right-drag to slide, Alt+drag to
  circle, F to go to what is chosen. "Hide above" cuts roofs away.
- **Saving** works out anew where people can walk and what covers them (`shared/level-build.ts`), and lists what makes the
  level unplayable. Trees, plants and people move along with the floor under them. Saved levels are in the map menu under
  "My levels".
- **Make a heightmap** opens the level's ground in the map editor as a new map, without buildings. Heights are kept up to 60 m.
- **They stay on your computer**, so that nobody can fill a deployed game's storage: `/api/levels` only answers under `npm start`
  and `npm run dev:server`, and `npm run build` leaves the editor out.
- **Files:** `shared/level-source.ts` holds the polygons, `client/level-editor/mesh.ts` undo, `shape.ts` the operations and
  `import.ts` the way from a converted level. A saved level has both the polygons and the level built from them.

## How it works

- `shared/` holds the game rules. The server and the client run the same code.
- `worker/` has one Durable Object per room. It owns movement, hits, health and rounds, at 30 ticks per second.
- `client/` draws the game, predicts your own soldier and blends everyone else between snapshots.

Each side has a **host**, the player on that side who has been there longest. Their browser runs the AI for
their side and sends an input for each AI soldier, in the same form a player would. The server still applies
those inputs, so a host can't fake hits or health. If a host leaves or hides their tab, another player on that
side takes over and the round continues. While a side has no players, the other side's host runs its AI.

## Menu

The main menu follows the layout of the original Ghost Recon's: a list at the lower left, and screens behind it with a
title, boxes and Back and Deploy at the bottom. Sizes are in `--u`, one step of the original's 640 by 480.

- **Screens:** each is an element with class `screen` and the id `screen-<name>` in `index.html`. `data-from` names the
  screen that Back and Esc lead to, and a button with `data-open="<name>"` opens it. `client/menu.ts` does the rest.
- **Background:** one still picture of the chosen map, drawn once and left on the canvas, so the menu costs nothing per
  frame. `client/vantage.ts` finds a spot in the open above the ground with something to look at. Its brightness is
  evened out, so night maps can be made out.
- **Render resolution:** under Settings, Video. The 3D picture is drawn with 768 lines unless changed (1024 x 768 on a
  screen of that shape) and stretched over the window. Text and markers keep the screen's own sharpness.

## Single player

"Single player" and "Host a match" (under Multiplayer) share one screen, `screen-setup`. Classes `solo` and `multi` in
`index.html` mark choices that belong to only one of them. Versus, match size, joining and sides are for several people.

- **Squad size:** alone, or with one, two or three AI, and which specialists come (`client/squad-picker.ts`).
- **Nobody can join.** The match has one place (`ALONE` in `shared/protocol.ts`). `squadRoles()` lets only such a match have
  a squad of fewer than four.
- **Enemies:** missions keep every enemy the map places. Waves are smaller for squads of fewer than four
  (`WAVES.perMissing`).
- **Commander:** with "Commander" as your place, you can take one to four squads, which gives 16 soldiers at most (`squadCount()`).
  Each squad after the first brings half of the map's enemies again, as in co-op, and larger waves.
- **Alone,** nobody can revive you, so going down ends the mission. Without a medic nobody heals during a mission.

## Squads

- **Choosing:** Host a match asks whether to join the others or to lead a squad of your own. During a match, Esc lists the
  squads on your side, to join one or lead your own. Four people can play as one squad, as four, or in any mix.
- **AI fills every squad to four.** In a match for four, three squads put twelve soldiers in the field. A side has room for
  four squads, or for one per four players when that is more.
- **During a match** a new squad arrives at the start, and brings the enemies of a larger match with it. They appear out of
  sight. AI carries on with a squad its people left, and whoever asks for a squad next gets that one first. The next
  mission starts with only the squads people chose.
- **Versus:** both sides always have the same number of squads. With opponents around, a new one waits for the next round.
- `World.chooseSquad()` in `shared/world.ts` holds the rules.

### Commanders

One player per squad can command it from above, while AI plays all four of its soldiers. Choose "Command my own" in the menu,
or press O during a match. O goes back to being a soldier: the picked one, if only one is picked. The host decides under
Mission whether the match has commanders (on unless switched off). It works in co-op, waves and versus.

- **Picking:** click, drag a box, or 1 to 4. Shift adds and Tab picks everyone.
- **Orders:** right-click sends those picked, or has them man a gun, get in a vehicle, grab someone or hide a body. Drag with the right
  button to set which way they face. Shift adds a waypoint. H holds, B watches toward the pointer, and M is the planning map.
  N, J and K mark enemies, give the go code and fit silencers (see "Marking enemies").
- **View:** WASD or the arrows move, Q and E turn, the wheel zooms, Space goes to those picked. [ and ] take roofs off and
  put them back. Only enemies that somebody on the squad has in view are drawn (`client/spotter.ts`). In versus the server
  also leaves out what the side can't see, and holds the commander's viewpoint within `COMMAND_REACH` of the squad.
- **Several squads** (single player only): 1 to 4 pick a whole squad, as does the top of its column, and a click picks one
  soldier. Colors tell squads apart. Sent to one place, they line up two squads to a row. When you go down to fight in one
  squad, the others keep the orders they have.
- **Other people in the squad** keep their own soldiers and can't be ordered. The squad's score counts for the commander.
- **In the code:** `ledBy()` in `shared/world.ts` says which squads someone commands, and the server checks the host's
  setting and every order. Orders given at once travel in one `orders` message, to stay below the message limit. `client/commander.ts` is the view. A new order needs an entry in its `actions` table.

## Squad gear

"Squad gear" in the menu, and under Esc during a match, sets a main weapon, sidearm, silencers, model, camouflage and skin tone for each
of the four soldiers. The browser remembers them.

- **To add a gun, model or camouflage**, add it to its list in `shared/loadout.ts`. The compiler then asks for the rest: a
  shape in `client/rig.ts`, a sound in `client/sound.ts`, and originals in `client/model-list.ts` and `client/sound-list.ts`. Any soldier can carry any
  gun. Only the medic heals.
- **Who wears what:** the soldier someone plays gets that player's choice. AI soldiers get that of the squad's leader, who is
  whoever has been in the match longest. `dress()` in `shared/world.ts` holds the rules.
- **During a match** soldiers change at once while they haven't fired or been hurt. The others change next mission or round,
  or after the wave, so changing never refills a gun.
- **Checked by the server:** choices arrive as text, and `parseOutfits()` refuses anything that isn't on the lists. Damage,
  magazines and rates of fire come from the server's own copy.
- **Versus:** Alpha wears blue armbands and Bravo red ones, whatever the camouflage.
- **With original models,** woodland, desert and jungle are the uniforms of Ghost Recon, Desert Siege and Island Thunder. The
  other colours are dyed, and faces come with the model. Recon and Breacher have no body of their own there: they wear gear
  of ours (`extras()` in `client/rig.ts`) over the rifleman and the demolition man. `GUN_MODELS` in `client/model-list.ts`
  says what stands in for a gun that wasn't converted.

## Large matches

- **Size:** whoever hosts a match picks 4, 8, 16, 32 or 64 players (`MATCH_SIZES` in `shared/protocol.ts`). Versus starts
  at 8. A side is made of squads of four. Orders, markers, squad cards and switching soldiers stay within your squad.
  See [Squads](#squads) for who is in which. Co-op and wave enemies grow by half for each extra squad, up to 64 alive at once.
- **Updates by distance:** `shared/interest.ts` decides how often each player hears about each soldier and vehicle.

  | Distance | Updates per second |
  | --- | --- |
  | Up to 45 m | 15 |
  | Up to 90 m | 7.5 |
  | Up to 150 m | 3.75 |
  | Farther | 1.9 |

  Teammates count as twice as far away. Whatever a player aims at gets the full rate at any distance, and so does
  everything for a player whose browser runs AI. Deaths and other changes of state go out at once.
- **Fair hits:** soldiers updated less often are drawn a little further in the past. The server works out the same
  delay for each shooter and target, and checks shots against what the shooter saw.
- **Messages:** browsers send 30 inputs a second, packed two to a message at 32 players and three at 64, because
  a Durable Object handles about 1,000 messages a second.
- **Cost:** a full 64-player match sends about 640 messages a second. Cloudflare bills 20 of them as one request, so
  the free plan's 100,000 requests a day last roughly 50 minutes.

## Versus

- First side to win 3 rounds takes the match, or whoever leads after 7. A round lasts up to 5 minutes, then the
  side with more soldiers standing wins it. Sides swap ends every round. The numbers are in `shared/protocol.ts`.
- Players pick a side when they join, or change it from the Esc panel. A change waits for the next round when
  there are opponents over there to spy on. Public matches keep the sides even.
- `shared/sight.ts` works out which enemies each side can see. The server blanks out the rest, so a modified
  client can't show them. The threat ring gets only a rough direction and distance for enemies out of sight.

## Difficulty

Whoever opens a co-op or wave match picks easy, normal, hard or elite, for everyone in it. Versus has no difficulty.

- **Numbers to tune** are in `HARDNESS` in `shared/difficulty.ts`: the share of enemies who carry grenades, how many each of
  them has, and how well they aim, how fast they shoot and how fast they notice someone, compared to normal.
- **Grenades** are handed out by the server, evenly enough that small groups get the right share too (`GrenadeIssue`).
- **Waves** still get harder one by one, starting from there. Nobody in them has grenades before wave 3, and nobody more than
  one before wave 6 or two before wave 10.
- The invite link, the public list, the scoreboard and the history all say which one it is.

## Waves

The squad holds out against wave after wave until everyone is down. The result is the wave they reached.

- **Numbers to tune** are in `WAVES` at the top of `shared/waves.ts`. `planWave()` turns them into one wave: how many
  enemies, how well they shoot, most grenades each, gunners and snipers, directions of attack and vehicles. Vehicles come
  from wave 4 on.
- **Between waves** there are 20 seconds. The fallen come back, and everyone gets full health and ammunition. Supply crates are refilled.
  Bodies, wrecks and enemy vehicles the squad didn't take are cleared away.
- **Limit:** at most 24 enemies are alive at once with one squad, and up to 64 with more, as in co-op. The rest of a wave follows as they fall. Enemies live in fixed
  places in `world.soldiers`, and a `recruits` message tells clients who took over a place. `Soldier.gone` and
  `VehicleStatus.Gone` mark places that are empty.
- **Orders:** wave enemies hear every few seconds roughly where the squad is, so hiding never stalls a wave.
  Anyone stuck and out of sight for 45 seconds is sent in again from elsewhere.
- **Maps** can mark where the squad starts and where waves arrive, on foot or in vehicles (`stands` and `entries`).
  For anything not marked, `findEntries()` picks places around the squad.

## Debug markers

`client/debug-markers.ts` shows what enemies within 120 m see, hear and are about to do, along with the signs over their heads. On by
default. U, or Settings, Game, turns all of it off, and the browser remembers that. Never in versus.

- **Fan:** how far they see someone walking upright in the open, and to which side. The brighter part is how far they would notice
  you right now. The narrow strip in the middle is their focus (`FOCUS` in `shared/ai.ts`), which reaches further. Walls and hills cut it off. Foliage and smoke, which also shorten their sight, don't. None for someone asleep.
- **Blue circles:** how far they hear someone run, and, brighter, your steps or engine right now. Walls shorten that.
- **Line from the eyes:** where they look. **Dashes:** where they are going. **Yellow cross on a post:** where they believe someone to be.
- **Colours:** green at ease, yellow suspicious or on alert, red hunting or looking at you.

Paths come from the browser that runs the AI. Other players in the match see a short line in the direction enemies walk instead.
The reach comes from `enemySight()`, which the AI uses as well.

## Replays

Missions are recorded as they are played. When your soldier goes down, or the squad loses, P leaves the match and plays it back.
"Replays" in the menu has the last ten, saves them as files, and opens such files.

- **What is kept:** every mission that ended, and those left after dying. Up to 30 minutes, counted back from the end.
- **How it works:** a recording is what the server told this player, so a replay of a versus round only shows enemies their
  side could see. `client/feed.ts` puts messages together for both the live connection and `client/replay/replay.ts`,
  which plays a recording back. `recorder.ts` writes it in parts of 20 seconds that each begin with the whole state, which is what makes
  jumping quick.
- **Cameras** are in `client/replay/camera.ts`: follow, orbit, overhead and free.
- **Debug markers** (see below) show in replays too, with T or the button in the bar. Paths are where enemies went over the next
  6 seconds, looked up in the recording. How well enemies see and hear the player at that moment isn't shown. Recordings from
  before enemy thoughts were kept only have what enemies say about their jobs.
- **Files** (`.gcreplay`) hold the map, or only the id of a Ghost Recon level or one from the 3D level editor. Those replays
  need the level to be on the computer that plays them. No models, textures or levels are ever in the file.
- **Files are untrusted.** `check.ts` checks every value before it is used. A new event or field that playback needs has to be
  added there. Raise `REPLAY_VERSION` in `format.ts` when a change makes older recordings play wrongly.

## Friends, public matches and accounts

- **Friends** join with the link or room code and never need an account.
- **Public matches** are listed in D1 (`rooms`) and need an account. Their invite link carries a key that also
  lets in friends without one.
- **Sign-in** is set up in `worker/providers.ts`. Discord and Google are ready and appear once their client id
  and secret are set. To add another, add an entry there. Only the provider's user id and display name are kept.
- **History:** matches with a signed-in player are saved in D1. Guests keep their own list in the browser.
- **Bad behaviour:** more than half of the others, and at least two, can vote a player out. Players with accounts can report
  each other, and a map leaves the public list after three reports. To see reports and ban an account:

  ```sh
  npx wrangler d1 execute DB --remote --command "SELECT target, name, COUNT(*) AS reports FROM reports WHERE kind = 'player' GROUP BY target ORDER BY reports DESC"
  npx wrangler d1 execute DB --remote --command "UPDATE accounts SET banned_at = unixepoch() * 1000 WHERE id = '<target>'"
  ```

`npm start` offers a test account in place of Discord. It works only on localhost and is never deployed.

## Put it online

1. `npx wrangler login`
2. `npx wrangler d1 create ghost-conflict`. Answer no if it offers to edit the config, because the `DB` binding is
   already there. Add the id it prints to that entry in `wrangler.jsonc`, as `"database_id": "<id>"`.
3. `npx wrangler r2 bucket create ghost-conflict-maps`
4. `npm run deploy`. It checks, tests and builds the game, updates the database, and prints the address. Friends can
   play from here on.
5. For public matches, create an application at https://discord.com/developers/applications. Under OAuth2, add
   the redirect `https://<your address>/auth/discord/callback`. Then set its two values:

   ```sh
   npx wrangler secret put DISCORD_CLIENT_ID
   npx wrangler secret put DISCORD_CLIENT_SECRET
   ```

## Maps

Open `/editor.html` to make one: shape the ground on a topographic map, paint it with grass, mud, rubble and more,
switch on water and set its level, then place trees, buildings, enemies and vehicles, and draw routes for them. "View in 3D" shows the map as the game
draws it. Work in progress is kept in the browser until you save.

- **Format:** `shared/map-file.ts` defines a saved map and checks every value in it. `shared/items.ts` lists what
  can be placed and which solids each item is made of. `shared/map-build.ts` turns a file into the world, levels
  the ground under buildings, and lists what makes a map unplayable.
- **Size:** from 120 to 480 m a side (`MAP_SIZES`), and larger maps may hold more objects (`MAX_ITEMS`). Changing the size
  in the editor adds or cuts land all round and leaves everything else in place.
- **Zones:** `client/zones.ts` splits the map into 60 m squares and draws only those close to the camera or in its view this
  side of the fog, with the soldiers and vehicles there. Put anything that stays in place on the map into `zones`, not
  into the scene. This is drawing only: the server and the AI keep running the whole map.
- **Finding solids:** use `solidsAround()` and `solidsAlong()` in `shared/solids.ts` rather than going through all of
  `map.boxes`, so that large maps cost no more per tick.
- **Toilets and places for bodies** ("Between fights" in the editor, `sites` in the file, up to 8) are where co-op enemies go
  when nothing is happening, and where they take the dead after a search. Maps work without them.
- **Built-in maps** are in `shared/maps/`, in the same format, so the editor can open them. The debug map is described below.
- **Storage:** `worker/maps.ts` keeps files in R2 and the list in D1. A map saved while signed in
  belongs to that account and is listed for everyone. A guest's map is unlisted, and only the browser that saved
  it can change it. Saving it again while signed in claims it for the account.
- **In a match:** the first player in a room picks the map. The server sends it to everyone who joins.
- **Routes** are rough lines that enemies walk and enemy crews drive, back and forth or one way. Obstacles are
  steered around. Anyone who notices a player leaves the route and joins it again at its nearest point.
  `shared/route.ts` keeps the order of points and `shared/driver.ts` steers. The host player's browser runs both.
- **Time of day and landscape** set the light, sky and fog in `client/atmosphere.ts`, and how far AI can see.
- **Painted ground** is one number per height sample, holding two surfaces and how they mix (`shared/surface.ts`).
  Mud, snow and sand slow vehicles. Footsteps are louder on rubble and mud, and quieter on grass. Bullets and
  wheels throw up dust in the surface's colour.
- **Wind** has one speed and direction for the whole map and match (`shared/wind.ts`). The map editor sets a map's own, and
  "Wind" in the match setup can replace it. The server sends the result with the map, so everyone and every replay has the same.
- **Water** slows soldiers and vehicles. Soldiers can't go deeper than 1.2 m.

### Debug map

"Debug map" under Testing in the map menu (or `?map=debug` in the address) is an empty, flat map that you command from above.
You have no soldier, nobody else can join, and nothing ends the mission. A menu on the left puts things on the map.

- **Placing:** pick something, then click the ground. Drag to choose which way it faces, or turn props with R. It stays
  picked, so you can place more. Right-click or Esc puts it away.
- **Enemies** guard the spot where you put them, with a radio if you tick it. **Your squads** take four soldiers each, up to
  four squads, and follow the orders under "Commanders". Dead soldiers make room for new ones.
- **Vehicles** come with two enemies aboard or empty. **Guns** stand ready to man.
- **Removing:** press X or "Remove", then click. "Clear all" empties the map.
- Enemies are always drawn, also those that your squads can't see. Debug markers (U) show what they notice and plan.
- There are no replays, because a recording doesn't hold what is added later.
- **In the code:** `shared/sandbox.ts` has what can be placed and the limits. New objects, vehicles and guns appear in the menu
  by themselves. `World.spawn()` places them, and the server refuses it in other matches. Props travel in `props` messages,
  and both sides apply them through `Props`, so that the server and browser keep the same map.

## Light and weather

"Time of day" and "Weather" in the match setup replace what the map says. `shared/conditions.ts` has all choices, with what
each does to sight, hearing, light, haze, ground and wind in `CLIMATES`. The server puts them on the map it sends, as `hour`
and `weather`, so everyone and every replay has the same. Weather brings at least its own wind, unless "Wind" says otherwise.

- **What enemies notice:** sight gets shorter at night and in fog, rain, snow and sand, and rain, wind and sand drown out
  noise. Someone under a lamp, in the beam of a torch or holding one stands out in the dark. The meter goes by the same rules.
- **Lamps:** "Street light" and "Floodlight" are objects in the map editor, and some stand on every built-in map. They are on
  when it is dark (`isDark`), and go out when their glass is shot or their post falls (`shared/lamps.ts`).
- **Torches:** L, also for headlights at the wheel. A third of the guards carry one in the dark, and all of them while
  searching. Squad mates do as the player they follow.
- **Drawing lights:** `client/lights.ts` has a fixed number of real lights, because adding one makes the graphics card build
  every material again. The nearest torches, lamps and headlights get them, and the others only glow.
- **Rain, snow and sand** (`client/weather-view.ts`) move on the graphics card in a block of air around the camera.
  `client/shelter.ts` keeps a grid of the highest thing at each spot, so nothing falls under roofs. Snow and wet ground are
  added to materials by `weathering`.
- **Converted levels** have their light painted in. Another time or weather tints it, and draws our sky instead of theirs.
- **Settings, Video:** shadows, number of lights, shadows of the nearest light and of muzzle flashes, focus blur while
  aiming, distance blur and how thick the weather is (`client/graphics.ts`). Blur and the extra shadows start off.
  Without blur, `client/blur.ts` draws straight to the screen.

## Characters

- **Lean and cover:** `shared/soldier.ts` and `shared/cover.ts` move the real eye, muzzle and hitboxes,
  so what you see is what can be hit. Cover is worked out on every tick from what still stands, parked vehicles included.
- **Taking cover:** `client/cover-move.ts` marks the spot in reach and runs the soldier there on Space, by sending normal
  movement inputs. `Button.Cover` then stays on for as long as the soldier wants to be locked, and `stepBody` keeps them
  against the cover, head down, until they aim or fire. AI soldiers use the same button.
- **Vaulting:** `shared/vault.ts` decides what can be crossed: up to 1.3 m high and 1.4 m deep, with room to land.
  `Button.Vault` starts it, and it runs as a kind of dive in `stepBody`, so hits follow the pose. `NavGrid` can include
  vaults in its paths, marked `over`, which runs to cover, AI soldiers and the lines on the ground all use.
- **Hits:** `shared/impact.ts` turns each hit into a push. Off-centre hits twist the torso, and shots
  follow the twisted gun. Enough push in a short time knocks a soldier down, which one hit in the legs nearly always
  is, and chest hits throw people back (`shoveSpeed()`).
- **Calibres:** `shared/ballistics.ts` has the weight and speed of every round, and how much energy takes off an arm,
  leg or head. Push, damage and lost limbs follow from the energy left at that distance, with no chance involved.
  Bullets slow down over a third of the real distance. Only those who can't be revived lose limbs
  or die from a single .50 cal to the chest.
- **Headshots** kill anyone at once, with any gun, silenced or not. Squad members and players shot in the head can't be revived.
- **Injured limbs:** a bullet in an arm or leg also puts that out of use for up to 30 seconds, longer for bigger rounds
  (`injure()` in `shared/impact.ts`). `ONE_ARM` and `LIMP` hold what it costs. The time only runs while on their feet.
  Being healed to full health ends it. `client/dangle.ts` swings the limb from the body, and it drips blood meanwhile.
- **Guns:** everyone carries a sidearm besides their main weapon. `gunIn()` gives the one in hand, and
  `Button.Sidearm` stays on while that is the sidearm. AI draws it when caught close up with an empty weapon.
- **Fire modes:** H switches between automatic, bursts of three and single shots, on the guns that list `modes` in
  `shared/loadout.ts`. The choice is kept per gun and sent as `Button.Burst` or `Button.Single`, and `pullTrigger()` in
  `shared/soldier.ts` holds the rules. AI soldiers fire as before.
- **Carried grenades** hang on the belt, one for each that is left (`GRENADE_POCKETS`). A bullet that hits one sets off a normal
  blast and takes all that soldier's grenades with it. The body covers them from the front, and they can't be hit in
  vehicles or on someone lying down. How many enemies carry follows the difficulty.
- **Scopes:** aiming the sniper or marksman rifle (`scope` in `shared/loadout.ts`) shows a round, magnified picture, and
  normal sight around it. `client/scope.ts` draws the world a second time for it, which costs frame rate only while aiming.
- **First person:** Y or Settings, Game switches, and the browser remembers it. `client/first-person.ts` draws the gun and
  arms. `Button.FirstPerson` tells the server, because bullets then follow the line from the eyes. Vehicles, mounted guns,
  holds, the commander's view and being down stay in third person.
- **Pace:** Shift is faster in any stance: `SPEED` and `HURRY` in `shared/soldier.ts`. Going faster low down is louder and too fast
  for foliage to hide anyone. It never makes anyone stand up.
- **Dives:** going down while sprinting starts a slide into prone or a roll into a crouch. `shared/dive.ts` gives
  the body's shape at each moment, which both the hit areas and the drawn soldier follow.
- **Falling bodies:** anyone who is hit, blown up, run over, killed or drops more than about 2 m becomes
  14 jointed rigid bodies (`client/skeleton.ts`) in the same physics world as the rubble (`client/physics.ts`).
  `client/ragdoll.ts` drives their muscles: step to keep balance, reach for the wound, put the hands out before
  landing, go limp when dying, push up off the ground. Nothing is a recorded fall.
- **Who decides:** the server decides who goes down, for how long and where. `bodyPoints()` moves the hitboxes
  down over the length of an average fall, and living bodies are steered to end up on them. The dead go anywhere.
- **Cost:** at most 14 bodies move at once and only within 90 m (`MOST_AWAKE`, `FAR`). Others use a plain
  animation. The dead stop being simulated once still, until a blast, a vehicle or a breaking wall disturbs them.
- **Gore:** `client/gore.ts` follows the server's hits, deaths and blasts, and decides nothing itself. The server
  says when a bullet takes a limb or head. `client/wounds.ts` picks what blasts do, from numbers in the hit, so
  everyone sees the same. `client/tear.ts` cuts the
  model there, closes the cut where the skin was one piece, and the ragdoll lets go of that joint. Only the dead lose limbs, because
  the wounded can be revived. `client/blood.ts` flies the drops and keeps at most 540 stains, which vanish with the wall
  or ground they are on. `client/entry-wounds.ts` sticks a wound to the skin where each bullet went in.
  "Blood and gore" under Settings, Game turns the looks off for that browser.
- **Grenades:** `shared/grenade.ts` holds the fuse, blast, throw strength and bounces. The server flies each
  grenade, and the client draws its aiming arc with the same function.
- **Orders:** `client/orders.ts` handles them. Tapping F sends teammates to a "Go here!" marker, and holding it
  toggles follow and hold. B or a wheel click then adds which way to watch, or picks the next seat. Each AI
  teammate keeps their own marker until their order changes. People only see markers, for 20 seconds.
  Players who go down stay with that soldier, on a "You died" screen, until they switch or are brought back.
  Orders outlast switching soldiers. The one a player leaves goes back to the order they had, or else holds their
  position, gun or seat. Taking over someone on their way to a marker doesn't stop them: they keep walking until
  the player steers (`client/cover-move.ts`), and set off again once the player leaves. Moving someone who had already
  arrived for half a second ends their order. AI told to watch one way turns away only for someone nearby who shoots at it.
  Pointed at a mounted gun or a vehicle, it sends them to man it or to take a seat (`client/stations.ts` finds what is
  under the reticle, `shared/world.ts` decides who goes). "Go here!" makes a teammate at the wheel drive there, with
  everyone aboard. Mortar crews shell enemies that anyone on the squad can see.
  Teammates go in the stance they were in when the order came (`Brain.bearing`), and hurry only if Shift was held for it (`Command.fast`).
  On the planning map that is Shift and a click, and for commanders Alt and a right-click, because Shift adds waypoints there.
  A standing teammate still crouches while the player is crouched or lying and all is quiet. Space takes the player to cover the same way.
- **Planning map:** `client/planner.ts` is the map on M. It draws the ground with the map editor's `Topo`, or `FloorPlan` on
  levels, where "Show up to" takes storeys off. The match goes on while it is open. Teammates can be given up to
  `MAX_STOPS` waypoints, which are sent as one list whenever it changes (`path`). `Command.later` holds those still to
  come, and `stepPaths()` in `shared/world.ts` turns to the next one as each is passed. After 12 seconds without getting
  anywhere it skips one. A player who takes over someone on the way runs through the rest (`Mark.via`). The marker and the way to watch belong to the last. Only enemies that somebody on the squad has
  in view are shown.
- **Lines on the ground:** `client/ground-paths.ts` shows the way each teammate will take. It plans in the browser with
  the same rules as the AI, so it needs nothing from the server. Lines are thin dashes that drift toward the end,
  where `client/spot-ring.ts` draws a small circle, with an arc on the side to watch. Cover uses the same marks.

## Enemy awareness

Enemies in co-op act on what they know, not on where players really are. `shared/awareness.ts` keeps that on the
server, so it survives a change of host, and the numbers to tune are in `ALERT` at the top.

- **Last known location:** an enemy who loses sight of a player goes to where they last saw them, searches
  around it, then gives up and goes home. How they do that together is under "Command and idle life".
- **Shouts:** an enemy who sees a player for a second shouts, and everyone within 22 m learns roughly where.
- **Radios:** one enemy in each zone of two or more carries a radio, as does one in four placed singly. They have a pack
  with an antenna and an orange flag. Once they see a player, hear a shout or come under fire, a countdown of 8 seconds
  shows over them. When it ends, others learn of it. Who comes depends on the alert level below. Killing the carrier stops the call.
- **Certainty** (`SURE` in `shared/awareness.ts`): each placed enemy is between 0 and 1 sure of what is going on. Every bullet close by, sighting
  and report from a teammate is evidence, and they get surer over the next seconds. A single bullet out of nowhere leaves
  them confused ("Where from?") for 5 to 7.5 s: they freeze, get low and look about without shooting. Then they go and
  look roughly there. After several bullets they come round in about 2 s and tell the others. The surer they are, the closer their guess of the
  shooter's place, the sooner they fire at someone they see, and the better they aim. Without news they start to doubt again. The difficulty
  changes how fast they think. Waves always know what they came for, and work as before.
- **On alert, a noise or a glimpse** is enough to hunt ("Over there!") instead of going to check ("What was that?").
- **Where a noise came from** is hard to tell. A single one 25 m away seems to come from up to 10 m beside its real place. Each time
  they hear it again from about there they are less far off, and within 5 m there is hardly any doubt (`noiseError` in `ALERT`).
- **Noises:** running, hard landings, engines, breaking things, gunfire and explosions each carry a set distance. Whoever
  hears one goes to check roughly where it came from, if that is close enough to their post. A shot that lands within
  7 m counts as an attack instead: once they have made sense of it, they hunt the shooter and may radio it in.
- **Signs:** `client/enemy-signs.ts` shows "!", "Hunting", "What was that?", "Where from?" and "Back to patrol" over enemies the player can see.
- `world.awareness.inform()` sends an enemy to a place without anyone having seen or heard anything.
- The host's AI only reports who sees whom. `patrol()` in `shared/ai.ts` runs calm behaviour while `lead` is null.
- Versus squads keep their simpler way of sharing sightings, which runs in the host's browser.

### Alert level

`shared/alarm.ts` keeps an alert level from 0 to 3 for co-op missions, with the numbers in `ALARM`. The stars beside the number of enemies
left show it, and blink when nothing has happened for a while. Each enemy only knows what they saw or were told, by voice within 22 m,
by radio or by a messenger. The level shown is the highest that anyone alive knows of, so stopping whoever knows ends the alarm.

- **Incidents** raise it: a body, an explosion, a missing guard, and a fight, which counts again every 6 s. One makes level 1, three make
  level 2, and seven make level 3, at the earliest 20 s after level 2.
- **1:** only those close by deal with it. It ends after a minute without news.
- **2:** everyone the radio reaches is on alert. Each call brings the nearest unit with nothing to do, two at most, and one of them stays at
  the post. They go home after a minute without news. The others search for another minute, and then the level falls to 1.
- **3:** everyone comes. Units further than 65 m away take an empty vehicle close to them and get out at the player's side. It takes 5 minutes
  without news to fall to 2. Whoever knew of level 3 stays on alert for the rest of the mission.
- **Without a radio** the highest rank sends someone to run to the nearest unit ("Get help!"). Its operator then calls the rest.
- **Senses** (`SENSES` in `shared/ai.ts`): at ease guards carry the gun low, see 28% less far, notice things about half as fast and hear footsteps
  only from 60% of the distance. At level 1 they are as sharp as before there were levels. On alert the gun is up, they see and hear further, notice almost twice as fast
  and shoot sooner, and they keep watch from behind something.
- **Pace:** at ease they stroll at about 1 m/s, except to a body or a missing guard. Once wary or on alert they walk about twice as fast.
- **Focus:** they only see that well within 13 degrees to each side of where they look. In the rest of their view they see 60% as far, and notice
  someone half as fast. Once they know you, or within 3 m, that makes no difference to how far they see you.
- **Keeping low:** with a player about, enemies crouch, lie down in the open when it is far, and search from behind walls and crates.

### Command and idle life

The server gives enemies jobs (`shared/jobs.ts`) and sends them to everyone. The host's AI carries them out, and
`client/errands.ts` and `client/soldier-view.ts` draw the gestures.

- **Temper** (`shared/temper.ts`): each enemy gets a rank, a level of aggression and a sense of self-worth when they appear.
- **Under fire:** once they know roughly where the shots came from, placed enemies run for cover while shooting there, and stay in it. The highest rank
  within 28 m sends them forward one at a time ("Move up!"). By temper they go at once, or after one or two reminders. About
  one in ten doesn't wait and runs out in the open. When the leader falls, the next in rank takes over. Waves follow the
  same orders, only faster, and push by themselves too.
- **Lost the player:** after 5 seconds without news the leader sends one or two to look, then has everyone search their own
  side of the place, further out each time. How long depends on the leader's aggression. Then the leader reports
  in, and all go back to their post or route. News of the player at any point starts the fight again.
- The numbers for both are in `CHAIN` (`shared/chain.ts`).
- **Idle** (`CHORES` in `shared/chores.ts`, co-op only): enemies visit the toilet, and get sent to move an ammo box or a parked
  vehicle. They jump aside from vehicles driven by their own side and shout at the driver, but not from a player's.
  All of it stops as soon as they notice something.
- **Bodies:** after a search, the leader has the dead within 45 m dragged to the nearest place for bodies, or to
  the edge of the leader's own post if there is none.

### Suspicion

`shared/vigil.ts` has what tells co-op guards that something is wrong before they see anyone, with the numbers in `VIGIL`.

- **Bodies:** a guard who sees a dead comrade within 28 m runs over and checks them ("Man down!"). A few seconds later everyone
  in earshot searches around the place. Stop the finder first and nobody else knows. Bushes and tall grass hide a body
  from anyone further than 3 m away.
- **Hiding bodies:** G beside a dead enemy drags the body along at a slow walk, and G again lets go. So does anything that needs both
  hands: aiming, firing, reloading or a grenade. F on a body, or a right click as commander, has a teammate do it. They take it to the nearest
  foliage within 45 m, or without any to the most sheltered place nearby, then go back to what they were doing. `shared/haul.ts`
  has the rules, with the numbers in `HAUL`.
- **Missing:** a radio carrier calls all posts every 70 to 110 s. When a dead guard nobody has found doesn't answer, someone goes to
  look at their post. Without a living carrier in reach, nobody is missed.
- **Glimpses and noises:** a guard who nearly recognises somebody goes to look, as they do for a noise. The two closest
  go, and the others keep watch from where they are.
- **After an alarm:** whoever knows of one looks back more often and takes no breaks. The line with the number of enemies left says "Alert",
  "Searching", "On alert" or "Wary".
- **Breaks** (`CHORES`): guards chat in pairs, smoke, and nod off when alone, mostly in the dark. They notice less meanwhile, and a
  sleeper only wakes to a noise or a comrade walking by. Walkers look over their shoulder now and then (`BACKWARD` in `shared/ai.ts`).

## Hiding

`shared/stealth.ts` decides how easy people are to see and hear, with the numbers to tune in `STEALTH`. The AI, the
server and the player's light and noise meter all use it.

- **Light** comes from the time of day, shadows of solids and tree crowns, and roofs. Stance and speed count too.
  Enemies need longer to notice someone who is dim, low, slow or far away. Holding Alt creeps.
- **Foliage:** bushes and tall grass hide anyone in them who is crouched or lying, still or creeping, and hasn't just
  fired. Nobody further than 3 m away can see them. Low grass only hides people lying down. It stops no bullets.
- **Smoke** in the way shortens how far AI soldiers see, on every side, and thick smoke hides people completely beyond 3 m.
  `shared/smoke.ts` works the clouds out from the blast, the wind and the match clock, so what a player sees is what
  blocks the AI. Numbers to tune are in `SMOKE`. In versus the server still sends players who stand behind smoke.
- **Versus:** the server leaves hidden players out of what it sends to the other side, so no setting or modified
  client can show them.
- **Squad mates** keep low and hold fire while the player they follow is crouched or lying, until shooting starts. They
  also leave the first shot of a round to the player unless an enemy comes within 25 m. While quiet, they never give a
  hiding player away.

- **Silencers:** K, or "Silencers" in Squad gear, fits them to every gun a soldier carries, for you and the AI you lead,
  also in the middle of a match. `shared/silencer.ts` has the numbers. Enemies hear a silenced shot within 15 m for a pistol, 18 m
  for a rifle and 30 m for a .50 cal, or where it lands. It shows no flash or tracer, does half the damage except to the head, and never tears anything off. Mounted guns
  can't have one.

### Marking enemies

- **Called out:** AI teammates call "enemy spotted" for whoever they see, which marks that enemy for the squad for 6 seconds.
- **N** marks the enemy you point at as spotted for 12 seconds, again to watch them, and again to clear the mark. Teammates
  leave someone you watch alone until a fight starts, and the mark stays where they were last seen.
- **Holding N** has a teammate kill them on command: the picked one, or whoever is free. They aim
  and wait. The mark says who has them and whether they have a shot. Without anyone free the target is yours.
- **J** is the go code: everyone with a target shoots, and those without a clear shot move up for one. Commanders have the same keys, under the pointer.
- Marks also show on the planning map. `shared/targets.ts` keeps them on the server, `carryOut()` in `shared/ai.ts` is what
  teammates do with them, and `client/target-marks.ts` has the keys and draws them.

## Holds and human shields

G right behind an enemy who hasn't noticed gets an arm round their neck and draws the pistol. `shared/hold.ts` has the rules,
with the numbers to tune in `HOLD`, and `Holds` keeps who holds whom on the server.

- **With a prisoner:** walk slowly, hold G to choke them without a sound, fire to shoot them, aim to shoot past them, or
  press X to push them over and let them go. Going down or being knocked over loses them too.
- **Shield:** a prisoner stops bullets from any side they cover. Enemies don't shoot through a teammate who is held. They
  work their way round to a clear shot instead (`flank()` in `shared/ai.ts`), so keep turning.
- **Radios:** grabbing a carrier cuts off their call. Prisoners neither see, hear nor shout.
- **Orders:** F on an enemy sends the nearest teammate, or the one picked, round behind them. The order is off once the enemy
  notices. The teammate then keeps hold and can be sent about like anyone else. F on their prisoner has them killed.
- **Versus** works the same, but prisoners get loose after 5 seconds. People have to hold G for that.
- **In snapshots** the last field of a soldier's row says who holds whom. `Body.hold` lets the browser predict the holder.

## Vehicles

There are a jeep, Humvee, UAZ, pickup and truck, the armoured carriers BMP and Bradley, and the tanks T-62, T-72, T-80 and
M1. `VEHICLES` in `shared/vehicle.ts` lists their seats, speed and strength. That file also holds the driving physics, which the server
and the driver's browser both run. `shared/fleet.ts` runs only on the server and decides who sits where,
crashes, damage and explosions.

- The first player in drives. Passengers can shoot, the driver can't.
- **Armour** turns on the spot. The second seat aims and fires the turret, which never runs out but needs loading.
  R moves the driver to the gun, and Space takes the wheel back.
  Rifle bullets hardly scratch the hull, while grenades, mortars and shells do real damage. The crew inside can't be hit until it blows up.
- No built-in map has armour, and it comes in no wave. Place it in the map editor or on the debug map, with an enemy crew if you like.
- AI squad mates on follow get in with a player and get out with them. They never drive.
- Vehicles placed for an enemy crew only have one in co-op. The crew stops and gets out when alerted, then drives
  on. In armour the driver and gunner stay in and fight. Once a vehicle is empty, players can take it.
- Nobody can board a vehicle that has an enemy in it.
- A vehicle at zero condition burns for four seconds, then explodes.
- Tyres pop one at a time. Each flat drops that corner, halves its grip, drags, lowers top speed and pulls the
  steering to that side. `flats` is part of the vehicle state, so the driver's browser predicts it too.
- A bullet breaks every window it crosses and carries on, so it can hit whoever is behind. Hard crashes and
  explosions break windows too. Nothing is repaired until the next round.
- Hulls call `world.ram()` on contact. The driver's browser predicts the same crash with `scenery.wouldBreak()`.

## Supply crates and guns

Green crates with hazard stripes sit in enemy areas and hold two kits each. G takes a kit, G again sets it up where
the yellow outline shows, and whoever sets it up is on the gun. G leaves it, and holding R packs it up again.

- **Kits:** `shared/kits.ts` lists them and all their numbers. The machine gun covers an arc behind a shield. The
  mortar needs open sky, and looking up or down sets how far it fires.
- **Guns are manned, not automatic.** Anyone can use, take over or destroy one, enemies included. `shared/ai.ts`
  picks posts for AI soldiers, who only man guns that are already set up.
- **On the server:** `shared/arsenal.ts` owns crates, kits and guns. Every snapshot carries them all in `k`, so
  late joiners need nothing extra. `world.arsenal.restock()` refills the crates during a round.
- **A new kind of kit** needs an entry in `KITS`, a model in `client/kit-models.ts` and a sound in
  `client/sound.ts`. The editor, prompts and AI read the rest from `KITS`.

## Destruction

- **What breaks:** `shared/scenery.ts` divides walls, roofs, fences, sandbags and trees into cells. The
  server decides which cells break, and drops any that nothing holds up. Rocks never break.
- **What is solid:** `map.boxes` always lists what still stands, on the server and on every client. Read it
  each time you need it, because it is replaced when something breaks.
- **Windows:** panes are solids of kind `glass`. Rays and sight ignore them, and `panesBetween()` finds the ones
  a bullet or grenade breaks on its way.
- **Craters:** explosions lower `map.heights` itself (`shared/ground.ts`), so read the terrain each time too.
  A spot never sinks more than 0.8 m. Built things have footings that deep, and the ground under crates and
  drums stays put, so nothing is left hanging. Each match has its own heights, and a new round restores them.
- **Smoke:** explosions throw up clouds that drift with the wind, spread and thin out within a minute, while the crater
  smokes on for about 15 seconds. `client/smoke-view.ts` draws them, along with the smoke of engines, wrecks and gun barrels,
  which only looks and hides nobody. Smoke goes through walls. Dust drifts too.
- **Bullet holes:** `client/bullet-holes.ts` puts one in whatever a bullet hits: ground, walls, wood, metal, rocks,
  trees and vehicles. They stay through every round until the player leaves, or until what they are in breaks. Past `MOST_HOLES`
  (30,000, and 500 per vehicle) the oldest goes. Each browser keeps its own, so late joiners don't see earlier ones, nor does
  anyone see those of shots more than 150 m away. Jumping in a replay clears them.
- **Joining late:** a `scenery` message with all damage and craters so far follows every roster.
- **Vehicles and explosives:** call `world.ram()` and `world.explode()`. `scenery.wouldBreak()` predicts a ram.
- **Loose pieces:** `client/debris.ts` throws bricks, planks and felled trunks into the Rapier world of `client/physics.ts`. They are
  visual only, so each player's rubble settles a little differently. `client/sway.ts` bends trees
  that are hit or bumped. Everything else stands still until it breaks. Trees barely move for bullets and people, only for explosions and vehicles.
- **Leaves:** `client/leaves.ts` drops leaves, blades and twigs where bullets cross a crown, bush or tall grass.
  Enemy shots leave the plant they come from alone, so nothing marks a hiding place.

## Current limits

- A match lives in memory, so redeploying or restarting the server ends it.
- Nothing stops a modified client from aiming for its player, or a host from aiming too well for their own AI.
- In co-op the browser hides unseen enemies from a commander, so a modified client could show them all.
- While one side has no players, the other side's host sees everything, because it runs both sides' AI.
- Discord sign-in has only been tested against a stand-in, and Google sign-in hasn't been tried.
- Without converted files, all models, textures and sounds are generated placeholders.

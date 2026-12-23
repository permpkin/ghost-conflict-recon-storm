# Ghost Conflict: Recon Storm

Browser squad shooter for 1–4 players in co-op, or up to 8 in versus. AI fills every empty slot.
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
| `npm test` | Game rules, maps, message validation and AI |
| `npm run test:online` | Eight real connections against a running local server |
| `npm run typecheck` | Client, shared and Worker code |

## How it works

- `shared/` holds the game rules. The server and the client run the same code.
- `worker/` has one Durable Object per room. It owns movement, hits, health and rounds, at 30 ticks per second.
- `client/` draws the game, predicts your own soldier and blends everyone else between snapshots.

The first player in a room is the **host**. Their browser runs the AI and sends an input for each AI
soldier, in the same form a player would. The server still applies those inputs, so a host can't
fake hits or health. If the host leaves or hides their tab, another player's browser takes over and
the round continues.

## Maps

Open `/editor.html` to make one: paint the heightmap in greyscale, then place trees, buildings, enemies and
vehicles. Work in progress is kept in the browser until you save.

- **Format:** `shared/map-file.ts` defines a saved map and checks every value in it. `shared/items.ts` lists what
  can be placed and which solids each item is made of. `shared/map-build.ts` turns a file into the world, levels
  the ground under buildings, and lists what makes a map unplayable.
- **Built-in maps** are in `shared/maps/`, in the same format, so the editor can open them.
- **Storage:** `worker/maps.ts` keeps files in R2 and the list in D1. The browser that saves a map gets a key,
  and only that key can change or delete it. The `owner` column is for accounts, which don't exist yet.
- **In a match:** the first player in a room picks the map. The server sends it to everyone who joins.
- **Time of day and landscape** set the light, sky and fog in `client/atmosphere.ts`, and how far AI can see.
- **Water** slows soldiers and vehicles. Soldiers can't go deeper than 1.2 m.

## Characters

- **Lean and cover:** `shared/soldier.ts` and `shared/cover.ts` move the real eye, muzzle and hitboxes,
  so what you see is what can be hit. Cover reads `map.boxes` on every tick.
- **Hits:** `shared/impact.ts` turns each hit into a push. Off-centre hits twist the torso, and shots
  follow the twisted gun. Enough push in a short time knocks a soldier down.
- **Ragdoll:** `client/ragdoll.ts` shows the stumble, fall and get-up. It is visual only; the server
  decides who is down and for how long.
- **Grenades:** `shared/grenade.ts` holds the fuse, blast, throw strength and bounces. The server flies each
  grenade, and the client draws its aiming arc with the same function.
- **Orders:** `client/orders.ts` handles follow, hold and "Go here!" markers. AI obeys them, and people
  only see the marker.

## Vehicles

The jeep seats 4 and the truck seats 8. `shared/vehicle.ts` holds the driving physics, which the server
and the driver's browser both run. `shared/fleet.ts` runs only on the server and decides who sits where,
crashes, damage and explosions.

- The first player in drives. Passengers can shoot, the driver can't.
- AI squad mates on follow get in with a player and get out with them. They never drive.
- Nobody can board a vehicle that has an enemy in it.
- A vehicle at zero condition burns for four seconds, then explodes.
- Hulls call `world.ram()` on contact. The driver's browser predicts the same crash with `scenery.wouldBreak()`.

## Destruction

- **What breaks:** `shared/scenery.ts` divides walls, roofs, fences, sandbags and trees into cells. The
  server decides which cells break, and drops any that nothing holds up. Rocks never break.
- **What is solid:** `map.boxes` always lists what still stands, on the server and on every client. Read it
  each time you need it, because it is replaced when something breaks.
- **Joining late:** a `scenery` message with all damage so far follows every roster.
- **Vehicles and explosives:** call `world.ram()` and `world.explode()`. `scenery.wouldBreak()` predicts a ram.
- **Loose pieces:** `client/debris.ts` simulates bricks, planks and felled trunks with Rapier. They are
  visual only, so each player's rubble settles a little differently. `client/sway.ts` bends trees and rocks
  props that are hit or bumped.

## Current limits

- A match lives in memory, so redeploying or restarting the server ends it.
- Every client receives every soldier's position, and in versus the host's browser also runs the
  other team's AI. Both need attention before public matches.
- Anyone can save maps, limited only by a rate limit per address, and all saved maps are listed publicly.
- All models, textures and sounds are generated placeholders.

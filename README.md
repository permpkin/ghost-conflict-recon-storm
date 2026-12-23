# Ghost Conflict: Recon Storm

Browser squad shooter for 1–4 players in co-op, or up to 8 in versus. AI fills every empty slot.
Built with three.js, Cloudflare Workers and Durable Objects.

## Run it

Needs Node 22.19 or newer.

```sh
npm install
npm start          # builds the client, then serves the game on http://localhost:8787
```

Open the page in several tabs or browsers with the same room code to play together.

For live reload, run `npm run build` once, then `npm run dev:server` and `npm run dev` in two
terminals and open http://localhost:5173.

| Command | What it checks |
| --- | --- |
| `npm test` | Game rules, message validation and AI |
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

## Current limits

- A match lives in memory, so redeploying or restarting the server ends it.
- Every client receives every soldier's position, and in versus the host's browser also runs the
  other team's AI. Both need attention before public matches.
- All models, textures and sounds are generated placeholders.

# Chinese Checkers

Chinese checkers (Sternhalma) for 2 to 6 players. The board plays pass and play on one screen, and the same page can join a live room for six phones.

Play together: https://nastybaster.github.io/chinese-checkers/ (one room, six seats, no codes)
Pass and play on one screen: https://nastybaster.github.io/chinese-checkers/?local=1

The room server is a Cloudflare Worker with one Durable Object and a fixed room name:
https://chinese-checkers-room.rsn007.workers.dev

- 121 holes on a six-pointed star, six home triangles of ten pieces.
- Two to six players. Seats are spread evenly round the star: opposite triangles for two, alternating for three, and so on.
- A move is a single step to a neighbouring hole, or a chain of jumps over single pieces. No captures.
- Fill the triangle opposite your start with all ten pieces to win.

## The live room

`worker.js` is a Cloudflare Worker with one Durable Object per game and a single fixed room name, so there is one URL and no codes. It uses the WebSocket hibernation API: an idle room holds no billable time.

The server is authoritative. It checks the turn, the adjacency, the jump legality and the whole chain before it accepts a move, then broadcasts the new position.

Seats: six. A player claims a free seat on arrival; the host starts once two are seated and the seats lock, so later arrivals watch. A browser that reloads reclaims its own seat with the token it keeps in local storage. A reset starts a new game and frees every seat.

It is deployed and the page points at it. To redeploy:

```
CLOUDFLARE_ACCOUNT_ID=<account id> npx wrangler deploy
```

`index.html` holds the room address in `ROOM_URL` (`wss://chinese-checkers-room.rsn007.workers.dev/ws`). Leave it empty and the page only does pass and play.

`wrangler.toml` binds the room class as `ROOM` with a SQLite-backed Durable Object migration, which is what the Workers free plan uses.

## Files

- `index.html`: the whole game, one static page, no dependencies.
- `worker.js`: the room server, with the same rules engine the page runs.
- `wrangler.toml`: Worker configuration.

# MORQ

A two-player sealed-bid duel. Both players start with 100 coins and bid in secret each round. The higher bid wins the round, and **both players pay their bid**. On a tie nobody pays or scores. First to 5 wins; with no winner after 15 rounds it is a draw.

## Run it

```bash
npm install
npm start          # http://localhost:3000
npm test           # rule tests
```

Open the page in two browser windows (or on two phones on the same network, using `http://<your-computer-ip>:3000`) to play.

Settings (environment variables):

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | 3000 | Port to listen on |
| `ROUND_SECONDS` | 30 | Time per round; a missing bid counts as 0 |
| `RECONNECT_SECONDS` | 60 | How long a disconnected player keeps their seat before forfeiting |

## On phones

The site works in any phone browser. It is also a Progressive Web App: on Android/Chrome choose **Install app** or **Add to Home screen**, on iPhone/Safari use **Share → Add to Home Screen**. Installing needs the site to be served over **HTTPS** (any normal host gives you that; `localhost` also works for testing).

## Files

```
engine.js              Game rules only, no networking. Used by the server; reusable for bots/simulations.
server.js              Express + Socket.IO: lobby, challenges, sessions, round timer, reconnection.
bots/                  Built-in bots (RND25)
public/index.html      The page
public/game.js         Browser client
public/styles.css      Mobile-first styling
public/manifest.webmanifest, public/sw.js, public/icons/   Installable-app (PWA) bits
test/engine.test.js    Rule tests (node --test)
```

## How the client talks to the server (Socket.IO)

Client → server (each takes an optional acknowledgement callback):

| Event | Data | Notes |
|---|---|---|
| `join` | `{ name }` | Enter the lobby (or change name). Ack returns `{ ok, token }`; store the token. |
| `resume` | `{ token }` | After reconnecting: get your session (and seat) back. |
| `challenge` | `{ id }` | Challenge a player from the lobby list (one open challenge at a time). |
| `cancelChallenge` | – | Withdraw your challenge. |
| `respond` | `{ id, accept }` | Accept or decline a challenge from player `id`. |
| `playBot` | `{ id }` | Start a game against a bot (e.g. `rnd25`). |
| `bid` | `{ bid }` | Whole number, 0 to your coins, once per round. |
| `rematch` | – | After a game ends; starts when both ask (bots always agree). |
| `leaveMatch` | – | Back to the lobby (forfeits a running game). |
| `leaveLobby` | – | Back to the name screen. |

Server → client: `state` (the full picture for *this* player: `phase` is `idle`, `lobby` or `match`, plus the lobby list or the game), `notice` (a short message to show, e.g. "Bob declined your challenge"), and `replaced` (the same player opened another tab).

## Bots

Bots live in `bots/`. A bot is a function `decide(view) → bid` that gets exactly what a human player sees. Add a new one by creating `bots/<name>.js` exporting `{ id, name, description, decide }` and listing it in `bots/index.js`; it appears in the lobby automatically.

**RND25** (`bots/rnd25.js`) plays the obvious bid when there is one, checked in this order, otherwise a random 0–25:

1. No coins → 0
2. One win from victory and more coins than the opponent → all in (guaranteed win)
3. Opponent one win from victory → opponent's coins + 1 (guaranteed block), or all in if it can't afford that
4. Opponent has 0 coins → 1
5. Nobody can reach 5 wins in the rounds left → 0 (it's a draw anyway)

Bots wait 0.8–3 s before bidding so the game feels natural (`BOT_MIN_DELAY_MS`, `BOT_MAX_DELAY_MS`).

The server works out who you are from your session; it never trusts a player number sent by the client.

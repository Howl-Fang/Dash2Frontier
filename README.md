# Dash2Frontier

A two-player, real-time mining race for the browser. Each player opens the game in their own browser, joins the same room, and starts at opposite ends of one shared seam. You move continuously, drill the blocks you face, aim skills with the mouse to slow the rival down, and win by entering the upper or lower **energy gate** on the rival's baseline.

This is the **COMP4021 project core prototype**: account registration and sign-in, room pairing, a complete networked match, results and rematch, and a global leaderboard ranked by wins.

## Quick start

Node.js 20 or later is required (development was verified on Node 24).

```bash
npm install
npm start
```

Open <http://localhost:8000>.

To play with two people:

- **Same computer:** open two browser windows. **The login state is stored per browser (cookie), so two tabs in the same browser share one account**, and one account cannot occupy both seats. To demo two different accounts, use a normal window plus a private window, or two different browsers. You can also have one player sign in and the other join as a guest.
- **Same LAN:** both players open the `http://<LAN-IP>:8000` address printed when the server starts, for example `http://192.168.1.23:8000`. Do not give the other player a `localhost` URL.
- **First screen:** a new visitor lands on the home page: the full description and instructions are on the left (gameplay loop, controls, block hardness, lucky blocks, cheat mode, how to start), and the **Mine access** panel on the right offers sign-in, registration, or **Continue as guest**. One player clicks **Create Room** and sends the **five-digit numeric room code** (for example `05981`; leading zeros are valid) to the other player, who types it in and clicks **Join**. The three-second countdown starts automatically once both seats are filled.
- A returning player with a valid session skips the instructions and lands directly on the room menu.

## Accounts and leaderboard

- **Home screen:** the account panel is on the right-hand side of the home page. Links switch between sign-in, registration, and **Continue as guest**.
- **Registration:** username (3–16 letters, numbers, or underscores), an emoji **avatar**, a **display name** (at most 16 characters), and a password (6–64 characters, confirmed once). The account system follows the COMP4021 Lab 5 game-room flow. The server validates the submitted fields and rejects duplicate usernames, while the browser also checks that the two passwords match. Registration signs the player in immediately.
- **Sign-in:** usernames are the login handle; the avatar and display name identify the player in the account card and leaderboard, and the display name is used in the mine. A wrong username and a wrong password return the same error, so the API does not reveal which accounts exist. Successful sign-in rotates the session id to prevent session fixation.
- **Session:** the login state is stored in an HTTP-only cookie (`express-session`). The session data is written to `data/sessions.json` with an atomic temp-file + rename write, so a page refresh, a browser restart, or a server restart keeps the player signed in. Signing out removes the account from the session and returns the player to the home screen.
- **Guest:** no username is required. Guests appear as **Guest** in the lobby, mine, and results, play exactly the same game (skills, cheat mode, and all), but their matches are never written to the leaderboard. A guest can click **Sign in** on the menu account card to return to the account panel.
- **One seat per account:** the same account cannot occupy both seats of a room, which prevents a single match from being recorded twice. Explicit guest mode is exempt because a guest seat is not recorded.
- **Password storage:** passwords are hashed with **argon2** (the Lab 5 account system), never stored in plain text, and the hash is never sent to the browser.
- **Stats and ranking:** when a match ends, the server records the result for each signed-in seat: matches, wins, losses, draws, fastest breach time, blocks mined, skills used, cells moved, best progress, and the last-played timestamp. The room menu and the results overlay each show a Top 10 **Frontier ranking**, sorted by wins, then win rate, then fastest breach, then blocks mined.
- **Account data:** `data/users.json` uses the Lab 5 shape keyed by username (avatar, name, argon2 hash) plus the project's `createdAt` and `stats` fields. Writes use a temp file + atomic rename; a corrupt file is backed up as `users.json.corrupt-<timestamp>` and the server starts with an empty account table instead of crashing. Runtime files under `data/` (accounts, sessions, and the cookie signing secret) are gitignored.

Change the port:

```bash
PORT=8080 npm start
```

Run the tests:

```bash
npm test
```

## Gameplay

- A match lasts at most four minutes.
- On each baseline, only the **top stretch (rows 0–6)** and the **bottom stretch (rows 21–27)** are energy gates; the middle 14 rows are sealed with bedrock. **The middle spawn area is not a finish line.**
- A player wins immediately when their center enters the rival's outermost column on any gate row.
- If time runs out before a breach, the player whose planar distance to the nearest enemy gate is shorter wins; an exact tie is a draw.
- The map is 72×28 and 180° rotationally symmetric. It generates mineral veins, bedrock clusters, lucky blocks along the top and bottom, and a themed centre pattern (taiji / concentric rings / hollow corridor). A 2026-11-24 adjustment removed the vertical bedrock faults and horizontal bedrock shelves so the map would not split into narrow, unreachable slivers; after the lucky-block density increase, the base bedrock probability was raised to 9%. Every generation verifies that both the top and bottom gates are reachable, that the shortest mining route takes about 2.3–3.5 minutes, and that the route involves a detour; otherwise the map is regenerated (up to 200 attempts), with a guaranteed-connected cross-tunnel fallback in the extreme case.
- Dark riveted blocks are **bedrock**: they cannot be broken and must be routed around.

### Continuous movement and automatic drilling

- Player positions are continuous floating-point cell coordinates, not cell-snapped jumps.
- `WASD` / arrow keys move continuously in four directions. Narrow tunnels get a small "lane assist" so the miner does not catch on corners.
- The block the player faces and touches is drilled automatically; releasing the direction keys still finishes the current block.
- Turning away, choosing another block, or walking off cancels or switches the current dig target and resets progress to zero.
- **Breaking a block does not automatically move the player into the cleared cell.** Keep holding a direction to advance; release to stay put.

### Blocks

| Block | Mining time |
| --- | --- |
| Soil | 1.0 s |
| Sandstone | 1.8 s |
| Granite | 2.8 s |
| Obsidian | 4.0 s |
| Hard Ice (Frostbite) | 4.0 s |
| Bedrock | never |
| Barricade (skill) | 5.0 s |
| Lucky Block | 0.3 s × cells in the cluster |

### Lucky blocks

Lucky blocks spawn only in the top and bottom stretches of the map (rows 1–6 and 21–26) and are mirrored in pairs by the 180° symmetry, so both players get identical chances. The current density is 28 clusters per half. They are placed as **clusters**: 55% one cell, 30% two cells, and 15% three cells. Breaking the whole cluster clears it at once and rolls one effect per cell simultaneously (up to three effects); the mining time also scales with the cell count (0.3 s × cells). The visual is the classic gold block with a white question mark. Once broken, an effect is drawn by weight:

| Type | Effect | Default target | Notes |
| --- | --- | --- | --- |
| Buff | **Echo** | Self | For 8 seconds, each dig also breaks the block directly ahead |
| Buff | **Reject** | Self | Immune to all debuffs for 12 seconds |
| Buff | **Luck** | Self | The next two lucky blocks are guaranteed buffs (four-leaf-clover SVG icon; Luck itself cannot be rolled again) |
| Buff | **Apotheosis** | Self | The next skill cast is empowered: Build → MegaBuild (3×1), Overdrive → HyperDrive (speed ×5), Cryo → Frostbite (5×5 Hard Ice), Blast → GigaBlast (7×7 circle) |
| Debuff | **Invert** | Rival first | Movement and facing are reversed for 6 seconds |
| Debuff | **Fog** | Rival first | For 8 seconds the player sees only a limited radius; unseen areas are covered in dark grey fog, and the view contracts/expands at the start and end |
| Debuff | **Drain** | Rival first | Instantly empties all energy |
| Debuff | **Lag** | Rival first | Skill cooldowns ×1.8 for 10 seconds |
| Debuff | **Freeze** | Rival first | Frozen in place for up to 6 seconds; a thaw ring around the miner fills when direction keys are mashed but decays over time, so only fast mashing breaks out early |
| Debuff | **Misfortune** | Rival first | For 12 seconds, lucky blocks this player digs only apply debuffs to themselves |
| Tradeoff | **Lockdown** | Global | Both energy gates are sealed with a red X for 8 seconds; players inside are pushed out and no goal is scored (symmetric for both players) |
| Tradeoff | **Hijack** | Self | Cannot turn for 10 seconds and keeps drilling in the current direction, but mining is ×3 |
| Tradeoff | **Exam** | Self | Three multiple-choice addition/subtraction questions (numbers up to 100) in 10 seconds; all correct gives mining ×2 for 20 seconds, otherwise ×0.5 |
| Tradeoff | **Balance** | Self | For 5 seconds: mining ×3 while behind on horizontal progress, ÷3 while ahead, random when level |
| Tradeoff | **Mundane** | Self | Immune to all buffs and debuffs for 15 seconds (tradeoffs are not immune) |
| Terrain | **Soften** | Terrain | Turns the 7×7 mineable rock around the lucky block into soil |
| Terrain | **Wall** | Terrain | Turns the player's entire column (except their own cell) into obsidian |
| Terrain | **Harden** | Terrain | Turns the 3×3 rock around the lucky block into obsidian |

- **Targeting rules:** buffs and tradeoffs normally affect the digger; debuffs have an 80% chance to hit the rival and a 20% chance to hit the digger. Holding Luck forces buffs; holding Misfortune forces self-targeted debuffs.
- **Immunity rules:** Mundane blocks every buff and debuff; Reject blocks every debuff. Immune effects still broadcast a RESISTED cue.
- Terrain effects never rewrite the two baselines or the cell occupied by either player, so they can never seal a gate or bury a player in a block.
- A lucky block destroyed by Blast does not trigger its effect; only a real dig rolls the reward.
- Effect selection, targeting, immunity, and all numeric application are performed on the server.

### Status and feedback

- **Above a miner:** events that happen to a player (frozen, drained, lag, luck, hijack, lockdown, and so on) appear as floating text above that character, stacked upward so multiple events do not overlap.
- **Above the map:** global events (match start, lockdown on/off, cheat mode, exam results) appear in a notice strip in the blank space above the map.
- **HUD player cards:** only the timer, energy, and statuses remain. The per-player progress bars were removed because the top timer already shows both players' progress. The energy bar spans the card, with the `Energy` label at one end and the live number inside the bar. Statuses are icon-first with a short label under the icon (for example ECHO / APO / HYPER / FOG / LOCK); when there are too many, they do not wrap and the overflow fades to the right.
- Status icons are hand-drawn line art from one set (`public/js/icons.js`), not text emoji. Hovering shows only the in-game tooltip (no native browser tooltip), throttled with `requestAnimationFrame` so it follows the mouse smoothly.
- Your target gate has a pulsing outer glow and three arrows pointing inward. The scoring edge is finished with a black-and-white checkered line in team colours. During Lockdown both gates are covered by a red X and show the countdown on the gate itself; the top notice strip is not used for this.
- Breaking a lucky block pops a card in the centre above the map with the icon, effect name, type / duration / target, so the player immediately knows whether it was a buff, debuff, or terrain change and who received it.
- Fogged areas are dark grey fog banks; the visible radius contracts and expands smoothly when the effect starts and ends.
- Top-right toasts are reserved for system messages (connection, room, illegal actions).

### Skills

| Key | Skill | Cost | Cooldown | Aiming | Effect |
| --- | --- | --- | --- | --- | --- |
| `Q` / `1` | Build | 35 energy | 10 s | Near the rival | Click or drag to place 1–3 barricades within 9 cells of the rival; can overwrite existing non-bedrock blocks |
| `E` / `2` | Blast | 50 energy | 25 s | Near yourself | Click a cell within 10 cells to blow up every non-bedrock block in the surrounding 3×3 area |
| `R` / `3` | Overdrive | 30 energy | 18 s | None | Mining speed ×1.8 and movement speed ×1.25 for 5 seconds |
| `F` / `4` | Cryo | 30 energy | 18 s | Near the rival | Plant a frost burst within 9 cells of the rival; 0.45 s later it freezes a radius of 2, and anyone hit mines at ×0.45 and moves at ×0.6 for 4 seconds |

- While holding **Apotheosis**, the next successful skill cast becomes its empowered form (MegaBuild 3×1 / HyperDrive speed ×5 / Frostbite 5×5 Hard Ice / GigaBlast 7×7 circle); the aiming preview shows the enlarged area.
- Pressing `Q`/`E`/`F` enters aiming mode with a range circle and preview. Left-click confirms; right-click or `Esc` cancels. Build can be dragged across multiple cells, up to three. Pressing the same skill key again also cancels. Movement and drilling continue while aiming.
- Every skill's target, range, energy cost, cooldown, and effect are revalidated on the server; illegal targets do not spend energy.
- Energy starts at 50, caps at 100, and regenerates at 2.5 per second. Breaking a block grants 2 energy, and each block destroyed by Blast grants 1 extra.

### Cheat mode (hidden)

- Press `C` three times during a match to enable it; press `C` once afterwards to disable it.
- While enabled, all three effects are active: **instant mining** (the faced block breaks every tick), **bedrock can be mined**, and the rival is **hard-frozen for 6 seconds** (cannot move or mine at all, unlike Cryo's slow).
- Disabling it immediately restores normal mining and bedrock rules; the freeze is a one-shot timer and does not stay active with cheat mode.
- Cheat state is maintained by the server and included in snapshots, so both players see the notice, freeze, and cheat aura.

### Developer menu (hidden)

- Press `]` three times during a match to open the sidebar on the right; press `]` three times again, click the close button, or press `Esc` to close it.
- The sidebar groups every applicable buff / debuff / tradeoff and lets you choose the target (Self / Rival) before clicking Trigger.
- It is intended for demos and testing; effects are still validated and applied by the server. It closes automatically when leaving the match.

## Controls

| Action | Input |
| --- | --- |
| Continuous movement / auto-drilling | `W` `A` `S` `D` or arrow keys |
| Build (mouse-placed area) | `Q` or `1` |
| Blast (mouse 3×3 target) | `E` or `2` |
| Overdrive (instant) | `R` or `3` |
| Cryo (mouse delayed frost burst) | `F` or `4` |
| Confirm aiming | Left mouse button |
| Cancel aiming | Right mouse button or `Esc` |
| Cheat mode (hidden) | Press `C` three times to enable, once to disable |
| Developer menu (hidden) | Press `]` three times to toggle the sidebar |
| Mute / unmute | Speaker button in the corner of the mine |

Releasing the direction keys does not interrupt the current block's mining. When the page loses focus, the client clears movement input so the miner does not keep walking.

## Rules and networking details

- Room codes are **five digits** (`00000`–`99999`; leading zeros are valid). Each room holds at most two players.
- When the rival disconnects, the client shows Rival offline and the match continues. A page refresh restores the seat using the token kept in `sessionStorage`.
- After a match, both players clicking Rematch starts a new match on a fresh map; if either player leaves, the room closes.
- The server does not trust the client: continuous movement, collision, dig targets, skill targets, energy, and win/loss are all computed server-side.
- The server simulates at a 33 ms tick (about 30 Hz). Snapshots are throttled to 20 Hz and carry only active state. The client asks for `transports: ['websocket', 'polling']`, so the first frame is already WebSocket instead of starting on polling and upgrading. Exam questions are sent only when the event fires. The client predicts its own miner locally and snaps back only when it drifts too far from the server, so movement stays smooth on slow links.
- Room data lives only in memory; restarting the server clears rooms (accounts, stats, and login sessions persist).

## Tech stack and structure

- Node.js + Express 5 + `express-session` (login sessions)
- Socket.IO 4: the client prefers a direct WebSocket and falls back to HTTP polling only if it cannot connect. The lobby and match HUD show the current transport and snapshot rate (`WebSocket · 20 Hz snapshots`), and the DevTools WS frames show every movement/skill message.
- Account passwords use **argon2** (the Lab 5 account system); accounts and stats persist in `data/users.json`.
- Native HTML / CSS / ES Modules + Canvas 2D.
- No build step and no game engine; block textures, characters, and short sound effects are generated with Canvas / Web Audio. The BGM and breach stinger are wav files generated by `tools/make-audio.mjs` (`public/audio/`).
- The full design document is in [GDD.md](./GDD.md).

```text
.
├── GDD.md            # Game Design Document
├── server/
│   ├── index.js      # Express + Socket.IO startup, session middleware, event wiring
│   ├── auth.js       # Register / sign-in / sign-out / validate, sessions, ranking API
│   ├── session-store.js # File-backed session store (login survives restarts)
│   ├── users.js      # Account storage, stats, ranking
│   ├── room.js       # Room lifecycle, numeric codes, start/rematch, reconnect, 20 Hz snapshots
│   ├── game.js       # Authoritative match: movement/collision, mining, skills, buffs/debuffs/tradeoffs, win/loss
│   └── map.js        # 180° symmetric map, bedrock clusters, lucky blocks, gate reachability and route checks
├── data/
│   ├── users.json    # Accounts and stats (created automatically; gitignored)
│   ├── sessions.json # Login sessions (gitignored)
│   └── session-secret.txt # Cookie signing secret (gitignored)
├── shared/
│   ├── auth-rules.js # Username / password / display-name rules shared by client and server
│   └── config.js     # Shared map, block, skill, status, movement, and timing parameters
├── public/
│   ├── index.html
│   ├── css/style.css
│   ├── audio/          # BGM / stinger wavs generated by make-audio.mjs
│   └── js/
│       ├── main.js     # Page state, Socket flow, aiming, HUD, exam, developer menu, results
│       ├── auth.js     # Home-screen account forms, account card, ranking rendering
│       ├── avatar.js   # Lab 5 emoji avatar list
│       ├── icons.js    # Unified 24×24 hand-drawn SVG status/skill icons
│       ├── renderer.js # Interpolated rendering + local prediction, gate lockdown, fog, floating text, aim preview, particles
│       └── audio.js    # Web Audio synthesized effects + two <audio> media tracks
├── tools/
│   └── make-audio.mjs  # Deterministically generates the two wavs in public/audio
├── test/
│   ├── map.test.js
│   ├── game.test.js
│   ├── room.test.js
│   └── auth.test.js
├── 4021_labs_reference/ # Reference copy of the COMP4021 Lab 5 game-room example
└── package.json
```

### Map generation

1. Generate base blocks, hard veins, and bedrock clusters in the left half only.
2. Mirror everything 180° into the right half (`cell[c][r] = cell[71-c][27-r]`), so both players start with exactly the same ground.
3. Carve the mirrored spawn areas and the two-column approaches to all four gates, and seal the non-goal middle of each baseline with bedrock.
4. Place the lucky-block clusters along the top and bottom, then apply the centre pattern (taiji / eight concentric rings / six cleared centre columns); the pattern overwrites every non-bedrock block it covers.
5. Validate with BFS/Dijkstra from both spawns: **both the top and bottom gates must be reachable**, the shortest route must take 140–210 seconds, and the route must require a detour relative to the Manhattan straight line. Otherwise regenerate (up to 200 attempts). In the extreme case, fall back to a guaranteed-connected cross-tunnel map.

### Tunable parameters

Balance values live in `shared/config.js`: map dimensions, goal rows, block mining times, movement speed / collision box, skill cost / cooldown / range, energy regeneration, match length, and so on. Restart the server after changing them; the client reads the same shared module.

## Tests

`npm test` uses Node's built-in test runner and currently runs **78** tests:

- **Map:** 180° symmetry, cleared spawn pockets and gate alcoves, sealed middle baseline, both gates reachable, detour metric, route-time range, same-seed reproduction, illegal block ids, lucky blocks only in the top/bottom bands and mirrored in pairs, multi-cell lucky clusters, and the centre pattern.
- **Gameplay:** countdown, continuous movement, lane assist, collision, auto-drilling, finishing a dig after release, turning to switch targets, no auto-step into a cleared cell, upper/lower gate wins, no win on the sealed middle, timeout progress, Build multi-cell placement and overwriting non-bedrock, Blast 3×3, Cryo delay/hit/miss, Overdrive movement + mining bonus, all four Apotheosis forms, resource/cooldown validation, snapshot deltas, reconnect, terrain lucky effects, debuff targeting, Luck/Misfortune, immunity, Drain, Lag, QTE thaw ring, Hijack, Balance, exam pass/fail/timeout, Lockdown, cheat-mode instant mining/bedrock/freeze and restoring normal rules.
- **Networking:** numeric room codes and leading zeros, create/join, mouse-targeted skill payloads, full-room rejection, disconnected-seat resume, rematch after timeout, leaving closes the room, cheat toggle, directed developer effects, QTE thaw sync, and exam questions delivered only with the event.
- **Accounts:** registration field validation, argon2 hashing, duplicate rejection, session register/validate/sign-out/sign-in including session rotation, login surviving a server restart, one account per room seat, ranking order, recovery from a genuinely corrupt `users.json` and `sessions.json`, the end-to-end flow where a signed-in player's seat and stats are recorded and a guest's are not, and explicit guest mode overriding a signed-in cookie.

The full flow has also been exercised in real browser sessions during development: creating and joining a numeric room, continuous movement sampling, turning and switching digs, releasing keys to finish a dig without auto-stepping, dragging multi-cell Build, Blast 3×3, Cryo telegraph and hit, Overdrive timing, reconnecting after refresh, results, and Rematch, with no console errors. A shortest-path bot can finish the test seeds in 147–198 seconds, matching the map estimate.

## Current limitations and possible extensions

- Rooms live in memory only; restarting the server loses in-progress matches (accounts, stats, and login sessions persist).
- There is no password recovery, email verification, or spectator mode; account data is a local JSON file rather than a database.
- The game is designed for keyboard and mouse; touch devices do not yet have virtual direction controls.
- Possible extensions: password recovery, friend/invite pairing, spectator seats, daily/seasonal leaderboards, and replacing the JSON store with SQLite.

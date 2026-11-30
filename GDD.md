# Dash2Frontier — Game Design Document

Last updated: 2026-11-30

## 1. Game overview

Dash2Frontier is a two-player, real-time mining race for the browser. Both players start at opposite ends of the same seam, move continuously, automatically drill the blocks they face, and aim skills with the mouse to disrupt the rival. The first player to enter the upper or lower **energy gate** on the rival's baseline wins.

- Platform: desktop browser (keyboard and mouse)
- Match length: four minutes maximum
- Players: two, in a room, with a server-authoritative simulation
- Accounts: register / sign in / guest, with persistent stats and a global leaderboard
- Technology: Node.js + Express + Socket.IO + Canvas 2D, with no build step

## 2. Core loop

1. Enter a room → both seats fill → three-second countdown.
2. Hold a direction to move continuously; the block you face and touch is drilled automatically.
3. Mining earns energy, which is spent on skills that disrupt the rival.
4. Breaking a lucky block rolls a buff, debuff, or tradeoff that changes the pace for both players.
5. The first player to enter any rival energy gate wins; if time expires, the player closer to the nearest enemy gate wins.

## 3. Map and goals

- The map is 72×28 and 180° rotationally symmetric, so both players start with exactly equal conditions.
- On each baseline, only the **top stretch (rows 0–6)** and the **bottom stretch (rows 21–27)** are energy gates; the middle 14 rows are sealed with bedrock.
- The spawn area is in the middle of the baseline (rows 12–15) and is not a goal.
- Map generation produces mineral veins, bedrock clusters, lucky blocks along the top and bottom, and a centre pattern.
  - 2026-11-24: removed the vertical bedrock faults and horizontal bedrock shelves so the map would not be split into narrow slivers that made lucky blocks unreachable.
  - 2026-11-24 (B): after increasing lucky-block density, raised the base bedrock probability from 7.5% to 9% to preserve obstacle pressure.
  - 2026-11-24 (C): generation must **confirm that both gates remain walkable**; if validation fails, try another random seed, up to 200 attempts. Only if all attempts fail does it use a guaranteed-connected cross-tunnel fallback map instead of returning an unverified "best effort".
- The centre pattern is applied as the final generation step and overwrites every **non-bedrock** block in the middle of the map. One of three patterns is chosen from the seed:

  | Pattern | Composition | Description |
  | --- | --- | --- |
  | Taiji | Soil + granite | 10×10; the two poles sit one above the other so both players have equal chances under 180° rotation |
  | Rings | Soil + obsidian | Eight concentric rings from the centre outward; even rings are soil, odd rings are obsidian |
  | Space | Air | Six centre columns are cleared entirely (bedrock is kept), forming a fast corridor straight through the middle |
- Every seed is validated with Dijkstra from both spawns:

  - Both the top and bottom gates are reachable.
  - The shortest mining route takes 140–210 seconds.
  - The route requires extra detouring relative to the Manhattan straight line.

## 4. Movement and mining

- Positions are floating-point cell coordinates with continuous movement, not cell-snapped jumps.
- Narrow tunnels get a small "lane assist".
- The block the player faces and touches is drilled automatically; releasing the direction keys still finishes the current block.
- After a block breaks, the player **does not automatically move into** the cleared cell; keep holding a direction to advance.
- Turning cancels the current dig target and resets progress to zero.
- Dark riveted blocks are bedrock: they cannot be mined and must be routed around.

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

## 5. Lucky blocks

### 5.1 Generation

- They spawn only in the top and bottom stretches (rows 1–6 and 21–26).
- They are placed as **clusters**: 55% one cell, 30% two cells, 15% three cells, laid out in a straight horizontal or vertical line. The whole cluster is mirrored to the other side, and every cell must land on mineable rock.
- Breaking the whole cluster clears it at once and rolls one effect per cell simultaneously (a three-cell cluster can trigger three effects at once). Mining time scales with the cluster size (0.3 s × cells), so larger clusters offer more reward and more risk.
- Placement only replaces mineable rock, never bedrock or empty cells, and avoids both baselines and the gate alcoves.
- Density parameter: `CONFIG.map.luckyCount` (clusters placed per side), currently **28** (raised from 20 on 2026-11-24).
- The visual is the classic lucky block: a gold block with a white question mark, drawn directly in the block layer with no extra rainbow effects.

### 5.2 Roll rules

1. If the digger holds **Luck**: the result is always a buff applied to the digger, consuming one Luck stack (up to two stacks; Luck itself cannot roll again, preventing an infinite loop).
2. Otherwise, if the digger is under **Misfortune**: the result is always a debuff applied to the digger.
3. Otherwise, roll from the weighted effect table:
   - Buff / tradeoff: applied to the digger.
   - Debuff: **80% chance to hit the rival, 20% chance to hit the digger** (occasionally it backfires).
   - Terrain effect: rewrites the terrain around the lucky block and ignores targeting.

### 5.3 Effect table

| Type | Effect | Target | Description |
| --- | --- | --- | --- |
| Buff | Echo | Self | For 8 seconds, each dig also breaks the block directly ahead |
| Buff | Reject | Self | Immune to all debuffs for 12 seconds |
| Buff | Luck | Self | The next two lucky blocks are guaranteed buffs (four-leaf-clover SVG icon) |
| Buff | Apotheosis | Self | The next skill cast is empowered (see 6.1); consumed after one successful cast |
| Debuff | Invert | Rival first | Movement and facing are reversed for 6 seconds |
| Debuff | Fog | Rival first | For 8 seconds the player sees only a limited radius; unseen areas are covered in dark grey fog, and the view contracts/expands at the start and end |
| Debuff | Drain | Rival first | Instantly empties all energy |
| Debuff | Lag | Rival first | Skill cooldowns ×1.8 for 10 seconds |
| Debuff | Freeze | Rival first | Frozen in place for up to 6 seconds; a thaw ring around the miner fills when direction keys are mashed but decays over time, so only fast mashing breaks out early |
| Debuff | Misfortune | Rival first | For 12 seconds, lucky blocks this player digs only apply debuffs to themselves |
| Tradeoff | Lockdown | Global | Both energy gates are sealed with a red X for 8 seconds: players inside are pushed out, entry is blocked, and no goal is scored; symmetric for both players |
| Tradeoff | Hijack | Self | Cannot turn for 10 seconds and keeps drilling in the current direction, but mining is ×3 |
| Tradeoff | Exam | Self | Three multiple-choice addition/subtraction questions (numbers up to 100) in 10 seconds; all correct gives mining ×2 for 20 seconds, otherwise ×0.5 |
| Tradeoff | Balance | Self | For 5 seconds: mining ×3 while behind on horizontal progress, ÷3 while ahead, random when level |
| Tradeoff | Mundane | Self | Immune to all buffs and debuffs for 15 seconds (tradeoffs are not immune) |
| Terrain | Soften | Terrain | Turns the 7×7 mineable rock around the lucky block into soil |
| Terrain | Wall | Terrain | Turns the player's entire column (except their own cell) into obsidian |
| Terrain | Harden | Terrain | Turns the 3×3 rock around the lucky block into obsidian |

### 5.4 Safety constraints

- Terrain effects never rewrite the two baselines and never cover a cell occupied by either player, so they cannot seal a gate or bury a player in a block.
- A lucky block destroyed by Blast does not trigger its effect; only a real dig rolls the reward.
- All rolls, targeting, immunity checks, and numeric effects are performed on the server.

## 6. Skills

| Key | Skill | Cost | Cooldown | Aiming | Effect |
| --- | --- | --- | --- | --- | --- |
| Q / 1 | Build | 35 | 10 s | Near the rival | Place 1–3 barricades within 9 cells of the rival; can overwrite existing non-bedrock blocks |
| E / 2 | Blast | 50 | 25 s | Near yourself | 3×3 blast within 10 cells (bedrock is spared) |
| R / 3 | Overdrive | 30 | 18 s | Instant | Mining ×1.8 and movement ×1.25 for 5 seconds |
| F / 4 | Cryo | 30 | 18 s | Near the rival | Frost burst after 0.45 s; anyone hit mines ×0.45 and moves ×0.6 for 4 seconds |

- Q/E/F enter mouse-aiming mode: left-click confirms, right-click or Esc cancels.
- The server revalidates target, range, energy, and cooldown.
- Build can now **replace** any non-bedrock block at the target cell (including veins and the rival's barricades); only bedrock is rejected.

### 6.1 Apotheosis enhancements

While holding Apotheosis, the **next successful skill cast** becomes its empowered form and is consumed immediately after release:

| Base skill | Empowered form | Effect |
| --- | --- | --- |
| Build | MegaBuild | Each anchor expands horizontally into a 3×1 area, sealing a whole corridor at once |
| Overdrive | HyperDrive | Movement speed ×5 (replaces the normal ×1.25) |
| Cryo | Frostbite | The 5×5 area inside the burst becomes Hard Ice with obsidian hardness; it does not crush players or change baselines |
| Blast | GigaBlast | The explosion expands to a 7×7 circle with the corners kept |

- The aiming preview shows the enlarged area (three-cell Build, 7×7 circular Blast).
- Apotheosis is independent of energy and cooldown checks: a failed cast (illegal target or insufficient energy) does not consume it.

## 7. Status system

Every status is maintained by the server and included in snapshots; the client only displays it.

### 7.1 Categories

- **Buff:** positive status, normally applied to the digger.
- **Debuff:** negative status, normally aimed at the rival (from lucky blocks).
- **Tradeoff:** benefit and cost together, normally applied to the digger.

### 7.2 Immunity priority

1. `Mundane`: immune to all buffs and debuffs; tradeoffs are not blocked.
2. `Reject`: immune to all debuffs.
3. Immune effects still broadcast a "resisted" cue but produce no numeric change.

### 7.3 Stacking rules

- Reapplying the same status refreshes its duration (to the maximum) instead of stacking multipliers.
- Different statuses multiply: mining multiplier = Overdrive × Cryo × Hijack × Balance × ExamPass × ExamFail.
- Movement multipliers use the **highest priority**, not multiplication: HyperDrive (×5) > Overdrive (×1.25) > Cryo (×0.6), avoiding absurd stacked speed.
- Instant statuses (Drain) resolve immediately and do not occupy the status bar; Apotheosis is a charge-type buff shown as READY and clears after one successful skill.
- The Freeze QTE progress (`thaw.progress`) is maintained by the server and included in snapshots; the client only draws the ring.

## 8. Cheat mode and developer menu

### 8.1 Cheat mode (hidden)

- Press `C` three times during a match to enable it; press `C` once afterwards to disable it.
- While enabled, all three effects are active: instant mining, mineable bedrock, and a hard six-second freeze on the rival (not Cryo's slow).
- Disabling it immediately restores normal mining and bedrock rules.

### 8.2 Developer menu (hidden)

- Press `]` three times during a match to open the sidebar on the right; press `]` three times again or click the close button to close it.
- The sidebar lists every buff / debuff / tradeoff and lets you choose the target (self / rival) before firing it immediately.
- It is intended for testing and demos; every effect is still applied by the server.

## 9. Feedback and information hierarchy

- 2026-11-24: event feedback is no longer piled into the top-right corner.
- 2026-11-24 (B): all status icons became a unified 24×24 hand-drawn SVG set (strokes, rounded caps, `currentColor`), and the status bar was enlarged to show icon + name + remaining time.
- 2026-11-24 (C): the HUD was reduced to three layers: timer + energy + statuses, with statuses arranged icon-first and compactly.

- **Character events:** things that happen to a player appear as floating text above that character (for example FROZEN, DRAINED, LUCK). Multiple events stack upward without overlapping. The font is about 1.7× the old size and has an outlined backing plate so it stays readable over the mine.
- **Global events:** map-level notices appear in the blank space above the map (for example GATES SEALED, CHEAT MODE, MATCH OPEN).
- **Player cards:** per-player progress bars are gone because the top timer already shows both players' progress. Energy is a wide bar across the card, with `Energy` at one end and the live number centred inside.
- **Status bar:** icon-first with a short label underneath (BOOST / ECHO / APO / HYPER / FOG / LOCK…), so statuses no longer consume horizontal text width. When there are too many, they **do not wrap**; icons past the card width fade to the right.
- **Hover tooltips:** only the in-game custom tooltip remains (no native browser `title`), and it follows the mouse with `requestAnimationFrame` + `translate3d` so moving the mouse does not drop frames.
- **Gates and Lockdown:** the target gate has a pulsing outer glow and three inward-pointing arrows; the scoring edge has a team-coloured black-and-white checkered finish line. During Lockdown, both gates are covered with red X stripes and the countdown is drawn on the gates themselves (no longer in the top notice strip); entering during Lockdown is rejected and players already inside are pushed out.
- **Lucky-block resolution:** breaking a lucky block pops a centre-top card with icon + effect name + type/duration/target, making the result explicit. The older floating text above the miner is still kept.
- **Fog:** Fogged areas use dark grey fog (several slowly drifting banks) and play a view-contraction/expansion animation when the effect starts and ends.
- **System messages:** connection, room, and illegal-action notices still use top-right toasts.

## 9.5 Accounts, stats, and leaderboard

- **Home screen:** the account panel sits on the right of the home page (full instructions on the left), with links between sign-in, registration, and **Continue as guest**. A valid session skips the instructions and resumes into the room menu.
- **Registration:** `POST /register` with username, avatar, display name, and password. The account system follows the COMP4021 Lab 5 game-room flow: username rules are Lab 5's word-character check plus this project's 3–16 length rule; the display name is at most 16 characters; the password must be 6–64 characters. The server rejects empty fields, invalid usernames, over-long names, short/long passwords, and duplicate usernames, returning a displayable `{ error }`. Passwords are hashed with **argon2** (Lab 5). Registration signs the player in immediately; the response is `{ success: true }` and the client then calls `/validate`.
- **Sign-in:** `POST /signin` with username and password. An unknown username and a wrong password return the same `Incorrect username/password.` message so the API does not reveal which accounts exist. On success the server regenerates the session id (`session.regenerate()`) to prevent session fixation and returns `{ user }` with the public account (including stats).
- **Session:** `express-session` with an HTTP-only cookie (`sameSite=lax`, seven days, rolling). Session data is persisted by `server/session-store.js` with an atomic write to `data/sessions.json`, so a refresh, browser restart, or server restart keeps the player signed in. Socket.IO shares the same session through `io.engine.use(session)`, so a seat is bound to the account without a separate token. The session itself stores only `{ username, avatar, name }`.
- **Guest:** choose **Continue as guest** on the home screen; no username is required, the player is shown as **Guest**, and their seat records `account = null`, so the result is never written to any account. Guest play is otherwise identical. An explicit guest room payload also overrides a signed-in cookie, so the same browser can take the other seat without producing ranked stats. The same account cannot occupy both seats.
- **Avatar:** the avatar dropdown is populated from the Lab 5 emoji list (`public/js/avatar.js`). The emoji appears on the account card and in the leaderboard; the display name is used in the mine.
- **Password storage:** `argon2` hashing (Lab 5), no plaintext, and the hash is never sent to the browser.
- **Stats:** when a match ends, the server's `#recordResult` writes the result for each signed-in seat: matches, wins/losses/draws, fastest breach in milliseconds, cumulative blocks/skills/cells, best progress, and last-played time. The client cannot forge any of it.
- **Ranking:** sort keys are wins → win rate → fastest breach → blocks mined → username. The room menu and results overlay each show a Top 10; the signed-in player is highlighted. `GET /api/ranking?limit=n` is read-only.
- **Persistence:** `data/users.json` uses the Lab 5 shape keyed by username (`avatar`, `name`, `password` hash) plus this project's `createdAt` and `stats`. Writes use a temp file + atomic rename. If parsing fails, the file is backed up as `users.json.corrupt-<timestamp>` and the server starts with an empty account table so it always boots. Sessions and the cookie signing secret are stored alongside it; runtime files under `data/` are gitignored.

## 10. Networking and authority

- Room codes are five digits and a room holds at most two players.
- The server simulates at a 33 ms tick (about 30 Hz), but **snapshots are throttled to `CONFIG.snapshotHz` (currently 20 Hz)**, so a slow network is not flooded with 30 full-state messages per second.
- The client handshake requests `['websocket', 'polling']`, so a normal connection uses WebSocket from the start and falls back to HTTP polling only when the server or network does not allow it. The lobby and match HUD display the actual transport and snapshot rate for demos and marking.
- Snapshots carry only active state (`buffs` keeps only entries with remaining time > 0) and no longer repeat 15 zeroed timers, stats, or exam questions every frame.
- Exam questions are sent once at start through a `game:fx` `examStart` event (with a `game:exam` resend for mid-match joiners); snapshots keep only the exam id and countdown.
- The client **predicts its own miner locally**: while holding a direction it advances the view using the shared movement/collision constants, and only snaps back when the position differs from the server by about 1.4 cells; smaller differences are corrected slowly. The rival is still interpolated.
- Map changes are synchronised as snapshot deltas, and the client redraws only changed cells (no full-map rebuild every frame). Statuses, energy, cooldowns, and win/loss are all server-computed.
- After a disconnect, the seat can be resumed with the token kept in `sessionStorage`.

## 11. Balance parameters

Everything lives in `shared/config.js`:

- Map dimensions, gate rows, spawn area, block times
- Lucky-block count and top/bottom distribution
- Duration, multipliers, and immunity rules for every status
- Skill costs/cooldowns/ranges, energy regeneration, match length
- Cheat freeze duration and developer-menu availability

## 12. Tests

`npm test` uses Node's built-in test runner and currently runs **78 tests**, covering:

- Map symmetry, gate alcoves/spawn pockets, reachability, lucky-block cluster distribution, and the centre pattern
- Continuous movement, collision, auto-drilling, win/loss, and timeout
- All four skills and resource validation, Build overwriting non-bedrock blocks, and all four Apotheosis forms
- Lucky-block rolls, multi-cell simultaneous triggers, targeting rules, immunity, and every status multiplier
- Cheat mode, developer menu, exam adjudication, and the QTE decay ring
- Room create/join/reconnect/rematch/cheat events, and exam questions delivered only with the event
- Accounts: argon2 hashing, registration validation and duplicate rejection, the full register/validate/sign-out/sign-in HTTP flow including session rotation, login surviving a server restart, one account per room seat, ranking order, recovery from genuinely corrupt account and session files, stats recorded for a signed-in player after a match, and guest seats excluded from the ranking

## 13. Future extensions

- Spectator mode, password recovery, and seasonal leaderboards
- On-screen virtual direction controls for touch devices
- More lucky-block effects and combinations

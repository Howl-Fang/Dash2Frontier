## 1. Title

**Dash2Frontier**

## 2. Game home page

The first screen is the home page: the full description and instructions are on the left, and the **Mine access** panel on the right offers sign-in, registration, and a **Continue as guest** link. Registration asks for a username (3–16 letters/numbers/underscore), an emoji avatar, a display name of up to 16 characters, and a password of at least 6 characters confirmed once; the server validates empty fields, bad usernames, over-long names, short/long passwords, and duplicate usernames, and the browser also checks that the two passwords match. The display name appears in the mine, and the avatar appears on the account card and leaderboard. Passwords are hashed with argon2 in the Lab 5 account style. The login session is kept in an HTTP-only cookie backed by `data/sessions.json`, so a refresh, a browser restart, or even a server restart does not sign the player out. Choosing **Continue as guest** needs no username: the player is shown as **Guest**, plays the identical game, and is never written to the ranking; a **Sign in** button in the menu account card returns to the account panel. The same account cannot occupy both seats of one room. After signing in or choosing guest, the menu shows the account card, **Create Room**, the five-digit numeric room-code join field, and a **Frontier ranking** table (top 10 by wins).

## 3. Game play page

The play page shows both miners' energy, nearest-gate progress, buffs, the timer, and a shared 72×28 mine. Players move and auto-drill the block they face; while turning switches the target. Different blocks take different times, and bedrock forces detours. Q/E/F are mouse-aimed; R is instant. The first player to enter the rival's upper or lower gate wins. If time expires, the miner closest to a gate wins; an exact tie is a draw.

## 4. Game over page

The game-over overlay shows Victory, Defeat, or Draw, the reason, the gate used, match duration, and both players' stats (nearest gate, blocks broken, skills used, cells advanced). The **Frontier ranking** is repeated here with the signed-in player highlighted, and it updates with the match just played. Players can Rematch or Leave Room; readiness and offline status are shown.

## 5. Cheating

Triple-press **C** to enable. When enabled, instant mining, bedrock-breaking, and a timed rival freeze all activate together. Click **C** can disable it at any time.

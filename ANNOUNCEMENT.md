## 1. Title

**Dash2Frontier**

## 2. Game home page

The first screen is a sign-in gate with hyperlinks for **Create an account** and **Continue as guest**. Registration asks only for a username (3–16 letters/numbers/underscore) and a password of at least 6 characters, validated on both the browser and the server (empty fields, bad username, short password, mismatched confirmation, duplicate username); the username is also the call sign shown in the mine. The login session is kept in an HTTP-only cookie backed by `data/sessions.json`, so a refresh, a browser restart, or even a server restart does not sign the player out. Choosing **Continue as guest** needs no username: the player is shown as **Guest**, plays the identical game, and is never written to the ranking; a **Sign in** button in the menu account card returns to the gate. The same account cannot occupy both seats of one room. After the gate, the menu shows the account card, **Create Room**, the five-digit numeric room-code join field, and a **Frontier ranking** table (top 10 by wins).

## 3. Game play page

The play page shows both miners' energy, nearest-gate progress, buffs, the timer, and a shared 72×28 mine. Players move and auto-drill the block they face; while turning switches the target. Different blocks take different times, and bedrock forces detours. Q/E/F are mouse-aimed; R is instant. The first player to enter the rival's upper or lower gate wins. If time expires, the miner closest to a gate wins; an exact tie is a draw.

## 4. Game over page

The game-over overlay shows Victory, Defeat, or Draw, the reason, the gate used, match duration, and both players' stats (nearest gate, blocks broken, skills used, cells advanced). The **Frontier ranking** is repeated here with the signed-in player highlighted, and it updates with the match just played. Players can Rematch or Leave Room; readiness and offline status are shown.

## 5. Cheating

Triple-press **C** to enable. When enabled, instant mining, bedrock-breaking, and a timed rival freeze all activate together. Click **C** can disable it at any time.

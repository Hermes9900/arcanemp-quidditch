# Quidditch for Arcane MP

Team Quidditch on brooms for Arcane MP (Hogwarts Legacy multiplayer) servers: Chasers, Keepers, Beaters and Seekers, with a Quaffle, two Bludgers and the Golden Snitch.

Players install nothing. The server sends the controls and HUD to everyone who joins.

Built for Arcane MP **1.16.3**.

## Install (server owners)

1. Copy this `quidditch` folder into your server's `resources/` folder, so you have `server/resources/quidditch/package.json`.
2. Start the server. The log should say `[Quidditch] loaded.`
3. Make yourself an admin: join the server, type `/quidditch whoami`, and add one of the ids it shows (for example `steam:7656…`) to `admins` in `config.js`. Restart the server.
4. Fly to where you want the pitch, face down the length of the pitch, and type `/quidditch setup`.
5. The server prints a `pitchPlacement: ...` line. Paste it into `config.js` over `pitchPlacement: null,` so the pitch survives restarts. (Server scripts can't write files, so this step is manual.)

The real Hogwarts Quidditch pitch works well. Stand at the centre spot facing one set of goal posts.

## Commands

| Command | Who | What |
|---|---|---|
| `/quidditch join <red\|blue> <chaser\|keeper\|beater\|seeker>` | anyone | join a team and position |
| `/quidditch leave` | anyone | leave the match |
| `/quidditch teams` | anyone | list who's playing |
| `/quidditch score` | anyone | show the score |
| `/quidditch whoami` | anyone | show your verified ids and whether you are an admin |
| `/quidditch setup` | admin | build the pitch where you stand, facing where you look |
| `/quidditch start` | admin | 5 s countdown, teleports teams to their halves, starts play |
| `/quidditch stop` | admin | abort the match |

`/qd` works as a short form. Admins are listed by verified id (`steam:`, `epic:`, `discord:` or `account:`) in `config.js` → `admins`, never by nickname, because players choose their own nicknames. With an empty list nobody is an admin. On a private server with friends you can set `allowEveryoneAdmin: true` to let everyone run setup, start and stop.

Each team can have up to 3 Chasers, 1 Keeper, 2 Beaters and 1 Seeker. Short teams are fine; each side just needs at least one player.

## How to play

Summon your broom when the countdown ends.

| Key | Action |
|---|---|
| **G** (hold) | grab the Quaffle when near it (Chasers and Keeper) |
| **Q** | pass: bends toward the teammate nearest your crosshair |
| **R** | shoot where you're looking |
| **X** | hit a nearby Bludger where you're looking (Beaters) |
| **T** | tackle the nearest opponent in front of you (4 s cooldown) |

- **Goal (10):** throw the Quaffle through any of the other team's three hoops. Afterwards the Quaffle goes to the conceding Keeper.
- **Keeper:** can't be tackled inside their own scoring area.
- **Snitch (150):** released 10 s into the match. It darts away when a Seeker gets within 12 m, then tires for 3 s. Stay within 4.5 m of it for 1.5 s to catch it; the on-screen bar fills as you do. A catch ends the match.
- **Bludgers** chase random players, Beaters less often. A hit, like a tackle, makes you drop the Quaffle and lose control for about a second. Boost to outfly them.
- **Loose Quaffle:** returns to the centre if it leaves the pitch or nobody touches it for 25 s.

While you're in a match, G/Q/R/X/T are taken from the game, and the T spell-set screen is disabled. They come back when the match ends.

## Tuning

Every distance, speed and timer is in `config.js`, with units noted in the file. Restart the server (or the resource) after editing. Useful ones:

- `pitch`: size, hoop positions and heights, Keeper area radius
- `quaffle.shootSpeed`, `passSpeed`, `grabRange`
- `bludger.maxSpeed`: keep it under broom boost speed so Bludgers can be outflown
- `snitch.*`: dart speed, tired window, catch range and time
- `meshes` / `scales`: the 3D models used. Press **F6** in-game to browse other meshes. Bludgers reuse the Quaffle model by default.
- `hoopYawOffset`: turns the hoop rings if they face sideways

## In-game test checklist

This was tested by unit tests and by running a full match through the real `ArcaneMPServer.exe` with simulated players. These parts can only be checked with real players in the game:

- [ ] Hoops appear and face along the pitch (otherwise set `hoopYawOffset: 90`)
- [ ] The Quaffle, Bludgers and Snitch are visible and big enough (otherwise adjust `scales`)
- [ ] G/Q/R/X/T work on a broom, and the crosshair shows in flight
- [ ] A tackle or Bludger hit shoves you sideways on a broom. If only the control loss and screen flash happen, the game is ignoring the shove while mounted (see below)
- [ ] The HUD shows the score, your position, the tackle cooldown, the Snitch bar and the Quaffle marker
- [ ] Bludgers can be outflown with boost

## Known limits

- **Shoves on brooms:** Arcane MP's `player.launch` is documented to do nothing while a mount holds movement, and a broom counts as a mount. Tackles and Bludger hits always make you drop the Quaffle, lock your controls for about 1 s and flash the screen. The sideways push may not happen in flight.
- **Control lock shows the cursor:** Arcane MP's only control lock also shows the mouse cursor for that second.
- One match at a time per server.

## Files

```
package.json       resource manifest (scripts are listed under "mafiahub")
config.js          settings and the saved pitch
shared/pitch.js    pitch geometry
shared/sim.js      the game simulation (balls, rules, scoring)
server/main.js     commands, match flow, Arcane MP wiring
client/main.js     keys, aim, stuns, HUD bridge (sent to players automatically)
ui/hud.html        on-screen HUD
test/              unit tests: node --test test/*.test.js
```

## License and credit

Created by **[Hermes9900](https://github.com/Hermes9900)**. Released under the [MIT License](LICENSE).

You're free to:

- **Use it** on any server, public or private.
- **Change it** however you like: new rules, positions, balls, controls, HUD, balance tweaks, or a completely different mode built from it. You don't need to ask first.
- **Share it**, including your changed versions.

The only requirement is credit: keep the `LICENSE` file (with the copyright line) in any copy or changed version you share. If you run it on a public server or post a changed version, a mention such as "Quidditch mod by Hermes9900" (or "based on the Quidditch mod by Hermes9900") is appreciated.

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

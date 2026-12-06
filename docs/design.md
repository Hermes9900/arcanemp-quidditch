# Quidditch for Arcane MP: Design

Date: 2026-12-06 · Target: Arcane MP 1.16.3 (Hogwarts Legacy multiplayer)

## Intent

A Quidditch game mode that any Arcane MP server owner can drop into their server, so players on that server can play full team Quidditch on brooms. The rules and controls are the user's own spec (below). Players install nothing: Arcane MP ships the mod's client scripts and UI to everyone who joins.

## Goals

- All four positions playable, exactly as specified: Chasers, Keeper, Beaters, Seeker.
- Quaffle, two Bludgers and the Golden Snitch, all visible to everyone and consistent between players.
- Goals through three hoops per side (10 pts); Snitch catch (150 pts) ends the match.
- Tackles, Bludger hits and the loose-Quaffle reset rules.
- On-screen HUD: score, your team and position, key hints, the Snitch catch bar.
- Works on any server and at any location: an admin builds the pitch where they stand.
- One folder to install: `server/resources/quidditch/`.

## Non-goals

- New 3D assets or `.pak` files. Only meshes already in the game are used.
- Persistent stats, leaderboards, ranked play, multiple simultaneous matches.
- Fouls beyond what the spec lists (no blagging, cobbing, etc.).
- Gamepad bindings (keyboard keys only, as specified).

## Anti-goals (a failure even if it "works")

- Players seeing the ball in different places, or goals and catches being disputed.
- Requiring players to install anything, or breaking normal play on the server when no match is running.
- Hardcoding one server's coordinates so it only works for one owner.

## Constraints (from the Arcane MP 1.16.3 API, read from the server and client binaries)

- A mod is a "resource": `resources/<name>/package.json` with `serverScripts`, `clientScripts`, `files`/`clientFiles`. Scripts run in Node.js with globals (`Events`, `Chat`, `PlayerManager`, `WorldObject`, `Zone`, `Key`, `Camera`, `Web`, ...).
- Server → world objects: `WorldObject.create(key, meshPath, {x,y,z,...})`; assigning `position` moves the object on every client, **interpolated**.
- Zones: `Zone.create` with sphere, box or cylinder, tracking players or world objects; events `zoneEntered` / `zoneExited`, checked 10×/s.
- Player: `position`, `nickname`, `launch(velocity)` (docs say it has **no effect while a mount holds movement**, and a broom is a mount), `setBroomSpeedMultiplier`, `teleport`, `sendChat`.
- Client: `Key.bind(key, state, fn)`, `Key.isDown`, a key-swallow call so the game ignores bound keys, `Camera.screenToRay(0.5, 0.5)` for the aim direction, `Camera.setBroomCrosshair`, `Camera.setBroomFreeLook`, `Camera.playShake`, a `lockControls(bool)` control lock, `Web.createView` for HTML overlays, `Camera.worldToScreen`, `Events.emitServer`.
- Server ↔ client: `Events.emitServer` (client → server) and `Events.emitTo` / `Events.emit` (server → clients).
- Unknown until tested in-game: exact signatures of a few calls (they are documented as strings, not typings), and whether tackles can physically shove a mounted player.

## Approaches considered

1. **Server-authoritative balls (chosen).** The server runs the simulation at 20 Hz and assigns world-object positions, which clients interpolate. One source of truth: no disputes, cheat-resistant, goals and catches decided in one place. Throws follow server-computed arcs.
2. **Engine physics objects.** One client simulates each ball (`physics: true`, `setVelocity`, `attachTo`). Bounces feel natural, but ownership hands off between clients on every catch and throw, which glitches under lag and makes goal detection unreliable.
3. **Hybrid (chosen as a refinement of 1).** The user asked whether both could be combined. Mixing the two authorities per ball keeps option 2's hand-off problem, so instead the server runs its own lightweight physics (gravity on a loose Quaffle, ground bounce, drag, Bludger momentum). That gives option 2's natural feel inside option 1's single authority.

## Gameplay rules (user's spec, verbatim in effect)

**Chasers.** Hold **G** near the Quaffle to grab it. **Q** passes, **R** shoots where you're looking. A throw through any of the opponent's three hoops scores 10.

**Keeper.** Guards their hoops and can also grab and throw the Quaffle. Inside their own scoring area they cannot be tackled. After the other team scores, the Quaffle goes to their Keeper to restart play.

**Beaters.** **X** near a Bludger sends it flying where they're looking, to protect teammates or hit opponents.

**Seeker.** Chases the Golden Snitch, which darts away when you get close. To catch it, stay within about 4.5 m for 1.5 s; a bar on screen fills as you do. A catch is worth 150 and ends the match.

**Everyone.**
- **Tackle (T):** tackles the nearest opponent in front of you. It shoves them sideways, they lose control for about 1 s, and they drop the Quaffle if they had it. 4 s cooldown.
- **Bludgers** chase random players, targeting Beaters less often. A hit knocks you off balance and makes you drop the Quaffle. Broom boost can outfly them.
- **Loose Quaffle:** if it leaves the pitch, or nobody touches it for 25 s, it returns to the centre.

## Design

### Package layout

```
server/resources/quidditch/
  package.json          name, version, serverScripts, clientScripts, files
  config.json           tunables (all numbers below) and admin list
  data/pitch.json       saved pitch, written by /quidditch setup
  server/main.js        commands, match state machine, event wiring
  server/sim.js         pure ball/game simulation (no Arcane MP globals; unit-tested in Node)
  server/pitch.js       pitch geometry: local <-> world transform, hoops, bounds
  client/main.js        key binds, aim, control lock, HUD bridge
  ui/hud.html           scoreboard, role and keys, catch bar, messages
  test/*.test.js        node:test unit tests for sim.js and pitch.js
  README.md             install and how to play
```

### Pitch

- `/quidditch setup` (admin) records the admin's position and heading as the pitch centre and long axis, then saves it to `data/pitch.json`. It works at the real Hogwarts pitch or anywhere else.
- Pitch geometry lives in a local frame (x along length, y across, z up), with defaults in `config.json`: 150 m × 55 m, ceiling 60 m above centre.
- Three hoops at each end, x = ±70 m, at y = −6 / 0 / +6 m and heights of 15 / 18 / 15 m above the centre. Each is drawn with the game's `SM_BRR_RaceRing_01` ring mesh (the pitch hoop-basket mesh is a fallback, if it reads better). Goal detection is server-side (below), not a Zone.
- Keeper scoring area: a cylinder of radius 17 m around each team's hoop cluster.
- Bounds: the box above plus a 10 m margin; leaving it resets the Quaffle.

### Match flow (state machine)

`idle → lobby → countdown → playing → ended → idle`

- `/quidditch join <red|blue> <chaser|keeper|beater|seeker>` puts you in the lobby. Caps per team: 3 Chasers, 1 Keeper, 2 Beaters, 1 Seeker. Short-handed teams are allowed; the match needs at least 1 player per team.
- `/quidditch start` (admin): a 5 s countdown, everyone teleported to their team's side, balls spawned. The Quaffle starts at centre, Bludgers and Snitch are released, and the Snitch spawns hidden for the first 10 s.
- `playing`: the 20 Hz tick runs the simulation.
- Snitch caught: +150 to the catcher's team, then `ended`. The higher score wins (a draw is possible). Results go to chat and the HUD, and balls despawn after 10 s.
- `/quidditch stop` (admin) aborts. `/quidditch leave` and disconnects remove the player and drop any Quaffle they hold.
- With no match running, the mod does nothing: no objects, no binds acting, no chat interception.

### Simulation (server, 20 Hz, all in `sim.js`)

**Quaffle states:** `held(playerId)` | `flying(vel, lastThrower)` | `loose(vel)` | `restart(keeperId)`.
- Held: placed 1.2 m in front of the holder, 0.3 m down, each tick.
- Grab: the G key is held, distance ≤ 3 m, the role is Chaser or Keeper, and the Quaffle isn't held by a teammate. If it's held by an opponent, grabbing is not allowed (that's what tackles are for).
- Shoot (R): velocity = aim direction × 38 m/s from the hand.
- Pass (Q): aim direction × 26 m/s, with aim assist that bends the throw toward the teammate closest to the crosshair within a 25° cone, if there is one. *(Builder's call: the spec only says "pass".)*
- Flight: gravity at 0.35 g (Quaffles carry well), drag 0.4 /s; below the pitch floor (centre z − 1 m) it bounces with 0.4 restitution and becomes `loose`.
- Goal: the segment from the previous position to this one crosses an opponent hoop's plane within 2.4 m of its centre → +10 to the thrower's team, then `restart(conceding keeper)`. If the keeper is absent, the Quaffle goes to the centre.
- Reset: out of bounds, or untouched for 25 s, puts it back at centre, stationary at 15 m.

**Bludgers (2):**
- Each picks a target every 6 s, or after a hit: a random active player, weighted 1.0, or 0.3 for Beaters.
- Steering: accelerate toward the target at 22 m/s², capped at 24 m/s. That is faster than broom cruise, slower than full boost. *(Tunable; confirm in play.)*
- Hit: within 1.8 m of any player → effect "hit" on them, then the Bludger bounces away at 15 m/s and goes on a 2 s cooldown.
- Beater X: within 4 m → velocity = aim × 35 m/s, the Bludger is "beaten" for 1.5 s (it hits whoever it reaches, not its chosen target, and ignores the Beater who hit it), then resumes chasing.
- Kept inside the bounds by reflecting velocity at the walls.

**Snitch:**
- Wanders on a smooth random path inside the bounds at 9 m/s.
- When any Seeker is within 12 m, it darts: a 1 s burst at 30 m/s away from them plus a random sideways component.
- Catch: a Seeker stays within 4.5 m for 1.5 s continuously. Progress decays at 2× speed when out of range rather than snapping to zero. *(Builder's call; makes the bar readable.)* Progress is sent to that Seeker's HUD at 10 Hz.

**Tackle (T):**
- Target: the nearest opponent within 6 m and within a 60° cone in front of the tackler (along their aim). 4 s cooldown per player.
- Blocked if the target is their team's Keeper inside their own scoring area.
- Effect "tackled": the target drops the Quaffle (it becomes `loose` with the target's velocity), gets a sideways shove, and loses control for 1 s.

**Effects "hit" / "tackled" on a player:**
- Server: `player.launch({sideways 900 cm/s, up 200})`, in case it works mounted. Then the player is sent `quidditch:stun {ms: 1000}`.
- Client: `lockControls(true)` for the duration, plus `Camera.playShake`.
- If launch does nothing on brooms, the effect is still a control loss plus a shake. That is the documented fallback; in-game testing decides it.

### Client (`client/main.js`)

- Active only while you're in a match. Binds G (down/up), Q, R, X, T; swallows them from the game while in a match and releases them after.
- Every key event is sent as `Events.emitServer('quidditch:input', {action, aim:{origin, dir}})`. The aim comes from `Camera.screenToRay(0.5, 0.5)`.
- G-held state is sent on down/up; the server treats "held" as a continuous intent.
- Turns on `setBroomCrosshair(true)` and `setBroomFreeLook(true)` during a match, and restores them after.
- The server validates everything (role, distance, cooldowns); the client only reports intent.

### HUD (`ui/hud.html`, via `Web.createView`, non-focused overlay)

```
 RED 40  ·  BLUE 30                       [top centre]
 You: BLUE · Seeker      T tackle (ready)  [top left]
          ▓▓▓▓▓▓░░░░  catching Snitch…    [centre, Seekers only]
 GOAL! Red · Alex                         [toast]
```
- A small marker over the Quaffle, placed with `worldToScreen`. *(Builder's call; helps find it in the air.)*

### Admin and permissions

- `config.json` → `admins: [nicknames]`. If it's empty, anyone may run setup, start and stop. *(Builder's call; there's no built-in permission system.)*

### Commands

`/quidditch setup | join <team> <role> | leave | start | stop | score | help`

## Testing

- Unit tests (`node --test`) for `sim.js` and `pitch.js`: goal-plane crossing, the reset rules, catch timing and decay, tackle targeting and Keeper immunity, Bludger weighting, local ↔ world transform.
- Start the real `ArcaneMPServer.exe` and confirm the resource loads without errors.
- In-game play-testing by the user is required for feel (speeds, launch-while-mounted, HUD layout). A checklist for it goes in the README.

## Left to the builder

All numeric tunables (in `config.json`), the exact HUD styling, and confirming API call signatures against the server's runtime errors when it loads.

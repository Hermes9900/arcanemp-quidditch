# Quidditch Resource Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A drop-in Arcane MP server resource (`server/resources/quidditch/`) implementing the user's Quidditch rules.

**Architecture:** Pure, Node-testable simulation (`sim.js`, `pitch.js`) driven at 20 Hz by a thin server adapter (`main.js`) that maps Arcane MP globals onto it. A thin client script reports key intents plus the camera aim, applies stun effects and feeds an HTML HUD.

**Tech Stack:** Arcane MP 1.16.3 JS resources (Node 24 sandbox, no `fs`), `node:test` for the unit tests, plain HTML/CSS/JS for the HUD.

**Spec:** `docs/superpowers/specs/2026-12-06-quidditch-design.md`

## Global Constraints

- Arcane MP APIs (read from the binaries): server `Events.on('chatCommand', (player, message, command, args))`, `Events.on('playerDisconnected', player)`, `Events.onClient(name, (player, payload))`, `player.emit(name, payload)`, `Events.emitAllClients(name, payload)`, `WorldObject.create(key, meshPath, {x,y,z,...})`, `WorldObject.destroy(key)`, `obj.position = {x,y,z}` (interpolated), `player.position`, `player.nickname`, `player.launch(vel, opts)`, `player.teleport(x,y,z,opts)`, `player.sendChat(text)`, `PlayerManager.getAll()`, `PlayerManager.getById(id)`. Client: `Key.bind(key, 'down'|'up'|'both', fn)`, `Key.unbind`, `Game.setKeySwallowed(key, bool)`, `Game.setActionScreenEnabled(bool)` (T opens the action screen), `Game.lockControls(bool)`, `Game.notify(text)`, `Camera.screenToRay(0.5,0.5)`, `Camera.setBroomCrosshair`, `Camera.setBroomFreeLook`, `Camera.playShake`, `Camera.worldToScreen`, `Web.createView(url, {width,height,x,y,zIndex,visible,focus})`, `Web.emit(viewId, name, detail)`, `Web.getScreenSize()`, `Events.on(name, fn)`, `Events.emitServer(name, payload)`.
- `fs` is blocked, so the pitch persists through `config.js` (the admin pastes the line `/quidditch setup` prints).
- World units are cm; `config.js` is in metres. Sim converts once.
- Every shared script works both as a Node module (`module.exports`) and as a sandbox global (`globalThis.Quidditch*`), because the resource module scope is unverified.
- With no match running: no objects, no swallowed keys, no HUD.

## Review Focus

1. A player disconnects while holding the Quaffle, or while being the restart Keeper → the Quaffle goes loose or to centre, and the match continues. (Test in Task 2.)
2. A throw that passes through a hoop between two ticks (fast shot) → the goal still counts (segment–plane test). (Task 2.)
3. Your own team's hoop → no goal; the ball flies through. (Task 2.)
4. A team with no Keeper concedes → the Quaffle resets to centre instead of stalling. (Task 2.)
5. Spamming G/T/Q from a modified client → the server enforces role, distance and cooldown; the client is trusted for intent only. (Task 2.)

---

### Task 1: Pitch geometry (`pitch.js`)

**Files:** Create `server/resources/quidditch/shared/pitch.js`, `test/pitch.test.js`

**Interfaces — Produces:**
- `makePitch({center:{x,y,z}, yaw, cfg}) -> Pitch`, with `cfg` = `config.pitch` (metres)
- `Pitch.toWorld({x,y,z} local m) -> world cm`; `Pitch.toLocal(world cm) -> local m`
- `Pitch.hoops: [{team:'red'|'blue', center: world cm, normal: unit vec}]` (3 per end; red defends −x, blue +x)
- `Pitch.inBounds(worldPos) -> bool`; `Pitch.inKeeperArea(team, worldPos) -> bool`; `Pitch.centerSpawn() -> world cm` (centre at 15 m)
- `Pitch.teamSpawn(team, i) -> {pos, yaw}`

- [ ] Tests: the round trip `toLocal(toWorld(p)) ≈ p` at yaw 0/90/217; 6 hoops, with red at local x = −70; `inBounds` false at local x = 90 (75 + 10 margin = 85); `inKeeperArea('red', hoop red centre)` true, blue false.
- [ ] Implement and pass: `node --test test/`.

### Task 2: Simulation (`sim.js`)

**Files:** Create `shared/sim.js`, `test/sim.test.js`

**Interfaces:**
- Consumes: `Pitch` (Task 1).
- Produces: `createMatch(pitch, cfg, rng=Math.random) -> Match` with:
  - `addPlayer(id, team, role)`, `removePlayer(id)`
  - `setPlayerState(id, {pos})`, where pos is world cm
  - `input(id, action, aim)`, with action ∈ `'grabDown'|'grabUp'|'pass'|'shoot'|'beat'|'tackle'` and aim `{origin, dir}`
  - `step(dtSeconds) -> Event[]`, where events are `{type:'goal',team,scorer}`, `{type:'catch',team,seeker}`, `{type:'effect',id,kind:'hit'|'tackled',push:{x,y,z}}`, `{type:'reset',reason}`, `{type:'catchProgress',id,value}`, `{type:'cooldown',id,ready}`, `{type:'end',winner}`
  - read-only `balls: {quaffle:{pos,state,holder}, bludgers:[{pos}], snitch:{pos,visible}}`, `score:{red,blue}`, `ended`

- [ ] Tests (each one an assertion with the spec values):
  - a grab at 2.9 m succeeds and at 3.1 m fails; a Beater or Seeker can't grab
  - a shoot through a blue hoop gives red +10 and restarts with the blue Keeper holding
  - a fast shot crossing the plane between ticks counts
  - shooting through your own hoop doesn't score
  - a team with no Keeper conceding → the Quaffle goes to centre
  - untouched 25 s → reset; out of bounds → reset
  - tackle: the nearest opponent within 6 m and 60° gets 'tackled' and drops the Quaffle; a second tackle within 4 s is refused; the Keeper in their own area is immune
  - a Bludger within 1.8 m → a 'hit' effect and the Quaffle drops; target weighting: over 2000 picks, the Beater share ≈ 0.3/(0.3+1·n)
  - Beater X within 4 m redirects the Bludger along the aim at 35 m/s
  - Snitch: within 4.5 m for 1.5 s → catch +150, `ended`; leaving range decays progress 2× (not reset)
  - the Snitch darts (speed > 20 m/s) when a Seeker is within 12 m
  - `removePlayer` of the holder → the Quaffle goes loose
- [ ] Implement and pass.

### Task 3: Server adapter, config and package (`main.js`)

**Files:** Create `package.json`, `config.js`, `server/main.js`

**Interfaces:** Consumes `makePitch`, `createMatch`. Produces the client events `quidditch:state` (10 Hz: `{phase, score, you:{team,role}, tackleReady, catch}`), `quidditch:stun {ms}`, `quidditch:toast {text}`, `quidditch:active {on}`, `quidditch:aimRequest`. Server events: `quidditch:input {action, aim}`, `quidditch:aim {aim}`.

- Commands: `/quidditch help|setup|join <red|blue> <chaser|keeper|beater|seeker>|leave|start|stop|score`. Admin gate is `config.admins` (nicknames; empty = everyone).
- Setup: request the aim from the client → yaw = atan2(dir.y, dir.x), centre = player.position. Print the `pitch: {center, yaw}` line to chat and the server console.
- Start: 5 s countdown, teleport to team spawns, spawn objects (keys `qd_quaffle`, `qd_bludger0/1`, `qd_snitch`, `qd_hoop_<team><i>`), 50 ms tick → `setPlayerState` from `player.position` → `step` → push positions to objects → handle events (effects → `player.launch` + `player.emit('quidditch:stun')`).
- Stop, end or empty team: destroy objects and send `active:false`.
- [ ] Verify: copy to `server/resources/quidditch`, run `ArcaneMPServer.exe` for 15 s; the log shows the resource discovered and started with no script errors.

### Task 4: Client and HUD

**Files:** Create `client/main.js`, `ui/hud.html`

- On `quidditch:active {on:true}`: create the HUD view (full screen, `focus:false`), bind G (both) / Q / R / X / T, swallow those keys, `setActionScreenEnabled(false)`, broom crosshair and free look on. Undo all of it on `false`.
- On a key: `Events.emitServer('quidditch:input', {action, aim: Camera.screenToRay(0.5,0.5)})`.
- `quidditch:stun`: `Game.lockControls(true)`, `Camera.playShake(...)` (guarded), release after ms.
- `quidditch:state` and `toast` → `Web.emit(view, 'qd:state'|'qd:toast', detail)`.
- The HUD draws the score, your team and role with key hints, the tackle cooldown, the catch bar and toasts.
- [ ] Verify: `node --check` on the client script; the server run in Task 3 shows the client script packaged.

### Task 5: README

- Install, config (the pitch paste), commands, controls, the in-game test checklist, and known limits (the launch-on-broom fallback).

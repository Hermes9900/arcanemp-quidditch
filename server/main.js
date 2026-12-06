// Quidditch for Arcane MP: server adapter. Wires chat commands, client input and the
// 20 Hz simulation (shared/sim.js) onto Arcane MP's server API.
(function () {
  'use strict';

  const req = (path, globalName) => globalThis[globalName] || require(path);
  const config = req('../config.js', 'QuidditchConfig');
  const { makePitch } = req('../shared/pitch.js', 'QuidditchPitch');
  const { createMatch, ROLES } = req('../shared/sim.js', 'QuidditchSim');

  const TAG = '[Quidditch]';
  const TEAMS = ['red', 'blue'];
  const ACTIONS = new Set(['grabDown', 'grabUp', 'pass', 'shoot', 'beat', 'tackle']);

  // ---- state -----------------------------------------------------------------
  let pitch = config.pitchPlacement
    ? makePitch({ center: config.pitchPlacement.center, yaw: config.pitchPlacement.yaw, cfg: config.pitch })
    : null;
  let phase = 'idle'; // idle | countdown | playing | ended
  let match = null;
  let tickTimer = null;
  let countdownTimer = null;
  let tickCount = 0;
  const roster = new Map(); // playerId -> { team, role, name }
  const pendingSetup = new Set(); // playerIds asked for their aim by /quidditch setup
  const objects = new Map(); // key -> WorldObject
  const inputBudget = new Map(); // playerId -> { windowStart, count }
  const MAX_INPUTS_PER_SECOND = 20;

  // ---- small helpers -----------------------------------------------------------
  const log = (...a) => console.log(TAG, ...a);
  const pid = (p) => (p ? (p.id ?? p.networkId ?? p.netId) : undefined);
  const nameOf = (p) => (p && (p.nickname || p.name)) || `#${pid(p)}`;
  const playerById = (id) => {
    try { return PlayerManager.getById(id) || null; } catch (_) { return null; }
  };
  const allPlayers = () => { try { return PlayerManager.getAll() || []; } catch (_) { return []; } };
  const teamName = (t) => (config.teams && config.teams[t]) || t;

  function tell(p, text) {
    try { if (typeof p.sendChat === 'function') return p.sendChat(`${TAG} ${text}`); } catch (_) { /* fall through */ }
    try { Chat.sendToPlayer(p, `${TAG} ${text}`); } catch (e) { log('chat failed', e.message); }
  }
  function tellAll(text) {
    try { Chat.sendToAll(`${TAG} ${text}`); } catch (e) { log('chat failed', e.message); }
    log(text);
  }
  function emit(p, name, payload) {
    try { p.emit(name, payload); } catch (e) { /* player left mid-tick */ }
  }
  function emitRoster(name, payloadFor) {
    for (const id of roster.keys()) {
      const p = playerById(id);
      if (p) emit(p, name, typeof payloadFor === 'function' ? payloadFor(id) : payloadFor);
    }
  }
  // Stable, server-verified identities. Nicknames are chosen by players, so they never grant admin.
  function idsOf(p) {
    const ids = [];
    for (const [prefix, key] of [['account', 'accountId'], ['steam', 'steamId'], ['epic', 'epicId'], ['discord', 'discordId']]) {
      try { const v = p[key]; if (v !== undefined && v !== null && String(v) !== '' && String(v) !== '0') ids.push(`${prefix}:${v}`); } catch (_) { /* not available */ }
    }
    return ids;
  }
  function isAdmin(p) {
    if (config.allowEveryoneAdmin === true) return true;
    const list = (config.admins || []).map(String);
    return idsOf(p).some((id) => list.includes(id));
  }
  function posOf(p) {
    try { const pos = p.position; return pos && Number.isFinite(pos.x) ? pos : null; } catch (_) { return null; }
  }

  // ---- world objects -------------------------------------------------------------
  function spawn(key, mesh, pos, opts = {}) {
    try {
      WorldObject.destroy(key);
    } catch (_) { /* nothing to destroy */ }
    try {
      const obj = WorldObject.create(key, mesh, { x: pos.x, y: pos.y, z: pos.z, collision: false, ...opts });
      if (obj) objects.set(key, obj);
      return obj || null;
    } catch (e) {
      log(`could not spawn ${key}: ${e.message}`);
      return null;
    }
  }
  function despawn(key) {
    try { WorldObject.destroy(key); } catch (_) { /* gone already */ }
    objects.delete(key);
  }
  function moveObj(key, pos) {
    const obj = objects.get(key);
    if (!obj) return;
    try { obj.position = { x: pos.x, y: pos.y, z: pos.z }; } catch (_) { /* streamed out */ }
  }
  function spawnHoops() {
    if (!pitch) return;
    const yaw = pitch.yaw + (config.hoopYawOffset || 0);
    for (const h of pitch.hoops) {
      const key = `qd_hoop_${h.team}${h.index}`;
      // `yaw` (degrees about the vertical axis) is accepted at creation; rotation takes a Vector3 or Quaternion.
      spawn(key, config.meshes.hoop, h.center, { scale: config.scales.hoop, yaw });
    }
  }
  function despawnHoops() {
    for (const t of TEAMS) for (let i = 0; i < 3; i++) despawn(`qd_hoop_${t}${i}`);
  }

  function spawnBalls() {
    const b = match.balls;
    spawn('qd_quaffle', config.meshes.quaffle, b.quaffle.pos, { scale: config.scales.quaffle });
    b.bludgers.forEach((bl, i) => {
      const obj = spawn(`qd_bludger${i}`, config.meshes.bludger, bl.pos, { scale: config.scales.bludger });
      if (obj && config.bludgerTint) {
        for (const param of ['Color', 'BaseColor', 'Tint']) {
          try { obj.setMaterialParam(-1, param, config.bludgerTint); } catch (_) { /* not a parameter */ }
        }
      }
    });
  }
  function despawnBalls() {
    despawn('qd_quaffle');
    despawn('qd_snitch');
    for (let i = 0; i < 8; i++) despawn(`qd_bludger${i}`);
  }

  // ---- match lifecycle -----------------------------------------------------------
  function teamCounts() {
    const c = { red: {}, blue: {} };
    for (const r of roster.values()) c[r.team][r.role] = (c[r.team][r.role] || 0) + 1;
    return c;
  }

  function setActive(id, on) {
    const p = playerById(id);
    if (p) emit(p, 'quidditch:active', { on, teams: config.teams });
  }

  function startCountdown(by) {
    if (!pitch) return tell(by, 'No pitch yet. An admin must run /quidditch setup first.');
    if (phase === 'countdown' || phase === 'playing') return tell(by, 'A match is already running.');
    const c = teamCounts();
    if (!Object.keys(c.red).length || !Object.keys(c.blue).length) {
      return tell(by, 'Each team needs at least one player. Use /quidditch join <red|blue> <position>.');
    }
    phase = 'countdown';
    const byTeam = { red: 0, blue: 0 };
    for (const [id, r] of roster) {
      const p = playerById(id);
      if (!p) continue;
      const s = pitch.teamSpawn(r.team, byTeam[r.team]++);
      try { p.teleport(s.pos.x, s.pos.y, s.pos.z, { yaw: s.yaw }); } catch (e) { log('teleport failed', e.message); }
      setActive(id, true);
    }
    let left = config.countdown;
    tellAll(`Match starting in ${left}s. Get on your brooms!`);
    countdownTimer = setInterval(() => {
      left -= 1;
      if (left > 0) {
        emitRoster('quidditch:toast', { text: `${left}` });
        return;
      }
      clearInterval(countdownTimer);
      countdownTimer = null;
      beginPlay();
    }, 1000);
  }

  function beginPlay() {
    match = createMatch(pitch, config);
    for (const [id, r] of roster) match.addPlayer(id, r.team, r.role);
    spawnBalls();
    phase = 'playing';
    tickCount = 0;
    emitRoster('quidditch:toast', { text: 'Play!' });
    tellAll(`${teamName('red')} vs ${teamName('blue')}: play!`);
    tickTimer = setInterval(tick, Math.round(1000 / config.tickRate));
  }

  function stopMatch(reason) {
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
    if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
    despawnBalls();
    for (const id of roster.keys()) setActive(id, false);
    match = null;
    phase = 'idle';
    if (reason) tellAll(reason);
  }

  function finish(winner, score) {
    phase = 'ended';
    if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
    const line = `${teamName('red')} ${score.red} - ${score.blue} ${teamName('blue')}`;
    tellAll(winner ? `${teamName(winner)} win! ${line}` : `It's a draw! ${line}`);
    emitRoster('quidditch:toast', { text: winner ? `${teamName(winner)} win!` : 'Draw!', big: true });
    pushState();
    setTimeout(() => { if (phase === 'ended') stopMatch(null); }, config.endLinger * 1000);
  }

  // ---- tick ----------------------------------------------------------------------
  function tick() {
    if (!match) return;
    for (const id of roster.keys()) {
      const p = playerById(id);
      const pos = p && posOf(p);
      if (pos) match.setPlayerState(id, { pos });
    }
    const dt = 1 / config.tickRate;
    const events = match.step(dt);

    const b = match.balls;
    moveObj('qd_quaffle', b.quaffle.pos);
    b.bludgers.forEach((bl, i) => moveObj(`qd_bludger${i}`, bl.pos));
    if (b.snitch.visible) {
      if (!objects.has('qd_snitch')) {
        spawn('qd_snitch', config.meshes.snitch, b.snitch.pos, { scale: config.scales.snitch });
        emitRoster('quidditch:toast', { text: 'The Snitch has been released!' });
      } else moveObj('qd_snitch', b.snitch.pos);
    }

    for (const e of events) handleEvent(e);
    if (++tickCount % 2 === 0) pushState();
  }

  function handleEvent(e) {
    switch (e.type) {
      case 'goal': {
        const scorer = roster.get(e.scorer);
        const text = `GOAL! ${teamName(e.team)}${scorer ? ` · ${scorer.name}` : ''}`;
        emitRoster('quidditch:toast', { text, big: true });
        tellAll(`${text} (${match.score.red} - ${match.score.blue})`);
        break;
      }
      case 'catch': {
        const s = roster.get(e.seeker);
        tellAll(`${s ? s.name : 'The Seeker'} caught the Golden Snitch! +${config.snitch.points} for ${teamName(e.team)}`);
        despawn('qd_snitch');
        break;
      }
      case 'end': finish(e.winner, e.score); break;
      case 'effect': {
        const p = playerById(e.id);
        if (!p) break;
        const w = pitch.dirToWorld(e.push);
        try { p.launch({ x: w.x * 100, y: w.y * 100, z: w.z * 100 }); } catch (_) { /* not while mounted */ }
        emit(p, 'quidditch:stun', { ms: e.stunMs, kind: e.kind });
        break;
      }
      case 'tackleBlocked': {
        const p = playerById(e.id);
        if (p) emit(p, 'quidditch:toast', { text: 'The Keeper is safe inside their scoring area' });
        break;
      }
      case 'reset':
        if (e.reason !== 'noKeeper') emitRoster('quidditch:toast', { text: 'Quaffle back to the centre' });
        break;
      default: break;
    }
  }

  function pushState() {
    if (!match) return;
    const qp = match.balls.quaffle.pos;
    emitRoster('quidditch:state', (id) => ({
      phase,
      score: { ...match.score },
      teams: config.teams,
      you: match.viewFor(id),
      quaffle: { x: qp.x, y: qp.y, z: qp.z },
    }));
  }

  // ---- roster --------------------------------------------------------------------
  function join(p, team, role) {
    team = (team || '').toLowerCase();
    role = (role || '').toLowerCase().replace(/s$/, '');
    if (!TEAMS.includes(team) || !ROLES.includes(role)) {
      return tell(p, 'Usage: /quidditch join <red|blue> <chaser|keeper|beater|seeker>');
    }
    const id = pid(p);
    const prev = roster.get(id);
    const counts = teamCounts();
    if (prev) counts[prev.team][prev.role] -= 1;
    const cap = config.roleCaps[role];
    if ((counts[team][role] || 0) >= cap) return tell(p, `${teamName(team)} already has ${cap} ${role}(s).`);
    if (prev && match) match.removePlayer(id);
    roster.set(id, { team, role, name: nameOf(p) });
    if (match && phase === 'playing') { match.addPlayer(id, team, role); setActive(id, true); }
    tellAll(`${nameOf(p)} joined ${teamName(team)} as ${role}.`);
  }

  function leave(id, quiet) {
    const r = roster.get(id);
    if (!r) return;
    roster.delete(id);
    pendingSetup.delete(id);
    inputBudget.delete(id);
    if (match) match.removePlayer(id);
    setActive(id, false);
    if (!quiet) tellAll(`${r.name} left the match.`);
    if (match && phase === 'playing') {
      const teamsLeft = new Set([...roster.values()].map((x) => x.team));
      if (teamsLeft.size < 2) stopMatch('Match stopped: a team has no players left.');
    }
  }

  // ---- commands --------------------------------------------------------------------
  const HELP = [
    '/quidditch join <red|blue> <chaser|keeper|beater|seeker> · /quidditch leave',
    '/quidditch start · /quidditch stop · /quidditch score · /quidditch teams · /quidditch whoami',
    '/quidditch setup (admin: builds the pitch where you stand, facing where you look)',
    'Keys: G grab (hold) · Q pass · R shoot · X hit Bludger · T tackle',
  ];

  function onCommand(player, args) {
    const sub = (args[0] || 'help').toLowerCase();
    switch (sub) {
      case 'help': HELP.forEach((l) => tell(player, l)); break;
      case 'whoami': {
        const ids = idsOf(player);
        tell(player, ids.length ? `Your ids: ${ids.join(', ')}` : 'No verified id is available for you.');
        tell(player, `Admin: ${isAdmin(player) ? 'yes' : 'no'}. To make someone an admin, add one of their ids to admins in config.js.`);
        log(`whoami ${nameOf(player)}: ${ids.join(', ')}`);
        break;
      }
      case 'join': join(player, args[1], args[2]); break;
      case 'leave': leave(pid(player)); break;
      case 'teams': {
        for (const t of TEAMS) {
          const names = [...roster.values()].filter((r) => r.team === t).map((r) => `${r.name} (${r.role})`);
          tell(player, `${teamName(t)}: ${names.join(', ') || 'nobody'}`);
        }
        break;
      }
      case 'score':
        if (!match) tell(player, 'No match running.');
        else tell(player, `${teamName('red')} ${match.score.red} - ${match.score.blue} ${teamName('blue')}`);
        break;
      case 'start':
        if (!isAdmin(player)) return tell(player, 'Only Quidditch admins can start a match.');
        startCountdown(player);
        break;
      case 'stop':
        if (!isAdmin(player)) return tell(player, 'Only Quidditch admins can stop a match.');
        if (phase === 'idle') return tell(player, 'No match running.');
        stopMatch(`Match stopped by ${nameOf(player)}.`);
        break;
      case 'setup':
        if (!isAdmin(player)) return tell(player, 'Only Quidditch admins can set up the pitch.');
        if (phase !== 'idle') return tell(player, 'Stop the match first.');
        pendingSetup.add(pid(player));
        emit(player, 'quidditch:aimRequest', {});
        tell(player, 'Building the pitch around you...');
        setTimeout(() => {
          if (!pendingSetup.delete(pid(player))) return;
          finishSetup(player, null);
        }, 3000);
        break;
      default: tell(player, `Unknown command. ${HELP[0]}`);
    }
  }

  function finishSetup(player, aim) {
    const pos = posOf(player);
    if (!pos) return tell(player, 'Could not read your position. Try again.');
    const dir = aim && aim.dir;
    let yaw = 0;
    if (dir && Number.isFinite(dir.x) && Number.isFinite(dir.y)) {
      yaw = Math.round((Math.atan2(dir.y, dir.x) * 180) / Math.PI);
    } else {
      // No reply from the client: fall back to the body's facing (a quaternion).
      try {
        const q = player.rotation;
        if (q && Number.isFinite(q.w)) {
          yaw = Math.round((Math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z)) * 180) / Math.PI);
        }
      } catch (_) { /* keep 0 */ }
    }
    const center = { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) };
    despawnHoops();
    pitch = makePitch({ center, yaw, cfg: config.pitch });
    spawnHoops();
    const line = `pitchPlacement: { center: { x: ${center.x}, y: ${center.y}, z: ${center.z} }, yaw: ${yaw} },`;
    tell(player, 'Pitch built. To keep it after a restart, paste this into resources/quidditch/config.js:');
    tell(player, line);
    log('Pitch placement (paste into config.js):', line);
  }

  // ---- wiring ------------------------------------------------------------------------
  Events.on('chatCommand', (player, message, command, args) => {
    if (command !== 'quidditch' && command !== 'qd') return;
    try { onCommand(player, args || []); } catch (e) { log('command error', e.stack || e.message); }
  });

  Events.onClient('quidditch:input', (player, payload) => {
    if (phase !== 'playing' || !match || !payload || typeof payload !== 'object') return;
    const id = pid(player);
    if (!roster.has(id) || !ACTIONS.has(payload.action)) return;
    const now = Date.now();
    const b = inputBudget.get(id) || { windowStart: now, count: 0 };
    if (now - b.windowStart >= 1000) { b.windowStart = now; b.count = 0; }
    if (++b.count > MAX_INPUTS_PER_SECOND) { inputBudget.set(id, b); return; }
    inputBudget.set(id, b);
    match.input(id, payload.action, payload.aim);
  });

  Events.onClient('quidditch:aim', (player, payload) => {
    const id = pid(player);
    if (!pendingSetup.has(id)) return;
    pendingSetup.delete(id);
    finishSetup(player, payload && payload.aim);
  });

  Events.on('playerConnected', (player) => {
    // Show the pitch and say hello. The hoops are server objects, so newcomers already see them.
    setTimeout(() => tell(player, 'Quidditch is on this server. Type /quidditch help.'), 5000);
  });

  Events.on('playerDisconnected', (player) => leave(pid(player), false));

  spawnHoops();
  log(`loaded. Pitch: ${pitch ? 'from config' : 'not set (run /quidditch setup)'}. Players online: ${allPlayers().length}`);
})();

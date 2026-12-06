// Quidditch match simulation. Pure: no Arcane MP globals, so it runs under node:test.
// Internally everything is in pitch-local metres (see pitch.js); the public surface
// takes and returns world centimetres so the server adapter never converts.
(function (root) {
  'use strict';

  const ROLES = ['chaser', 'keeper', 'beater', 'seeker'];
  const THROW_REGRAB_LOCK = 0.5; // s a thrower must wait before grabbing their own throw again

  // ---- vector helpers -------------------------------------------------------
  const v = (x = 0, y = 0, z = 0) => ({ x, y, z });
  const add = (a, b) => v(a.x + b.x, a.y + b.y, a.z + b.z);
  const sub = (a, b) => v(a.x - b.x, a.y - b.y, a.z - b.z);
  const mul = (a, k) => v(a.x * k, a.y * k, a.z * k);
  const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
  const len = (a) => Math.sqrt(dot(a, a));
  const dist = (a, b) => len(sub(a, b));
  const norm = (a) => { const l = len(a); return l > 1e-9 ? mul(a, 1 / l) : v(); };
  const copy = (a) => v(a.x, a.y, a.z);
  const isVec = (a) => a && Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z);
  const other = (team) => (team === 'red' ? 'blue' : 'red');

  function createMatch(pitch, cfg, rng = Math.random) {
    const Q = cfg.quaffle, B = cfg.bludger, S = cfg.snitch, T = cfg.tackle, H = cfg.hit;
    let t = 0;
    let ended = false;
    const score = { red: 0, blue: 0 };
    const players = new Map(); // id -> player
    let events = [];

    const centre = () => v(0, 0, cfg.pitch.quaffleSpawnZ);

    const quaffle = {
      pos: centre(), vel: v(), state: 'reset', // 'held' | 'flying' | 'loose' | 'reset'
      holder: null, lastThrower: null, lastTeam: null, idle: 0,
    };

    const bludgers = [];
    for (let i = 0; i < B.count; i++) {
      bludgers.push({
        pos: v((i === 0 ? -1 : 1) * 10, 0, 20), vel: v(), target: null,
        retargetAt: 0, cooldownUntil: 0, beatenUntil: -1, beatenBy: null,
      });
    }

    const snitch = {
      pos: v(0, 0, 25), vel: v(), wanderTo: null, wanderUntil: 0,
      dartUntil: -1, tiredUntil: -1, frozen: false,
    };
    const snitchVisible = () => t >= S.hiddenFor;

    // ---- players -------------------------------------------------------------
    function addPlayer(id, team, role) {
      if (!ROLES.includes(role) || (team !== 'red' && team !== 'blue')) throw new Error('bad team/role');
      players.set(id, {
        id, team, role, pos: null, lastPos: null, vel: v(), aimDir: null,
        grabHeld: false, tackleReadyAt: 0, regrabAt: 0, catch: 0, stunnedUntil: 0,
      });
    }

    function removePlayer(id) {
      const p = players.get(id);
      if (!p) return;
      if (quaffle.holder === id) drop(p);
      players.delete(id);
      for (const b of bludgers) if (b.target === id) b.target = null;
    }

    function setPlayerState(id, { pos }) {
      const p = players.get(id);
      if (!p || !isVec(pos)) return;
      p.pos = pitch.toLocal(pos);
    }

    const active = () => [...players.values()].filter((p) => p.pos);

    // ---- quaffle -------------------------------------------------------------
    function drop(p) {
      quaffle.state = 'loose';
      quaffle.holder = null;
      quaffle.vel = copy(p.vel);
      quaffle.lastThrower = null;
      quaffle.lastTeam = null;
      quaffle.idle = 0;
    }

    function resetQuaffle(reason) {
      quaffle.pos = centre();
      quaffle.vel = v();
      quaffle.state = 'reset';
      quaffle.holder = null;
      quaffle.lastThrower = null;
      quaffle.lastTeam = null;
      quaffle.idle = 0;
      events.push({ type: 'reset', reason });
    }

    function giveTo(p) {
      quaffle.state = 'held';
      quaffle.holder = p.id;
      quaffle.vel = v();
      quaffle.idle = 0;
    }

    function facing(p) {
      if (p.aimDir) return p.aimDir;
      if (len(p.vel) > 1) return norm(p.vel);
      return v(p.team === 'red' ? 1 : -1, 0, 0);
    }

    function throwQuaffle(p, dir, speed) {
      quaffle.state = 'flying';
      quaffle.holder = null;
      quaffle.pos = add(p.pos, mul(dir, 1.5));
      quaffle.vel = mul(dir, speed);
      quaffle.lastThrower = p.id;
      quaffle.lastTeam = p.team;
      quaffle.idle = 0;
      p.regrabAt = t + THROW_REGRAB_LOCK;
    }

    function passDir(p, dir) {
      const maxCos = Math.cos((Q.passAssistDeg * Math.PI) / 180);
      let best = null, bestCos = maxCos;
      for (const m of active()) {
        if (m.id === p.id || m.team !== p.team) continue;
        const c = dot(norm(sub(m.pos, p.pos)), dir);
        if (c >= bestCos) { bestCos = c; best = m; }
      }
      return best ? norm(sub(best.pos, p.pos)) : dir;
    }

    function tryGrab() {
      if (quaffle.state === 'held') return;
      let best = null, bestD = Q.grabRange;
      for (const p of active()) {
        if (!p.grabHeld || (p.role !== 'chaser' && p.role !== 'keeper') || t < p.regrabAt || t < p.stunnedUntil) continue;
        const d = dist(p.pos, quaffle.pos);
        if (d <= bestD) { bestD = d; best = p; }
      }
      if (best) giveTo(best);
    }

    function checkGoal(prev, cur) {
      const hx = cfg.pitch.hoopX;
      for (const sign of [-1, 1]) {
        const x = sign * hx;
        if ((prev.x - x) * (cur.x - x) > 0 || prev.x === cur.x) continue;
        const f = (x - prev.x) / (cur.x - prev.x);
        const py = prev.y + (cur.y - prev.y) * f, pz = prev.z + (cur.z - prev.z) * f;
        const defending = sign < 0 ? 'red' : 'blue';
        const hit = pitch.hoops.some((h) => h.team === defending
          && Math.hypot(py - h.local.y, pz - h.local.z) <= cfg.pitch.hoopRadius);
        if (!hit || !quaffle.lastTeam || quaffle.lastTeam === defending) continue;
        return { defending, scoringTeam: quaffle.lastTeam };
      }
      return null;
    }

    function stepQuaffle(dt) {
      tryGrab();
      if (quaffle.state === 'held') {
        const p = players.get(quaffle.holder);
        if (!p || !p.pos) { resetQuaffle('holderGone'); return; }
        quaffle.pos = add(add(p.pos, mul(facing(p), Q.holdForward)), v(0, 0, -Q.holdDown));
        quaffle.idle = 0;
        return;
      }
      quaffle.idle += dt;
      if (quaffle.state === 'reset') {
        if (quaffle.idle >= Q.idleReset) quaffle.idle = 0; // already at the centre
        return;
      }
      const prev = copy(quaffle.pos);
      quaffle.vel.z -= Q.gravity * dt;
      quaffle.vel = mul(quaffle.vel, Math.max(0, 1 - Q.drag * dt));
      quaffle.pos = add(quaffle.pos, mul(quaffle.vel, dt));

      const goal = checkGoal(prev, quaffle.pos);
      if (goal) {
        score[goal.scoringTeam] += Q.goalPoints;
        events.push({ type: 'goal', team: goal.scoringTeam, scorer: quaffle.lastThrower });
        const keeper = active().find((p) => p.team === goal.defending && p.role === 'keeper');
        if (keeper) giveTo(keeper); else resetQuaffle('noKeeper');
        return;
      }
      if (quaffle.pos.z < cfg.pitch.floorZ) {
        quaffle.pos.z = cfg.pitch.floorZ;
        quaffle.vel = v(quaffle.vel.x * 0.7, quaffle.vel.y * 0.7, -quaffle.vel.z * Q.restitution);
        quaffle.state = 'loose';
      }
      if (!pitch.inBoundsLocal(quaffle.pos)) { resetQuaffle('out'); return; }
      if (quaffle.idle >= Q.idleReset) resetQuaffle('idle');
    }

    // ---- effects ---------------------------------------------------------------
    function applyEffect(p, kind, push) {
      if (quaffle.holder === p.id) drop(p);
      const e = kind === 'tackled' ? T : H;
      p.stunnedUntil = t + e.stunMs / 1000;
      p.grabHeld = false;
      events.push({ type: 'effect', id: p.id, kind, push, stunMs: e.stunMs });
    }

    // ---- tackles ---------------------------------------------------------------
    function tackle(p, dir) {
      if (t < p.tackleReadyAt) return;
      const maxCos = Math.cos((T.coneDeg * Math.PI) / 180);
      let best = null, bestD = T.range;
      for (const o of active()) {
        if (o.team === p.team) continue;
        const to = sub(o.pos, p.pos);
        const d = len(to);
        if (d > bestD || dot(norm(to), dir) < maxCos) continue;
        bestD = d; best = o;
      }
      if (!best) return;
      if (best.role === 'keeper' && pitch.inKeeperAreaLocal(best.team, best.pos)) {
        events.push({ type: 'tackleBlocked', id: p.id, target: best.id });
        return;
      }
      let side = norm(v(-dir.y, dir.x, 0));
      if (len(side) < 0.5) side = v(0, 1, 0);
      if (dot(side, sub(best.pos, p.pos)) < 0) side = mul(side, -1);
      p.tackleReadyAt = t + T.cooldown;
      applyEffect(best, 'tackled', add(mul(side, T.pushSpeed), v(0, 0, T.pushUp)));
    }

    // ---- bludgers --------------------------------------------------------------
    function pickTarget() {
      const list = active();
      if (!list.length) return null;
      const w = list.map((p) => (p.role === 'beater' ? B.beaterWeight : 1));
      let r = rng() * w.reduce((a, b) => a + b, 0);
      for (let i = 0; i < list.length; i++) { r -= w[i]; if (r < 0) return list[i].id; }
      return list[list.length - 1].id;
    }

    function keepInside(body) {
      const hit = pitch.clampLocal(body.pos);
      if (hit.x) body.vel.x = -body.vel.x;
      if (hit.y) body.vel.y = -body.vel.y;
      if (hit.z) body.vel.z = -body.vel.z;
    }

    function stepBludgers(dt) {
      for (const b of bludgers) {
        const beaten = t < b.beatenUntil;
        if (!beaten) {
          if (t >= b.retargetAt || !players.has(b.target)) {
            b.target = pickTarget();
            b.retargetAt = t + B.retargetEvery;
          }
          const tp = b.target != null && players.get(b.target);
          if (tp && tp.pos) {
            b.vel = add(b.vel, mul(norm(sub(tp.pos, b.pos)), B.accel * dt));
            if (len(b.vel) > B.maxSpeed) b.vel = mul(norm(b.vel), B.maxSpeed);
          }
        }
        b.pos = add(b.pos, mul(b.vel, dt));
        keepInside(b);
        if (t < b.cooldownUntil) continue;
        for (const p of active()) {
          if (beaten && p.id === b.beatenBy) continue;
          if (dist(p.pos, b.pos) > B.hitRange) continue;
          const away = norm(v(p.pos.x - b.pos.x, p.pos.y - b.pos.y, 0));
          applyEffect(p, 'hit', add(mul(len(away) > 0.5 ? away : v(1, 0, 0), H.pushSpeed), v(0, 0, H.pushUp)));
          b.vel = mul(norm(sub(b.pos, p.pos)), B.bounceSpeed);
          b.cooldownUntil = t + B.hitCooldown;
          b.retargetAt = t;
          b.beatenUntil = -1;
          break;
        }
      }
    }

    function beat(p, dir) {
      if (p.role !== 'beater') return;
      let best = null, bestD = B.beatRange;
      for (const b of bludgers) {
        const d = dist(p.pos, b.pos);
        if (d <= bestD) { bestD = d; best = b; }
      }
      if (!best) return;
      best.vel = mul(dir, B.beatSpeed);
      best.beatenUntil = t + B.beatenFor;
      best.beatenBy = p.id;
    }

    // ---- snitch ----------------------------------------------------------------
    function randomPoint() {
      const P = cfg.pitch;
      return v((rng() * 2 - 1) * P.length * 0.45, (rng() * 2 - 1) * P.width * 0.45, 5 + rng() * (P.ceiling * 0.6));
    }

    function stepSnitch(dt) {
      if (!snitchVisible()) return;
      const seekers = active().filter((p) => p.role === 'seeker');
      if (!snitch.frozen) {
        let nearest = null, nd = Infinity;
        for (const s of seekers) { const d = dist(s.pos, snitch.pos); if (d < nd) { nd = d; nearest = s; } }
        if (nearest && nd < S.dartTrigger && t >= snitch.tiredUntil) {
          const away = norm(sub(snitch.pos, nearest.pos));
          const lateral = norm(v(-away.y, away.x, (rng() - 0.5)));
          const dir = norm(add(away, mul(lateral, (rng() - 0.5) * 1.6)));
          snitch.vel = mul(dir, S.dartSpeed);
          snitch.dartUntil = t + S.dartTime;
          snitch.tiredUntil = t + S.dartTime + S.dartCooldown;
        } else if (t >= snitch.dartUntil) {
          if (!snitch.wanderTo || t >= snitch.wanderUntil || dist(snitch.pos, snitch.wanderTo) < 3) {
            snitch.wanderTo = randomPoint();
            snitch.wanderUntil = t + 5;
          }
          const want = mul(norm(sub(snitch.wanderTo, snitch.pos)), S.wanderSpeed);
          snitch.vel = add(snitch.vel, mul(sub(want, snitch.vel), Math.min(1, 3 * dt)));
        }
        snitch.pos = add(snitch.pos, mul(snitch.vel, dt));
        keepInside(snitch);
      }
      for (const s of seekers) {
        if (dist(s.pos, snitch.pos) <= S.catchRange) s.catch += dt / S.catchTime;
        else s.catch = Math.max(0, s.catch - (S.decayRate * dt) / S.catchTime);
        if (s.catch >= 1 - 1e-9 && !ended) {
          s.catch = 1;
          score[s.team] += S.points;
          events.push({ type: 'catch', team: s.team, seeker: s.id });
          ended = true;
          const winner = score.red === score.blue ? null : score.red > score.blue ? 'red' : 'blue';
          events.push({ type: 'end', winner, score: { ...score } });
          return;
        }
      }
    }

    // ---- input & step ----------------------------------------------------------
    function input(id, action, aim) {
      const p = players.get(id);
      if (!p || ended) return;
      const dir = aim && isVec(aim.dir) ? norm(pitch.dirToLocal(aim.dir)) : null;
      if (dir && len(dir) > 0.5) p.aimDir = dir;
      if (!p.pos) return;
      if (action === 'grabUp') { p.grabHeld = false; return; }
      if (t < p.stunnedUntil) return; // stunned: the server ignores actions, whatever the client sends
      const d = p.aimDir || facing(p);
      switch (action) {
        case 'grabDown': p.grabHeld = true; break;
        case 'grabUp': p.grabHeld = false; break;
        case 'shoot':
        case 'pass':
          if (quaffle.holder !== p.id) return;
          throwQuaffle(p, action === 'pass' ? passDir(p, d) : d, action === 'pass' ? Q.passSpeed : Q.shootSpeed);
          break;
        case 'beat': beat(p, d); break;
        case 'tackle': tackle(p, d); break;
        default: break;
      }
    }

    function step(dt) {
      if (ended) { const late = events; events = []; return late; }
      t += dt;
      for (const p of players.values()) {
        if (p.pos && p.lastPos) p.vel = mul(sub(p.pos, p.lastPos), 1 / dt);
        p.lastPos = p.pos ? copy(p.pos) : null;
      }
      stepQuaffle(dt);
      stepBludgers(dt);
      stepSnitch(dt);
      const out = events; // includes events raised by input() since the last step
      events = [];
      return out;
    }

    function viewFor(id) {
      const p = players.get(id);
      if (!p) return null;
      return {
        team: p.team, role: p.role,
        tackleReady: t >= p.tackleReadyAt,
        tackleIn: Math.max(0, p.tackleReadyAt - t),
        catch: p.role === 'seeker' ? Math.min(1, p.catch) : 0,
        holding: quaffle.holder === id,
      };
    }

    const W = (l) => pitch.toWorld(l);
    const match = {
      pitch, score, addPlayer, removePlayer, setPlayerState, input, step, viewFor,
      get ended() { return ended; },
      get time() { return t; },
      get players() { return players; },
      get balls() {
        return {
          quaffle: { pos: W(quaffle.pos), state: quaffle.state, holder: quaffle.holder },
          bludgers: bludgers.map((b) => ({ pos: W(b.pos) })),
          snitch: { pos: W(snitch.pos), visible: snitchVisible() },
        };
      },
      // ---- test hooks (not used by the server) ----
      debugSetQuaffle(w) { Object.assign(quaffle, { pos: pitch.toLocal(w), vel: v(), state: 'loose', holder: null, idle: 0, lastTeam: null, lastThrower: null }); },
      debugThrow(id, w, velLocal) {
        const p = players.get(id);
        Object.assign(quaffle, { pos: pitch.toLocal(w), vel: copy(velLocal), state: 'flying', holder: null, idle: 0, lastThrower: id, lastTeam: p.team });
      },
      debugQuaffleVel() { return copy(quaffle.vel); },
      debugSetBludger(i, w, velLocal) { Object.assign(bludgers[i], { pos: pitch.toLocal(w), vel: copy(velLocal), beatenUntil: -1, beatenBy: null, cooldownUntil: 0 }); },
      debugBludgerVel(i) { return copy(bludgers[i].vel); },
      debugPickTarget: pickTarget,
      debugFreezeSnitch(w) { snitch.pos = pitch.toLocal(w); snitch.vel = v(); snitch.frozen = true; },
      debugSetSnitch(w) { snitch.pos = pitch.toLocal(w); snitch.vel = v(); snitch.frozen = false; },
      debugSnitchSpeed() { return len(snitch.vel); },
    };
    return match;
  }

  const api = { createMatch, ROLES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.QuidditchSim = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

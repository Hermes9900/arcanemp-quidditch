'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makePitch } = require('../shared/pitch.js');
const { createMatch } = require('../shared/sim.js');
const baseConfig = require('../config.js');

const DT = 0.05;
const clone = (o) => JSON.parse(JSON.stringify(o));

// Pitch at the origin, yaw 0, so local metres * 100 = world cm.
function setup(overrides = {}, rng = Math.random) {
  const cfg = clone(baseConfig);
  cfg.bludger.count = overrides.bludgers ?? 0; // keep Bludgers out of tests that don't need them
  cfg.snitch.hiddenFor = overrides.snitchHidden ?? 1e9;
  const pitch = makePitch({ center: { x: 0, y: 0, z: 0 }, yaw: 0, cfg: cfg.pitch });
  const match = createMatch(pitch, cfg, rng);
  return { cfg, pitch, match };
}
const W = (x, y, z) => ({ x: x * 100, y: y * 100, z: z * 100 }); // local m -> world cm
const aim = (from, dir) => ({ origin: W(from.x, from.y, from.z), dir });
const place = (m, id, x, y, z) => m.setPlayerState(id, { pos: W(x, y, z) });
const run = (m, seconds) => { const ev = []; for (let t = 0; t < seconds - 1e-9; t += DT) ev.push(...m.step(DT)); return ev; };
const local = (m) => m.pitch.toLocal(m.balls.quaffle.pos);

function putQuaffle(m, x, y, z) { m.debugSetQuaffle(W(x, y, z)); }

test('grab works at 2.9 m but not at 3.1 m', () => {
  const { match } = setup();
  match.addPlayer(1, 'red', 'chaser');
  putQuaffle(match, 0, 0, 15);
  place(match, 1, 3.1, 0, 15);
  match.input(1, 'grabDown', aim({ x: 3.1, y: 0, z: 15 }, { x: -1, y: 0, z: 0 }));
  match.step(DT);
  assert.equal(match.balls.quaffle.holder, null);
  place(match, 1, 2.9, 0, 15);
  match.step(DT);
  assert.equal(match.balls.quaffle.holder, 1);
});

test('Beaters and Seekers cannot grab the Quaffle', () => {
  const { match } = setup();
  match.addPlayer(1, 'red', 'beater');
  match.addPlayer(2, 'red', 'seeker');
  putQuaffle(match, 0, 0, 15);
  place(match, 1, 1, 0, 15); place(match, 2, -1, 0, 15);
  match.input(1, 'grabDown', null); match.input(2, 'grabDown', null);
  match.step(DT);
  assert.equal(match.balls.quaffle.holder, null);
});

test('a shot through a blue hoop scores 10 for red and restarts with the blue Keeper', () => {
  const { match } = setup();
  match.addPlayer(1, 'red', 'chaser');
  match.addPlayer(9, 'blue', 'keeper');
  place(match, 9, 60, 20, 10); // keeper away from the shot
  place(match, 1, 55, 0, 18);
  putQuaffle(match, 55, 0, 18);
  match.input(1, 'grabDown', null);
  match.step(DT);
  assert.equal(match.balls.quaffle.holder, 1);
  match.input(1, 'grabUp', null);
  match.input(1, 'shoot', aim({ x: 55, y: 0, z: 18 }, { x: 1, y: 0, z: 0.02 }));
  const ev = run(match, 1.5);
  const goal = ev.find((e) => e.type === 'goal');
  assert.ok(goal, 'expected a goal');
  assert.equal(goal.team, 'red');
  assert.equal(goal.scorer, 1);
  assert.equal(match.score.red, 10);
  assert.equal(match.balls.quaffle.holder, 9);
});

test('a fast shot that crosses the hoop plane between ticks still counts', () => {
  const { match } = setup();
  match.addPlayer(1, 'red', 'chaser');
  match.debugThrow(1, W(69.5, 0, 18), { x: 60, y: 0, z: 0 }); // 3 m per tick: 69.5 -> 72.5
  const ev = match.step(DT);
  assert.ok(ev.some((e) => e.type === 'goal' && e.team === 'red'));
});

test('a shot through your own hoop does not score', () => {
  const { match } = setup();
  match.addPlayer(1, 'red', 'chaser');
  match.debugThrow(1, W(-65, 0, 18), { x: -40, y: 0, z: 0 });
  const ev = run(match, 0.5);
  assert.equal(ev.filter((e) => e.type === 'goal').length, 0);
  assert.equal(match.score.red + match.score.blue, 0);
});

test('a team with no Keeper concedes -> the Quaffle resets to the centre', () => {
  const { match } = setup();
  match.addPlayer(1, 'red', 'chaser');
  match.debugThrow(1, W(69.5, 0, 18), { x: 40, y: 0, z: 0 });
  const ev = run(match, 0.2);
  assert.ok(ev.some((e) => e.type === 'goal'));
  const l = local(match);
  assert.equal(match.balls.quaffle.holder, null);
  assert.ok(Math.abs(l.x) < 0.01 && Math.abs(l.y) < 0.01 && Math.abs(l.z - 15) < 0.01);
});

test('an untouched Quaffle resets after 25 s', () => {
  const { match } = setup();
  putQuaffle(match, 20, 10, 0.5);
  const ev = run(match, 24.9);
  assert.equal(ev.filter((e) => e.type === 'reset').length, 0);
  const ev2 = run(match, 0.2);
  assert.ok(ev2.some((e) => e.type === 'reset' && e.reason === 'idle'));
});

test('a Quaffle leaving the pitch resets to the centre', () => {
  const { match } = setup();
  match.addPlayer(1, 'red', 'chaser');
  match.debugThrow(1, W(0, 30, 20), { x: 0, y: 40, z: 0 });
  const ev = run(match, 1.5);
  assert.ok(ev.some((e) => e.type === 'reset' && e.reason === 'out'));
});

test('tackle hits the nearest opponent in front, drops the Quaffle, has a 4 s cooldown', () => {
  const { match } = setup();
  match.addPlayer(1, 'red', 'chaser');
  match.addPlayer(2, 'blue', 'chaser');
  match.addPlayer(3, 'blue', 'chaser');
  place(match, 1, 0, 0, 10);
  place(match, 2, 4, 0.5, 10); // in front, 4 m
  place(match, 3, -3, 0, 10); // behind
  putQuaffle(match, 4, 0.5, 10);
  match.input(2, 'grabDown', null); match.step(DT); match.input(2, 'grabUp', null);
  assert.equal(match.balls.quaffle.holder, 2);
  match.input(1, 'tackle', aim({ x: 0, y: 0, z: 10 }, { x: 1, y: 0, z: 0 }));
  const ev = match.step(DT);
  const fx = ev.find((e) => e.type === 'effect');
  assert.ok(fx); assert.equal(fx.id, 2); assert.equal(fx.kind, 'tackled');
  assert.ok(Math.abs(fx.push.y) > 0, 'shove is sideways');
  assert.equal(match.balls.quaffle.holder, null);
  // Cooldown
  match.input(1, 'tackle', aim({ x: 0, y: 0, z: 10 }, { x: 1, y: 0, z: 0 }));
  assert.equal(match.step(DT).filter((e) => e.type === 'effect').length, 0);
  run(match, 4);
  match.input(1, 'tackle', aim({ x: 0, y: 0, z: 10 }, { x: 1, y: 0, z: 0 }));
  assert.equal(match.step(DT).filter((e) => e.type === 'effect').length, 1);
});

test('tackle range is 6 m and the cone is 60 degrees', () => {
  const { match } = setup();
  match.addPlayer(1, 'red', 'chaser');
  match.addPlayer(2, 'blue', 'chaser');
  place(match, 1, 0, 0, 10);
  place(match, 2, 6.5, 0, 10);
  match.input(1, 'tackle', aim({ x: 0, y: 0, z: 10 }, { x: 1, y: 0, z: 0 }));
  assert.equal(match.step(DT).filter((e) => e.type === 'effect').length, 0);
  place(match, 2, 2, 4, 10); // ~63 degrees off the aim
  match.input(1, 'tackle', aim({ x: 0, y: 0, z: 10 }, { x: 1, y: 0, z: 0 }));
  assert.equal(match.step(DT).filter((e) => e.type === 'effect').length, 0);
});

test('a Keeper inside their own scoring area cannot be tackled', () => {
  const { match } = setup();
  match.addPlayer(1, 'red', 'chaser');
  match.addPlayer(2, 'blue', 'keeper');
  place(match, 1, 65, 0, 15);
  place(match, 2, 68, 0, 15);
  match.input(1, 'tackle', aim({ x: 65, y: 0, z: 15 }, { x: 1, y: 0, z: 0 }));
  assert.equal(match.step(DT).filter((e) => e.type === 'effect').length, 0);
});

test('a Bludger within 1.8 m hits and knocks the Quaffle loose', () => {
  const { match } = setup({ bludgers: 1 });
  match.addPlayer(1, 'red', 'chaser');
  place(match, 1, 10, 0, 10);
  putQuaffle(match, 10, 0, 10);
  match.input(1, 'grabDown', null); match.step(DT);
  assert.equal(match.balls.quaffle.holder, 1);
  match.debugSetBludger(0, W(11.5, 0, 10), { x: 0, y: 0, z: 0 });
  const ev = match.step(DT);
  assert.ok(ev.some((e) => e.type === 'effect' && e.kind === 'hit' && e.id === 1));
  assert.equal(match.balls.quaffle.holder, null);
});

test('Bludgers target Beaters less often (weight 0.3)', () => {
  const { match } = setup({ bludgers: 1 });
  match.addPlayer(1, 'red', 'beater');
  match.addPlayer(2, 'red', 'chaser');
  match.addPlayer(3, 'blue', 'chaser');
  place(match, 1, 0, 0, 10); place(match, 2, 5, 0, 10); place(match, 3, -5, 0, 10);
  let beater = 0;
  const N = 4000;
  for (let i = 0; i < N; i++) if (match.debugPickTarget() === 1) beater++;
  const expected = 0.3 / (0.3 + 2);
  assert.ok(Math.abs(beater / N - expected) < 0.03, `beater share ${beater / N}`);
});

test('a Beater pressing X within 4 m sends the Bludger along the aim at 35 m/s', () => {
  const { match } = setup({ bludgers: 1 });
  match.addPlayer(1, 'red', 'beater');
  place(match, 1, 0, 0, 10);
  match.debugSetBludger(0, W(3, 0, 10), { x: 0, y: 0, z: 0 });
  match.input(1, 'beat', aim({ x: 0, y: 0, z: 10 }, { x: 0, y: 1, z: 0 }));
  match.step(DT);
  const v = match.debugBludgerVel(0);
  assert.ok(Math.abs(v.y - 35) < 0.5 && Math.abs(v.x) < 0.5, JSON.stringify(v));
  // too far: no effect
  match.debugSetBludger(0, W(5, 0, 10), { x: 0, y: 0, z: 0 });
  match.input(1, 'beat', aim({ x: 0, y: 0, z: 10 }, { x: 0, y: 1, z: 0 }));
  match.step(DT);
  assert.ok(Math.abs(match.debugBludgerVel(0).y) < 5);
});

test('Snitch: 1.5 s within 4.5 m catches for 150 and ends the match', () => {
  const { match } = setup({ snitchHidden: 0 });
  match.addPlayer(1, 'red', 'seeker');
  match.debugFreezeSnitch(W(0, 0, 20));
  place(match, 1, 4, 0, 20);
  const ev = run(match, 1.4);
  assert.equal(ev.filter((e) => e.type === 'catch').length, 0);
  const ev2 = run(match, 0.2);
  const c = ev2.find((e) => e.type === 'catch');
  assert.ok(c); assert.equal(c.team, 'red'); assert.equal(c.seeker, 1);
  assert.equal(match.score.red, 150);
  assert.equal(match.ended, true);
  assert.ok(ev2.some((e) => e.type === 'end' && e.winner === 'red'));
});

test('catch progress decays at 2x when out of range instead of resetting', () => {
  const { match } = setup({ snitchHidden: 0 });
  match.addPlayer(1, 'red', 'seeker');
  match.debugFreezeSnitch(W(0, 0, 20));
  place(match, 1, 4, 0, 20);
  run(match, 1.0); // progress ~0.667
  place(match, 1, 10, 0, 20);
  run(match, 0.25); // decays by 2 * 0.25 / 1.5 = 0.333
  const p = match.viewFor(1).catch;
  assert.ok(p > 0.25 && p < 0.42, `progress ${p}`);
});

test('the Snitch darts (> 20 m/s) when a Seeker comes within 12 m', () => {
  const { match } = setup({ snitchHidden: 0 });
  match.addPlayer(1, 'red', 'seeker');
  match.debugSetSnitch(W(0, 0, 20));
  place(match, 1, 10, 0, 20);
  match.step(DT);
  assert.ok(match.debugSnitchSpeed() > 20);
});

test('removing the Quaffle holder drops it loose and play continues', () => {
  const { match } = setup();
  match.addPlayer(1, 'red', 'chaser');
  place(match, 1, 0, 0, 10);
  putQuaffle(match, 0, 0, 10);
  match.input(1, 'grabDown', null); match.step(DT);
  assert.equal(match.balls.quaffle.holder, 1);
  match.removePlayer(1);
  match.step(DT);
  assert.equal(match.balls.quaffle.holder, null);
  assert.equal(match.balls.quaffle.state, 'loose');
});

test('a stunned player cannot act until the stun ends (server-enforced)', () => {
  const { match } = setup();
  match.addPlayer(1, 'red', 'chaser');
  match.addPlayer(2, 'blue', 'chaser');
  place(match, 1, 0, 0, 10);
  place(match, 2, 3, 0, 10);
  match.input(1, 'tackle', aim({ x: 0, y: 0, z: 10 }, { x: 1, y: 0, z: 0 }));
  match.step(DT); // player 2 stunned for 1 s
  putQuaffle(match, 3, 0, 10);
  match.input(2, 'grabDown', null);
  match.step(DT);
  assert.equal(match.balls.quaffle.holder, null, 'grab ignored while stunned');
  match.input(2, 'tackle', aim({ x: 3, y: 0, z: 10 }, { x: -1, y: 0, z: 0 }));
  assert.equal(match.step(DT).filter((e) => e.type === 'effect').length, 0, 'tackle ignored while stunned');
  run(match, 1.0);
  putQuaffle(match, 3, 0, 10);
  match.input(2, 'grabDown', null);
  match.step(DT);
  assert.equal(match.balls.quaffle.holder, 2, 'grab works after the stun');
});

test('input from an unknown or removed player is ignored', () => {
  const { match } = setup();
  assert.doesNotThrow(() => match.input(42, 'tackle', aim({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 })));
  assert.doesNotThrow(() => match.input(42, 'shoot', { origin: 'bad', dir: null }));
  match.step(DT);
});

test('pass bends toward the teammate nearest the crosshair within 25 degrees', () => {
  const { match } = setup();
  match.addPlayer(1, 'red', 'chaser');
  match.addPlayer(2, 'red', 'chaser');
  place(match, 1, 0, 0, 10);
  place(match, 2, 20, 5, 10); // ~14 degrees left of +x
  putQuaffle(match, 0, 0, 10);
  match.input(1, 'grabDown', null); match.step(DT); match.input(1, 'grabUp', null);
  match.input(1, 'pass', aim({ x: 0, y: 0, z: 10 }, { x: 1, y: 0, z: 0 }));
  match.step(DT);
  const v = match.debugQuaffleVel();
  assert.ok(v.y > 3, `expected the pass to bend toward the teammate, vel ${JSON.stringify(v)}`);
});

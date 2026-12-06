'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makePitch } = require('../shared/pitch.js');
const config = require('../config.js');

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const center = { x: 1000, y: -2000, z: 500 };

test('toLocal(toWorld(p)) round-trips at several yaws', () => {
  for (const yaw of [0, 90, 217]) {
    const pitch = makePitch({ center, yaw, cfg: config.pitch });
    const p = { x: 12.5, y: -7, z: 3 };
    const back = pitch.toLocal(pitch.toWorld(p));
    near(back.x, p.x); near(back.y, p.y); near(back.z, p.z);
  }
});

test('six hoops, red at local x = -70, blue at +70', () => {
  const pitch = makePitch({ center, yaw: 33, cfg: config.pitch });
  assert.equal(pitch.hoops.length, 6);
  for (const h of pitch.hoops) near(pitch.toLocal(h.center).x, h.team === 'red' ? -70 : 70);
});

test('inBounds respects the 10 m margin', () => {
  const pitch = makePitch({ center, yaw: 0, cfg: config.pitch });
  assert.equal(pitch.inBounds(pitch.toWorld({ x: 84, y: 0, z: 10 })), true);
  assert.equal(pitch.inBounds(pitch.toWorld({ x: 90, y: 0, z: 10 })), false);
});

test('keeper area belongs to the defending team only', () => {
  const pitch = makePitch({ center, yaw: 120, cfg: config.pitch });
  const redHoop = pitch.hoops.find((h) => h.team === 'red').center;
  assert.equal(pitch.inKeeperArea('red', redHoop), true);
  assert.equal(pitch.inKeeperArea('blue', redHoop), false);
});

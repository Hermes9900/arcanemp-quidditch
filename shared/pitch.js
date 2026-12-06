// Pitch geometry: a local frame in metres (x along the pitch, y across, z up)
// placed in the world (Unreal centimetres) by a centre point and a yaw in degrees.
// Red defends the -x end, blue the +x end.
(function (root) {
  'use strict';

  const TEAMS = ['red', 'blue'];

  function makePitch({ center, yaw, cfg }) {
    const rad = (yaw * Math.PI) / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    const halfL = cfg.length / 2, halfW = cfg.width / 2;

    function toWorld(p) {
      return {
        x: center.x + (p.x * c - p.y * s) * 100,
        y: center.y + (p.x * s + p.y * c) * 100,
        z: center.z + p.z * 100,
      };
    }
    function toLocal(w) {
      const dx = (w.x - center.x) / 100, dy = (w.y - center.y) / 100;
      return { x: dx * c + dy * s, y: -dx * s + dy * c, z: (w.z - center.z) / 100 };
    }
    function dirToWorld(d) { // a local direction to a world direction (unitless)
      return { x: d.x * c - d.y * s, y: d.x * s + d.y * c, z: d.z };
    }

    // The team that DEFENDS these hoops. Normals point along the local x axis.
    const hoops = [];
    for (const team of TEAMS) {
      const sign = team === 'red' ? -1 : 1;
      cfg.hoopYs.forEach((hy, i) => {
        const local = { x: sign * cfg.hoopX, y: hy, z: cfg.hoopZs[i] };
        hoops.push({ team, index: i, local, center: toWorld(local), normal: dirToWorld({ x: 1, y: 0, z: 0 }) });
      });
    }

    function dirToLocal(d) {
      return { x: d.x * c + d.y * s, y: -d.x * s + d.y * c, z: d.z };
    }

    function inBoundsLocal(l) {
      const m = cfg.margin;
      return Math.abs(l.x) <= halfL + m && Math.abs(l.y) <= halfW + m && l.z >= -m && l.z <= cfg.ceiling + m;
    }
    function inBounds(w) { return inBoundsLocal(toLocal(w)); }

    function inKeeperArea(team, w) { return inKeeperAreaLocal(team, toLocal(w)); }
    function inKeeperAreaLocal(team, l) {
      const hx = (team === 'red' ? -1 : 1) * cfg.hoopX;
      const dx = l.x - hx, dy = l.y;
      return Math.hypot(dx, dy) <= cfg.keeperRadius && l.z <= cfg.ceiling;
    }

    function centerSpawn() { return toWorld({ x: 0, y: 0, z: cfg.quaffleSpawnZ }); }

    // Players line up across the pitch on their own half, 10 m above the ground.
    function teamSpawn(team, i) {
      const sign = team === 'red' ? -1 : 1;
      const local = { x: sign * (halfL * 0.45), y: (i - 3) * 5, z: 10 };
      const faceYaw = yaw + (team === 'red' ? 0 : 180);
      return { pos: toWorld(local), yaw: ((faceYaw + 540) % 360) - 180 };
    }

    // Keeps a world position inside the play box; returns which axes were clamped.
    function clampLocal(l) {
      const hit = { x: false, y: false, z: false, floor: false };
      const lim = { x: halfL, y: halfW };
      for (const k of ['x', 'y']) {
        if (l[k] > lim[k]) { l[k] = lim[k]; hit[k] = true; }
        if (l[k] < -lim[k]) { l[k] = -lim[k]; hit[k] = true; }
      }
      if (l.z > cfg.ceiling) { l.z = cfg.ceiling; hit.z = true; }
      if (l.z < cfg.floorZ) { l.z = cfg.floorZ; hit.z = true; hit.floor = true; }
      return hit;
    }

    return {
      center, yaw, cfg, halfL, halfW, toWorld, toLocal, dirToWorld, dirToLocal, hoops,
      inBounds, inBoundsLocal, inKeeperArea, inKeeperAreaLocal, centerSpawn, teamSpawn, clampLocal,
    };
  }

  const api = { makePitch, TEAMS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.QuidditchPitch = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

// Quidditch configuration. Distances are metres, speeds metres/second, times seconds.
// Edit this file and restart the server (or the resource) to apply.
(function (root) {
  'use strict';
  const config = {
    // Who may run /quidditch setup, start and stop. Use verified ids, never nicknames
    // (players pick their own nickname). Type /quidditch whoami in-game to see yours, e.g.
    // admins: ['steam:76561198000000000', 'account:12345'],
    admins: [],
    // true lets EVERY player run setup/start/stop: handy on a private server with friends,
    // unsafe on a public one (anyone could stop matches or move the pitch).
    allowEveryoneAdmin: false,

    // The saved pitch. Run /quidditch setup in-game, then paste the line it prints here, e.g.
    // pitchPlacement: { center: { x: 12345, y: -6789, z: 1000 }, yaw: 90 },
    pitchPlacement: null,

    pitch: {
      length: 150, width: 55, ceiling: 60, margin: 10, floorZ: 0.5,
      hoopX: 70, hoopYs: [-6, 0, 6], hoopZs: [15, 18, 15], hoopRadius: 2.4,
      keeperRadius: 17, quaffleSpawnZ: 15,
    },

    teams: { red: 'Red', blue: 'Blue' },
    roleCaps: { chaser: 3, keeper: 1, beater: 2, seeker: 1 },

    tickRate: 20,
    countdown: 5,
    endLinger: 10,

    quaffle: {
      grabRange: 3, shootSpeed: 38, passSpeed: 26, passAssistDeg: 25,
      gravity: 0.35 * 9.81, drag: 0.4, restitution: 0.4,
      holdForward: 1.2, holdDown: 0.3, idleReset: 25, goalPoints: 10,
    },

    bludger: {
      count: 2, accel: 22, maxSpeed: 24, retargetEvery: 6, hitRange: 1.8,
      bounceSpeed: 15, hitCooldown: 2, beatRange: 4, beatSpeed: 35, beatenFor: 1.5,
      beaterWeight: 0.3,
    },

    snitch: {
      // After a dart the Snitch tires for dartCooldown seconds: that is the Seeker's window to catch it.
      wanderSpeed: 9, dartSpeed: 30, dartTime: 1, dartCooldown: 3, dartTrigger: 12,
      catchRange: 4.5, catchTime: 1.5, decayRate: 2, hiddenFor: 10, points: 150,
    },

    tackle: { range: 6, coneDeg: 60, cooldown: 4, stunMs: 1000, pushSpeed: 9, pushUp: 2 },
    hit: { stunMs: 1000, pushSpeed: 9, pushUp: 2 },

    meshes: {
      quaffle: '/Game/Gameplay/Nurturing/Creatures/Meshes/Toys/SM_Sanc_BeastToy_QuidditchQuaffle.SM_Sanc_BeastToy_QuidditchQuaffle',
      bludger: '/Game/Gameplay/Nurturing/Creatures/Meshes/Toys/SM_Sanc_BeastToy_QuidditchQuaffle.SM_Sanc_BeastToy_QuidditchQuaffle',
      snitch: '/Game/Environment/Hogsmeade/Common/Meshes/MiscDecorations/SM_HM_Quid_Snitch.SM_HM_Quid_Snitch',
      hoop: '/Game/Environment/BroomFlight/Meshes/SM_BRR_RaceRing_01.SM_BRR_RaceRing_01',
    },
    // Turn the hoop rings if they face the wrong way in-game (degrees).
    hoopYawOffset: 0,
    scales: { quaffle: 2.0, bludger: 1.4, snitch: 1.5, hoop: 1.0 },
    // Bludgers reuse the Quaffle mesh, tinted dark.
    bludgerTint: '#202020',
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = config;
  root.QuidditchConfig = config;
})(typeof globalThis !== 'undefined' ? globalThis : this);

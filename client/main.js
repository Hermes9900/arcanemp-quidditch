// Quidditch for Arcane MP: client script. Shipped to every player automatically.
// Reports key intents plus the camera aim to the server, applies stuns and drives the HUD.
// It does nothing until the server says this player is in a match.
(function () {
  'use strict';

  const KEYS = { g: null, q: 'pass', r: 'shoot', x: 'beat', t: 'tackle' };
  const safe = (fn, fallback) => { try { return fn(); } catch (_) { return fallback; } };

  let active = false;
  let view = null;
  let viewReady = false;
  let pending = [];
  let lastState = null;
  let markerTimer = null;
  let stunTimer = null;
  let stunned = false;
  let saved = null; // camera settings to restore
  const handlers = [];

  function aim() {
    const ray = safe(() => Camera.screenToRay(0.5, 0.5), null);
    return ray && ray.dir ? { origin: ray.origin, dir: ray.dir } : null;
  }

  function send(action) {
    if (!active) return;
    safe(() => Events.emitServer('quidditch:input', { action, aim: aim() }));
  }

  // ---- HUD --------------------------------------------------------------------
  function toView(name, detail) {
    if (view === null) return;
    if (!viewReady) { pending.push([name, detail]); return; }
    safe(() => Web.emit(view, name, detail));
  }

  function openView() {
    if (view !== null) return;
    const size = safe(() => Web.getScreenSize(), null) || { width: 1920, height: 1080 };
    view = safe(() => Web.createView('ui/hud.html', {
      x: 0, y: 0, width: size.width, height: size.height, zIndex: 50, visible: true, focus: false,
    }), null);
    viewReady = false;
    // The page announces itself when its script has run; until then, queue messages.
    safe(() => Web.on(view, 'qd:ready', () => {
      viewReady = true;
      const q = pending; pending = [];
      for (const [n, d] of q) safe(() => Web.emit(view, n, d));
    }));
    // Fallback in case the ready bridge is unavailable.
    setTimeout(() => { if (view !== null && !viewReady) { viewReady = true; const q = pending; pending = []; for (const [n, d] of q) safe(() => Web.emit(view, n, d)); } }, 1500);
  }

  function closeView() {
    if (view === null) return;
    safe(() => Web.destroyView(view));
    view = null; viewReady = false; pending = [];
  }

  function updateMarker() {
    if (!lastState || !lastState.quaffle || (lastState.you && lastState.you.holding)) {
      toView('qd:marker', null);
      return;
    }
    const p = safe(() => Camera.worldToScreen(lastState.quaffle), null);
    toView('qd:marker', p);
  }

  // ---- stun -------------------------------------------------------------------
  function stun(ms, kind) {
    if (!stunned) { safe(() => Game.lockControls(true)); stunned = true; }
    if (stunTimer) clearTimeout(stunTimer);
    stunTimer = setTimeout(endStun, ms);
    safe(() => Camera.fade({ from: 0.45, to: 0, duration: 0.5, color: kind === 'hit' ? '#5a1010' : '#ffffff' }));
    toView('qd:toast', { text: kind === 'hit' ? 'Hit by a Bludger!' : 'Tackled!' });
  }
  function endStun() {
    stunTimer = null;
    if (stunned) { safe(() => Game.lockControls(false)); stunned = false; }
  }

  // ---- activation ---------------------------------------------------------------
  function bindKeys() {
    for (const key of Object.keys(KEYS)) {
      safe(() => Game.setKeySwallowed(key, true));
      if (key === 'g') {
        const down = () => send('grabDown');
        const up = () => send('grabUp');
        safe(() => Key.bind('g', 'down', down)); handlers.push(['g', 'down', down]);
        safe(() => Key.bind('g', 'up', up)); handlers.push(['g', 'up', up]);
      } else {
        const fn = () => send(KEYS[key]);
        safe(() => Key.bind(key, 'down', fn)); handlers.push([key, 'down', fn]);
      }
    }
    safe(() => Game.setActionScreenEnabled(false)); // T would open the spell-set screen
  }
  function unbindKeys() {
    for (const [key, state, fn] of handlers.splice(0)) safe(() => Key.unbind(key, state, fn));
    for (const key of Object.keys(KEYS)) safe(() => Game.setKeySwallowed(key, false));
    safe(() => Game.setActionScreenEnabled(true));
  }

  function activate(teams) {
    if (active) return;
    active = true;
    saved = {
      crosshair: safe(() => Camera.getBroomCrosshair(), false),
      freeLook: safe(() => Camera.getBroomFreeLook(), false),
    };
    safe(() => Camera.setBroomCrosshair(true));
    safe(() => Camera.setBroomFreeLook(true));
    bindKeys();
    openView();
    toView('qd:teams', teams || null);
    markerTimer = setInterval(updateMarker, 33);
    safe(() => Game.notify('Quidditch: G grab · Q pass · R shoot · X hit Bludger · T tackle'));
  }

  function deactivate() {
    if (!active) return;
    active = false;
    unbindKeys();
    endStun();
    if (markerTimer) { clearInterval(markerTimer); markerTimer = null; }
    if (saved) {
      safe(() => Camera.setBroomCrosshair(!!saved.crosshair));
      safe(() => Camera.setBroomFreeLook(!!saved.freeLook));
      saved = null;
    }
    lastState = null;
    closeView();
  }

  // ---- server events ------------------------------------------------------------
  Events.on('quidditch:active', (msg) => { if (msg && msg.on) activate(msg.teams); else deactivate(); });
  Events.on('quidditch:state', (msg) => { lastState = msg; toView('qd:state', msg); });
  Events.on('quidditch:toast', (msg) => toView('qd:toast', msg));
  Events.on('quidditch:stun', (msg) => { if (active && msg) stun(Math.min(3000, Number(msg.ms) || 1000), msg.kind); });
  Events.on('quidditch:aimRequest', () => safe(() => Events.emitServer('quidditch:aim', { aim: aim() })));
})();

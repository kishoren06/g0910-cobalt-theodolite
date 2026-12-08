/* Cobalt Theodolite — G0910
 * Sight transit scopes across cobalt-alloy theodolite stations.
 */
'use strict';

const canvas = document.getElementById('stage');
const ctx = canvas.getContext('2d');

const el = {
  surveyed: document.getElementById('surveyed'),
  clock: document.getElementById('clock'),
  score: document.getElementById('score'),
  best: document.getElementById('best'),
  streak: document.getElementById('streak'),
  az: document.getElementById('az'),
  el: document.getElementById('el'),
  log: document.getElementById('log'),
  overlay: document.getElementById('overlay'),
  oTitle: document.getElementById('overlay-title'),
  oBody: document.getElementById('overlay-body'),
  oBtn: document.getElementById('overlay-btn'),
};

const TOTAL_TARGETS = 8;
const ROUND_TIME = 130;
const LOCK_RADIUS = 3.4; // degrees
const HOLD_NEED = 1.15; // seconds

let W = 900;
let H = 520;

const state = {
  mode: 'ready', // ready | playing | won | lost
  az: 0,
  el: 4,
  target: null,
  surveyed: 0,
  score: 0,
  shake: 0,
  parts: [],
  floats: [],
  streak: 0,
  freeze: 0,
  precision: [],
  clock: ROUND_TIME,
  hold: 0,
  holding: false,
  locked: 0,
  time: 0,
  dragging: false,
  lastX: 0,
  lastY: 0,
  keys: new Set(),
  shots: [],
};

/* ------------------------------------------------ persisted progression */

const STORE_KEY = 'gamehub:g0910:v2';
const prefs = (() => {
  try {
    return Object.assign({ best: 0, muted: false, plays: 0 }, JSON.parse(localStorage.getItem(STORE_KEY)) || {});
  } catch (e) {
    return { best: 0, muted: false, plays: 0 };
  }
})();

function savePrefs() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(prefs)); } catch (e) { /* storage blocked */ }
}

function commitScore(score) {
  prefs.plays += 1;
  const record = score > prefs.best;
  if (record) prefs.best = score;
  savePrefs();
  return record;
}

function ratingHtml(score) {
  const stars = score >= 2400 ? 3 : score >= 1600 ? 2 : 1;
  const label = stars === 3 ? 'Master surveyor' : stars === 2 ? 'Sharp sight' : 'Reading taken';
  return '<span class="rating">' + '★'.repeat(stars) + '☆'.repeat(3 - stars) + ' · ' + label + '</span><br />';
}

let audio = null;
function tone(freq, dur, type, gain) {
  if (prefs.muted) return;
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
    const t = audio.currentTime;
    const osc = audio.createOscillator();
    const amp = audio.createGain();
    osc.type = type || 'triangle';
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(50, freq * 0.7), t + dur);
    amp.gain.setValueAtTime(0.0001, t);
    amp.gain.exponentialRampToValueAtTime(gain || 0.06, t + 0.012);
    amp.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(amp).connect(audio.destination);
    osc.start(t);
    osc.stop(t + dur + 0.03);
  } catch (e) { /* audio unavailable */ }
}

const sfx = {
  lock: () => { tone(700, 0.14, 'sine', 0.06); setTimeout(() => tone(1040, 0.18, 'sine', 0.05), 100); },
  streak: () => { tone(880, 0.1, 'triangle', 0.05); setTimeout(() => tone(1180, 0.12, 'triangle', 0.045), 90); },
  win: () => [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => tone(f, 0.22, 'sine', 0.06), i * 110)),
  lose: () => [330, 262, 196].forEach((f, i) => setTimeout(() => tone(f, 0.3, 'sawtooth', 0.06), i * 140)),
};

let paused = false;

/* ---------------------------------------------------------------- setup */

function resize() {
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  W = rect.width;
  H = rect.height;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function pxPerDegree() {
  return Math.min(W, H) / 62;
}

function wrap180(a) {
  while (a > 180) a -= 360;
  while (a < -180) a += 360;
  return a;
}

function spawnTarget() {
  let az;
  let elDeg;
  let guard = 0;
  do {
    az = state.az + (Math.random() < 0.5 ? -1 : 1) * (18 + Math.random() * 120);
    elDeg = -22 + Math.random() * 44;
    guard++;
  } while (guard < 20 && Math.abs(wrap180(az - state.az)) < 15);
  state.target = {
    az: ((az % 360) + 360) % 360,
    el: elDeg,
    seed: Math.random() * 1000,
  };
}

function resetGame() {
  state.mode = 'playing';
  state.az = 0;
  state.el = 4;
  state.surveyed = 0;
  state.score = 0;
  state.streak = 0;
  state.precision = [];
  state.clock = ROUND_TIME;
  state.hold = 0;
  state.shots = [];
  state.parts = [];
  state.floats = [];
  spawnTarget();
  syncHud();
  setLog('Swing the transit until a cobalt seam sits on the crosshair.');
  el.overlay.classList.add('hidden');
}

function syncHud() {
  el.surveyed.textContent = state.surveyed + ' / ' + TOTAL_TARGETS;
  el.clock.textContent = Math.max(0, Math.ceil(state.clock)) + 's';
  el.score.textContent = String(state.score);
  if (el.best) el.best.textContent = String(prefs.best);
  if (el.streak) el.streak.textContent = state.streak > 1 ? '×' + state.streak : '—';
}

function setLog(text) {
  el.log.textContent = text;
}

function showOverlay(title, body, button) {
  el.oTitle.textContent = title;
  el.oBody.innerHTML = body;
  el.oBtn.textContent = button;
  el.overlay.classList.remove('hidden');
}

/* ---------------------------------------------------------------- logic */

function targetOffset() {
  if (!state.target) return { dx: 0, dy: 0, dist: 0 };
  const dx = wrap180(state.target.az - state.az);
  const dy = state.target.el - state.el;
  return { dx, dy, dist: Math.hypot(dx, dy) };
}

function survey() {
  const off = targetOffset();
  const quality = Math.max(0, 1 - off.dist / LOCK_RADIUS);
  const base = Math.round(120 + quality * 180);
  state.streak = off.dist < 0.9 ? state.streak + 1 : 0;
  const bonus = state.streak >= 2 ? 40 * state.streak : 0;
  const points = base + bonus;

  state.score += points;
  state.shake = 10;
  state.freeze = 0.05;
  burst(W / 2, H / 2, '#d9b46a', 16, 220);
  state.floats.push({ x: W / 2, y: H / 2 - 30, text: '+' + points, life: 0.9, max: 0.9, color: '#d9b46a', vy: -60 });
  if (bonus) state.floats.push({ x: W / 2, y: H / 2 - 50, text: '+streak x' + state.streak, life: 0.9, max: 0.9, color: '#9ef7d2', vy: -60 });
  state.precision.push(off.dist);
  state.surveyed += 1;
  state.shots.push({ t: state.time, exact: off.dist < 0.9 });
  state.hold = 0;
  state.locked = 1;
  sfx[bonus ? 'streak' : 'lock']();

  setLog(
    'Sighting ' + state.surveyed + ' logged at ' +
    off.dist.toFixed(2) + '° off-centre · +' + points + ' pts.' +
    (bonus ? ' Sub-degree streak ×' + state.streak + ' (+' + bonus + ').' : '')
  );
  syncHud();

  if (state.surveyed >= TOTAL_TARGETS) {
    const avg = state.precision.reduce((s, v) => s + v, 0) / state.precision.length;
    state.mode = 'won';
    const record = commitScore(state.score);
    sfx.win();
    state.shake = 14;
    state.freeze = 0.1;
    burst(W / 2, H / 2, '#d9b46a', 26, 260);
    state.floats.push({ x: W / 2, y: H / 2 - 30, text: 'COMPLETE', life: 1.0, max: 1.0, color: '#d9b46a', vy: -60 });
    showOverlay(
      'Survey complete',
      ratingHtml(state.score) + 'All <b>' + TOTAL_TARGETS +
        '</b> seams logged with a mean alignment error of <b>' + avg.toFixed(2) +
        '°</b>.<br />Total score <b>' + state.score + '</b> · best streak <b>×' +
        Math.max(1, ...state.shots.map((s) => (s.exact ? 1 : 0))) + '</b>.<br />' +
        (record ? 'New personal best!' : 'Personal best <b>' + prefs.best + '</b>.'),
      'Survey again'
    );
  } else {
    spawnTarget();
  }
}

function endRound() {
  state.mode = 'lost';
  state.shake = 16;
  state.freeze = 0.12;
  burst(W / 2, H / 2, '#ff6b6b', 22, 240);
  const record = commitScore(state.score);
  sfx.lose();
  showOverlay(
    'Survey window closed',
    'Logged <b>' + state.surveyed + ' of ' + TOTAL_TARGETS + '</b> seams · score <b>' +
      state.score + '</b>.<br />' +
      (record ? 'New personal best!' : 'Personal best <b>' + prefs.best + '</b>.') +
      '<br />The gallery lights have gone down.',
    'Try again'
  );
}

function update(dt) {
  if (state.freeze > 0) { state.freeze = Math.max(0, state.freeze - dt); return; }
  state.time += dt;
  for (const p of state.parts) { p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 380 * dt; p.life -= dt; }
  state.parts = state.parts.filter((p) => p.life > 0);
  for (const f of state.floats) { f.y += f.vy * dt; f.vy += 40 * dt; f.life -= dt; }
  state.floats = state.floats.filter((f) => f.life > 0);
  state.locked = Math.max(0, state.locked - dt * 2);

  if (state.mode !== 'playing') return;

  state.clock -= dt;
  if (state.clock <= 0) {
    state.clock = 0;
    endRound();
    return;
  }

  // Keyboard aiming
  const coarse = state.keys.has('ShiftLeft') || state.keys.has('ShiftRight');
  const speed = coarse ? 46 : 16;
  let kx = 0;
  let ky = 0;
  if (state.keys.has('ArrowLeft') || state.keys.has('KeyA')) kx -= 1;
  if (state.keys.has('ArrowRight') || state.keys.has('KeyD')) kx += 1;
  if (state.keys.has('ArrowUp') || state.keys.has('KeyW')) ky += 1;
  if (state.keys.has('ArrowDown') || state.keys.has('KeyS')) ky -= 1;
  state.az += kx * speed * dt;
  state.el += ky * speed * dt * 0.6;

  // Transit drift — the mount loosens as the survey goes on
  const drift = 1 + state.surveyed * 0.14;
  state.az += Math.sin(state.time * 0.83) * 0.9 * dt * 3 * drift;
  state.el += Math.cos(state.time * 0.61) * 0.55 * dt * 3 * drift;

  state.el = Math.max(-42, Math.min(42, state.el));
  state.az = ((state.az % 360) + 360) % 360;

  // Hold to survey
  const off = targetOffset();
  state.holding = off.dist <= LOCK_RADIUS;
  if (state.holding) {
    state.hold += dt;
    if (state.hold >= HOLD_NEED) survey();
  } else {
    state.hold = Math.max(0, state.hold - dt * 1.6);
  }

  el.az.textContent = state.az.toFixed(1).padStart(5, '0') + '°';
  el.el.textContent = (state.el >= 0 ? '+' : '') + state.el.toFixed(1) + '°';
  syncHud();
}

/* ----------------------------------------------------------------- draw */

function drawWorld(scale) {
  const cx = W / 2;
  const cy = H / 2;

  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#0a1020');
  g.addColorStop(0.5, '#0d1524');
  g.addColorStop(1, '#050810');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // Cavern bands parallax
  for (let layer = 0; layer < 3; layer++) {
    const depth = 0.4 + layer * 0.3;
    const shift = -state.az * scale * depth * 0.35;
    ctx.fillStyle = ['#0b1424', '#0e1a2c', '#122338'][layer];
    ctx.globalAlpha = 0.9 - layer * 0.15;
    ctx.beginPath();
    ctx.moveTo(-200, cy + 40 + layer * 28);
    for (let x = -200; x <= W + 200; x += 26) {
      const wx = x + shift;
      ctx.lineTo(x, cy + 60 + layer * 34 - Math.sin(wx * 0.006 + layer) * 46 - Math.sin(wx * 0.013) * 16);
    }
    ctx.lineTo(W + 200, H + 100);
    ctx.lineTo(-200, H + 100);
    ctx.closePath();
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Cobalt veins
  ctx.strokeStyle = 'rgba(91, 140, 255, 0.20)';
  ctx.lineWidth = 2;
  for (let i = 0; i < 7; i++) {
    const shift = -state.az * scale * 0.5;
    const baseX = ((i * 173 + shift) % (W + 300)) - 150;
    ctx.beginPath();
    ctx.moveTo(baseX, cy + 90);
    ctx.lineTo(baseX + 30, cy + 40);
    ctx.lineTo(baseX + 14, cy - 20);
    ctx.stroke();
  }

  // Side geology
  ctx.globalAlpha = 0.55;
  ctx.fillStyle = '#0a1220';
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(90, 0);
  ctx.lineTo(58, H);
  ctx.lineTo(0, H);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(W, 0);
  ctx.lineTo(W - 80, 0);
  ctx.lineTo(W - 52, H);
  ctx.lineTo(W, H);
  ctx.closePath();
  ctx.fill();
  ctx.globalAlpha = 1;
}

function drawTarget(scale) {
  if (!state.target) return;
  const cx = W / 2;
  const cy = H / 2;
  const off = targetOffset();
  const x = cx + off.dx * scale;
  const y = cy - off.dy * scale;

  if (x < -80 || x > W + 80 || y < -80 || y > H + 80) return;

  const pulse = 0.6 + 0.4 * Math.sin(state.time * 3 + state.target.seed);
  const locked = off.dist <= LOCK_RADIUS;

  ctx.save();
  ctx.translate(x, y);
  ctx.globalAlpha = locked ? 1 : 0.85;

  const glow = ctx.createRadialGradient(0, 0, 4, 0, 0, 60);
  glow.addColorStop(0, 'rgba(120, 170, 255, ' + (0.5 * pulse) + ')');
  glow.addColorStop(1, 'rgba(120, 170, 255, 0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(0, 0, 60, 0, Math.PI * 2);
  ctx.fill();

  // Crystal cluster
  ctx.fillStyle = locked ? '#a9c6ff' : '#6f9dff';
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + state.target.seed;
    const len = 14 + i * 3;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * 4, Math.sin(a) * 4);
    ctx.lineTo(Math.cos(a + 0.22) * len, Math.sin(a + 0.22) * len);
    ctx.lineTo(Math.cos(a) * (len + 8), Math.sin(a) * (len + 8));
    ctx.lineTo(Math.cos(a - 0.22) * len, Math.sin(a - 0.22) * len);
    ctx.closePath();
    ctx.fill();
  }
  ctx.fillStyle = 'rgba(220, 235, 255, 0.9)';
  ctx.beginPath();
  ctx.arc(0, 0, 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawScope() {
  const cx = W / 2;
  const cy = H / 2;
  const r = Math.min(W, H) * 0.44;

  // Vignette
  const vg = ctx.createRadialGradient(cx, cy, r * 0.55, cx, cy, r * 1.05);
  vg.addColorStop(0, 'rgba(0,0,0,0)');
  vg.addColorStop(1, 'rgba(0,0,0,0.92)');
  ctx.fillStyle = vg;
  ctx.fillRect(0, 0, W, H);

  // Reticle geometry
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.clip();

  ctx.strokeStyle = 'rgba(150, 190, 255, 0.30)';
  ctx.lineWidth = 1;

  // Concentric rings
  for (const f of [0.12, 0.25, 0.38, 0.5]) {
    ctx.beginPath();
    ctx.arc(cx, cy, r * f, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Slight reticle wobble
  const jitterX = Math.sin(state.time * 3.1) * 0.5;
  const jitterY = Math.cos(state.time * 2.4) * 0.5;

  ctx.strokeStyle = 'rgba(170, 205, 255, 0.55)';
  ctx.beginPath();
  ctx.moveTo(cx - r, cy + jitterY);
  ctx.lineTo(cx - 18, cy + jitterY);
  ctx.moveTo(cx + 18, cy + jitterY);
  ctx.lineTo(cx + r, cy + jitterY);
  ctx.moveTo(cx + jitterX, cy - r);
  ctx.lineTo(cx + jitterX, cy - 18);
  ctx.moveTo(cx + jitterX, cy + 18);
  ctx.lineTo(cx + jitterX, cy + r);
  ctx.stroke();

  // Azimuth ticks
  ctx.strokeStyle = 'rgba(150, 190, 255, 0.35)';
  for (let d = 0; d < 360; d += 2) {
    const a = ((d - state.az) * Math.PI) / 180 - Math.PI / 2;
    if (Math.cos(a) < -0.2 && Math.sin(a) < -0.2) continue;
    const long = d % 10 === 0;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r * 0.94, cy + Math.sin(a) * r * 0.94);
    ctx.lineTo(cx + Math.cos(a) * r * (long ? 0.87 : 0.91), cy + Math.sin(a) * r * (long ? 0.87 : 0.91));
    ctx.stroke();
  }

  // Centre reticle
  const holdPct = Math.min(1, state.hold / HOLD_NEED);
  ctx.strokeStyle = state.holding ? 'rgba(217, 180, 106, 0.95)' : 'rgba(190, 220, 255, 0.8)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(cx, cy, LOCK_RADIUS * pxPerDegree(), 0, Math.PI * 2);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, LOCK_RADIUS * pxPerDegree() * 0.62, 0, Math.PI * 2);
  ctx.stroke();

  if (holdPct > 0) {
    ctx.strokeStyle = '#d9b46a';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(cx, cy, LOCK_RADIUS * pxPerDegree() + 8, -Math.PI / 2, -Math.PI / 2 + holdPct * Math.PI * 2);
    ctx.stroke();
  }

  ctx.fillStyle = 'rgba(200, 225, 255, 0.85)';
  ctx.fillRect(cx - 1, cy - 1, 2, 2);
  ctx.restore();

  // Scope bezel
  ctx.strokeStyle = 'rgba(217, 180, 106, 0.35)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();
}

function burst(x, y, color, n, speed) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2;
    const v = speed * (0.4 + Math.random() * 0.6);
    state.parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 60, size: 1.5 + Math.random() * 2.5, color, life: 0.5 + Math.random() * 0.3, max: 0.8 });
  }
}

function draw() {

  state.shake = Math.max(0, (state.shake||0) - 0.6);
  ctx.save();
  if (!prefs.reducedMotion && state.shake > 0.3) ctx.translate((Math.random()-0.5)*state.shake, (Math.random()-0.5)*state.shake);
  const scale = pxPerDegree();
  drawWorld(scale);
  drawTarget(scale);
  drawScope();

  if (state.locked > 0) {
    ctx.fillStyle = 'rgba(217, 180, 106, ' + state.locked * 0.18 + ')';
    ctx.fillRect(0, 0, W, H);
  }
  for (const p of state.parts) {
    ctx.globalAlpha = Math.max(0, p.life / p.max);
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  for (const f of state.floats) {
    const a = Math.max(0, f.life / f.max);
    ctx.globalAlpha = a;
    ctx.fillStyle = f.color;
    ctx.font = '700 18px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(f.text, f.x, f.y);
  }
  ctx.globalAlpha = 1;
  ctx.restore();
}

/* ----------------------------------------------------------------- loop */

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (!paused) update(dt);
  draw();
  if (paused) drawPausedFrame();
  requestAnimationFrame(frame);
}

/* ---------------------------------------------------------------- input */

canvas.addEventListener('pointerdown', (e) => {
  if (state.mode !== 'playing') return;
  state.dragging = true;
  state.lastX = e.clientX;
  state.lastY = e.clientY;
  canvas.setPointerCapture?.(e.pointerId);
});

canvas.addEventListener('pointermove', (e) => {
  if (!state.dragging || state.mode !== 'playing') return;
  const dx = e.clientX - state.lastX;
  const dy = e.clientY - state.lastY;
  state.lastX = e.clientX;
  state.lastY = e.clientY;
  state.az -= dx * 0.32;
  state.el += dy * 0.24;
  state.el = Math.max(-42, Math.min(42, state.el));
});

canvas.addEventListener('pointerup', () => { state.dragging = false; });
canvas.addEventListener('pointercancel', () => { state.dragging = false; });

canvas.addEventListener('wheel', (e) => {
  if (state.mode !== 'playing') return;
  e.preventDefault();
  state.el += (e.deltaY > 0 ? -1 : 1) * 1.4;
  state.el = Math.max(-42, Math.min(42, state.el));
}, { passive: false });

window.addEventListener('keydown', (e) => {
  if (state.mode !== 'playing') {
    if (e.code === 'Space' || e.code === 'Enter') {
      e.preventDefault();
      el.oBtn.click();
    }
    return;
  }
  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'ShiftLeft', 'ShiftRight'].includes(e.code)) {
    e.preventDefault();
    state.keys.add(e.code);
  }
});

window.addEventListener('keyup', (e) => state.keys.delete(e.code));
window.addEventListener('blur', () => state.keys.clear());

el.oBtn.addEventListener('click', resetGame);
window.addEventListener('resize', resize);
resize();
el.overlay.classList.remove('hidden');
requestAnimationFrame(frame);
/* ------------------------------------------------------- system controls */

const btnPause = document.getElementById('btn-pause');
const btnMute = document.getElementById('btn-mute');

function paintControls() {
  if (btnPause) {
    btnPause.textContent = paused ? 'Resume' : 'Pause';
    btnPause.classList.toggle('is-on', paused);
    btnPause.setAttribute('aria-pressed', String(paused));
  }
  if (btnMute) {
    btnMute.textContent = prefs.muted ? 'Sound off' : 'Sound on';
    btnMute.classList.toggle('is-on', !prefs.muted);
    btnMute.setAttribute('aria-pressed', String(!prefs.muted));
  }
}

function togglePause() {
  if (!paused && state.mode !== 'playing') return;
  paused = !paused;
  paintControls();
}

function toggleMute() {
  prefs.muted = !prefs.muted;
  savePrefs();
  paintControls();
}

function drawPausedFrame() {
  ctx.fillStyle = 'rgba(3, 6, 14, 0.66)';
  ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#dfe9ff';
  ctx.font = '700 30px "Segoe UI", system-ui, sans-serif';
  ctx.fillText('PAUSED', W / 2, H / 2 - 8);
  ctx.font = '500 14px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = 'rgba(223, 233, 255, 0.72)';
  ctx.fillText('P or Esc resumes · R restarts · M mutes', W / 2, H / 2 + 22);
}

btnPause.addEventListener('click', togglePause);
btnMute.addEventListener('click', toggleMute);

window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyP' || e.code === 'Escape') {
    e.preventDefault();
    togglePause();
  } else if (e.code === 'KeyM') {
    toggleMute();
  } else if (e.code === 'KeyR') {
    e.preventDefault();
    paused = false;
    resetGame();
    paintControls();
  }
});

paintControls();

/* ---------------------------------------------------- Tier 1: pause on blur */
document.addEventListener('visibilitychange', () => { if (document.hidden && typeof paused !== 'undefined' && !paused && typeof togglePause === 'function') togglePause(); });
window.addEventListener('blur', () => { if (typeof paused !== 'undefined' && !paused && typeof togglePause === 'function') togglePause(); });

/* ---------------------------------------------------- Tier 1: touch controls wiring */
(function wireTouchControls() {
  const buttons = document.querySelectorAll('.touch-controls button[data-code]');
  if (!buttons.length) return;
  buttons.forEach((btn) => {
    const code = btn.getAttribute('data-code');
    const key = code === 'Space' ? ' ' : code.replace('Digit', '');
    const fire = (type) => {
      const ev = new KeyboardEvent(type, { code, key, bubbles: true });
      window.dispatchEvent(ev);
      if (type === 'keydown' && ['Space'].includes(code)) {
        // also click primary overlay button if present
        const ob = document.getElementById('overlay-btn');
        if (ob && !ob.disabled) ob.click();
      }
    };
    btn.addEventListener('touchstart', (e) => { e.preventDefault(); fire('keydown'); btn.classList.add('is-on'); }, { passive: false });
    btn.addEventListener('touchend', (e) => { e.preventDefault(); fire('keyup'); btn.classList.remove('is-on'); }, { passive: false });
    btn.addEventListener('touchcancel', () => { fire('keyup'); btn.classList.remove('is-on'); });
    // mouse fallback for testing
    btn.addEventListener('mousedown', (e) => { e.preventDefault(); fire('keydown'); });
    btn.addEventListener('mouseup', () => fire('keyup'));
    btn.addEventListener('mouseleave', () => fire('keyup'));
  });
})();

/* ---------------------------------------------------- Tier 2: settings & accessibility */
(function initSettings() {
  const panel = document.getElementById('settings');
  const openBtn = document.getElementById('btn-settings');
  if (!panel || !openBtn) return;
  const motion = document.getElementById('opt-motion');
  const resetBtn = document.getElementById('opt-reset');
  const closeBtn = document.getElementById('opt-close');
  const mq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

  if (typeof prefs !== 'undefined' && prefs.reducedMotion === undefined) {
    prefs.reducedMotion = !!(mq && mq.matches);
    try { savePrefs(); } catch (e) { /* storage blocked */ }
  }
  if (motion) motion.checked = !!(typeof prefs !== 'undefined' && prefs.reducedMotion);

  let wasPlaying = false;
  openBtn.addEventListener('click', () => {
    wasPlaying = (typeof paused !== 'undefined' && !paused && typeof togglePause === 'function');
    if (wasPlaying) togglePause();
    panel.classList.remove('hidden');
  });
  if (closeBtn) closeBtn.addEventListener('click', () => {
    panel.classList.add('hidden');
    if (wasPlaying && typeof paused !== 'undefined' && paused && typeof togglePause === 'function') togglePause();
    wasPlaying = false;
  });
  if (motion) motion.addEventListener('change', () => {
    prefs.reducedMotion = motion.checked;
    try { savePrefs(); } catch (e) { /* storage blocked */ }
  });
  if (resetBtn) resetBtn.addEventListener('click', () => {
    prefs.best = 0;
    try { savePrefs(); } catch (e) { /* storage blocked */ }
    const b = document.getElementById('best');
    if (b) b.textContent = '0';
    if (typeof syncHud === 'function') { try { syncHud(); } catch (e) { /* noop */ } }
    resetBtn.textContent = 'Best reset';
    setTimeout(() => { resetBtn.textContent = 'Reset best score'; }, 1200);
  });
})();

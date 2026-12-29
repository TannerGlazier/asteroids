/* Asteroids: a dependency-free, fixed-step canvas arcade game. */
(() => {
  'use strict';

  const canvas = document.getElementById('game-canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const $ = (id) => document.getElementById(id);
  const ui = {
    score: $('score-value'), best: $('best-value'), wave: $('wave-value'),
    lives: $('lives-value'), status: $('status-value'), warp: $('warp-value'),
    overlay: $('game-overlay'), eyebrow: $('overlay-eyebrow'), title: $('overlay-title'),
    description: $('overlay-description'), start: $('start-button'), pause: $('pause-button'),
    sound: $('sound-button'), fullscreen: $('fullscreen-button'), announce: $('game-announcement')
  };
  const WIDTH = 1000;
  const HEIGHT = 620;
  const TAU = Math.PI * 2;
  const STEP = 1 / 120;
  const ORANGE = '#ff784f';
  const WHITE = '#e9e7df';
  const STORAGE_KEY = 'asteroids-best-v1';
  const keys = new Set();
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const random = (min, max) => min + Math.random() * (max - min);
  const wrap = (value, size) => ((value % size) + size) % size;
  let mode = 'ready';
  let score = 0;
  let best = 0;
  let wave = 0;
  let lives = 3;
  let nextExtraLife = 10000;
  let ship = null;
  let asteroids = [];
  let bullets = [];
  let enemyBullets = [];
  let particles = [];
  let saucer = null;
  let saucerTimer = 16;
  let respawnTimer = 0;
  let waveTimer = 0;
  let warpCooldown = 0;
  let fireCooldown = 0;
  let shake = 0;
  let elapsed = 0;
  let lastFrame = 0;
  let accumulator = 0;
  let soundEnabled = true;
  let audioContext = null;
  let lastThrustSound = 0;
  let hudCache = '';

  try {
    const stored = Number(localStorage.getItem(STORAGE_KEY));
    if (Number.isFinite(stored) && stored >= 0) best = Math.floor(stored);
  } catch (_) { /* Play still works when browser storage is unavailable. */ }

  const stars = Array.from({ length: 95 }, () => ({
    x: random(0, WIDTH), y: random(0, HEIGHT), size: random(0.5, 1.4), alpha: random(0.12, 0.48)
  }));

  function setText(element, text) {
    if (element && element.textContent !== text) element.textContent = text;
  }

  function announce(text) {
    setText(ui.announce, text);
  }

  function distanceSquared(a, b) {
    const dx = Math.min(Math.abs(a.x - b.x), WIDTH - Math.abs(a.x - b.x));
    const dy = Math.min(Math.abs(a.y - b.y), HEIGHT - Math.abs(a.y - b.y));
    return dx * dx + dy * dy;
  }

  function collides(a, b, radius) {
    return distanceSquared(a, b) < radius * radius;
  }

  function move(body, dt) {
    body.x = wrap(body.x + body.vx * dt, WIDTH);
    body.y = wrap(body.y + body.vy * dt, HEIGHT);
  }

  function unlockAudio() {
    if (!soundEnabled) return;
    try {
      const AudioClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioClass) return;
      if (!audioContext) audioContext = new AudioClass();
      if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
    } catch (_) { /* Audio is optional. */ }
  }

  // Short, original synthesized sound effects; no music or downloaded audio.
  function sound(kind) {
    if (!soundEnabled || !audioContext || audioContext.state !== 'running') return;
    try {
      const now = audioContext.currentTime;
      const gain = audioContext.createGain();
      gain.connect(audioContext.destination);
      const noise = kind === 'explode' || kind === 'thrust';
      const duration = kind === 'explode' ? 0.34 : kind === 'warp' ? 0.3 : 0.085;
      let source;
      if (noise) {
        const buffer = audioContext.createBuffer(1, Math.ceil(audioContext.sampleRate * duration), audioContext.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
        source = audioContext.createBufferSource();
        source.buffer = buffer;
        const filter = audioContext.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = kind === 'thrust' ? 220 : 700;
        source.connect(filter);
        filter.connect(gain);
      } else {
        source = audioContext.createOscillator();
        source.type = kind === 'shoot' ? 'triangle' : 'sine';
        source.frequency.setValueAtTime(kind === 'shoot' ? 1200 : kind === 'warp' ? 130 : 660, now);
        source.frequency.exponentialRampToValueAtTime(kind === 'warp' ? 1700 : 100, now + duration);
        source.connect(gain);
      }
      gain.gain.setValueAtTime(kind === 'thrust' ? 0.045 : kind === 'explode' ? 0.13 : 0.055, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
      source.start(now);
      source.stop(now + duration);
      source.onended = () => gain.disconnect();
    } catch (_) { /* Do not let unavailable audio interrupt the game. */ }
  }

  function toggleSound() {
    soundEnabled = !soundEnabled;
    if (soundEnabled) unlockAudio();
    setText(ui.sound, soundEnabled ? 'Sound on' : 'Sound off');
    ui.sound?.setAttribute('aria-pressed', String(soundEnabled));
  }

  function makeAsteroid(size, x, y, inheritedVelocity) {
    const radius = [0, 15, 29, 52][size];
    const angle = random(0, TAU);
    const speed = random(24, 42) + (3 - size) * 23 + Math.min(wave, 15) * 3;
    return {
      x, y, size, radius, angle: random(0, TAU), spin: random(-0.45, 0.45),
      vx: Math.cos(angle) * speed + (inheritedVelocity?.vx || 0) * 0.3,
      vy: Math.sin(angle) * speed + (inheritedVelocity?.vy || 0) * 0.3,
      vertices: Array.from({ length: 11 }, () => random(0.72, 1.13))
    };
  }

  function makeAttractField() {
    asteroids = Array.from({ length: 8 }, (_, i) => {
      const rock = makeAsteroid(i % 3 + 1, random(0, WIDTH), random(0, HEIGHT));
      rock.vx *= 0.5;
      rock.vy *= 0.5;
      return rock;
    });
  }

  function spawnWave() {
    wave++;
    const count = Math.min(4 + (wave - 1) * 2, 10);
    asteroids = [];
    for (let i = 0; i < count; i++) {
      let x = 0;
      let y = 0;
      for (let attempt = 0; attempt < 30; attempt++) {
        const horizontal = Math.random() < 0.5;
        x = horizontal ? random(0, WIDTH) : (Math.random() < 0.5 ? 0 : WIDTH - 1);
        y = horizontal ? (Math.random() < 0.5 ? 0 : HEIGHT - 1) : random(0, HEIGHT);
        if (!ship || !collides({ x, y }, ship, 180)) break;
      }
      asteroids.push(makeAsteroid(3, x, y));
    }
    waveTimer = 0;
    saucerTimer = random(14, 22);
    announce(`Wave ${wave}. ${count} asteroids incoming.`);
  }

  function spawnShip() {
    // Pick the safest of the center and random positions, then grant a short shield.
    let position = { x: WIDTH / 2, y: HEIGHT / 2 };
    let clearance = -Infinity;
    const hazards = [...asteroids, ...enemyBullets, ...(saucer ? [saucer] : [])];
    for (let i = 0; i < 24; i++) {
      const candidate = i === 0 ? position : { x: random(70, WIDTH - 70), y: random(70, HEIGHT - 70) };
      const gap = Math.min(...hazards.map((hazard) => Math.sqrt(distanceSquared(candidate, hazard)) - (hazard.radius || 4)));
      if (gap > clearance) {
        position = candidate;
        clearance = gap;
      }
      if (clearance > 180) break;
    }
    ship = { ...position, vx: 0, vy: 0, angle: -Math.PI / 2, radius: 11, invulnerable: 2.5, thrusting: false };
    respawnTimer = 0;
  }

  function showOverlay(eyebrow, title, description, button) {
    if (ui.overlay) ui.overlay.hidden = false;
    setText(ui.eyebrow, eyebrow);
    setText(ui.title, title);
    setText(ui.description, description);
    setText(ui.start, button);
  }

  function startGame() {
    unlockAudio();
    keys.clear();
    score = 0;
    wave = 0;
    lives = 3;
    nextExtraLife = 10000;
    bullets = [];
    enemyBullets = [];
    particles = [];
    asteroids = [];
    saucer = null;
    ship = null;
    warpCooldown = 0;
    fireCooldown = 0;
    waveTimer = 0;
    respawnTimer = 0;
    shake = 0;
    mode = 'playing';
    spawnShip();
    spawnWave();
    if (ui.overlay) ui.overlay.hidden = true;
    if (ui.pause) ui.pause.disabled = false;
    setText(ui.pause, 'Pause');
    canvas.focus({ preventScroll: true });
    ($('game-shell') || canvas).scrollIntoView?.({ block: 'center', behavior: 'instant' });
    updateHUD();
  }

  function pauseGame() {
    if (mode !== 'playing') return;
    mode = 'paused';
    keys.clear();
    if (ship) ship.thrusting = false;
    showOverlay('TAKE A BREATHER', 'Flight paused.', 'Your field is right where you left it. Press P or Enter to return.', 'Resume flight');
    setText(ui.pause, 'Resume');
    announce('Game paused.');
    updateHUD();
  }

  function resumeGame() {
    if (mode !== 'paused') return;
    unlockAudio();
    mode = 'playing';
    keys.clear();
    if (ui.overlay) ui.overlay.hidden = true;
    setText(ui.pause, 'Pause');
    canvas.focus({ preventScroll: true });
    ($('game-shell') || canvas).scrollIntoView?.({ block: 'center', behavior: 'instant' });
    announce('Flight resumed.');
    updateHUD();
  }

  function saveBest() {
    try { localStorage.setItem(STORAGE_KEY, String(best)); } catch (_) { /* Session score remains available. */ }
  }

  function addScore(points) {
    score += points;
    if (score > best) {
      best = score;
      saveBest();
    }
    while (score >= nextExtraLife) {
      lives++;
      nextExtraLife += 10000;
      announce('Extra ship awarded.');
      sound('bonus');
    }
  }

  function burst(x, y, amount, color = WHITE, power = 1) {
    const count = reducedMotion.matches ? Math.ceil(amount / 3) : amount;
    for (let i = 0; i < count; i++) {
      const angle = random(0, TAU);
      const speed = random(20, 130) * power;
      const ttl = random(0.25, 0.75);
      particles.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, ttl, maxTtl: ttl, color });
    }
    if (particles.length > 360) particles.splice(0, particles.length - 360);
  }

  function breakAsteroid(index, awardPoints) {
    const rock = asteroids[index];
    asteroids.splice(index, 1);
    if (awardPoints) addScore([0, 100, 50, 20][rock.size]);
    if (rock.size > 1) {
      for (let i = 0; i < 2; i++) {
        const child = makeAsteroid(rock.size - 1, wrap(rock.x + random(-8, 8), WIDTH), wrap(rock.y + random(-8, 8), HEIGHT), rock);
        asteroids.push(child);
      }
    }
    burst(rock.x, rock.y, rock.size * 7);
    sound('explode');
    shake = Math.max(shake, rock.size * 0.7);
  }

  function destroyShip() {
    if (!ship || ship.invulnerable > 0 || mode !== 'playing') return;
    burst(ship.x, ship.y, 40, ORANGE, 1.6);
    sound('explode');
    shake = 6;
    ship = null;
    lives--;
    keys.clear();
    if (lives <= 0) {
      mode = 'gameover';
      saveBest();
      if (ui.pause) ui.pause.disabled = true;
      showOverlay('SIGNAL LOST', 'One more flight?', `Final score ${score.toLocaleString()}. You reached wave ${wave}. The field is waiting.`, 'Play again');
      announce(`Game over. Score ${score}. Wave ${wave}. Press Enter to play again.`);
    } else {
      respawnTimer = 1.35;
      announce(`Ship lost. ${lives} ${lives === 1 ? 'ship' : 'ships'} remaining.`);
    }
  }

  function fire() {
    if (!ship || fireCooldown > 0 || bullets.length >= 4) return;
    const dx = Math.cos(ship.angle);
    const dy = Math.sin(ship.angle);
    bullets.push({ x: wrap(ship.x + dx * 19, WIDTH), y: wrap(ship.y + dy * 19, HEIGHT), vx: dx * 560 + ship.vx * 0.65, vy: dy * 560 + ship.vy * 0.65, ttl: 0.95 });
    fireCooldown = 0.14;
    sound('shoot');
  }

  function hyperspace() {
    if (mode !== 'playing' || !ship || warpCooldown > 0) return;
    burst(ship.x, ship.y, 24, ORANGE);
    ship.x = random(20, WIDTH - 20);
    ship.y = random(20, HEIGHT - 20);
    ship.vx *= 0.25;
    ship.vy *= 0.25;
    // Random destination is deliberately risky; a warp does not grant a shield.
    ship.invulnerable = 0;
    warpCooldown = 4;
    burst(ship.x, ship.y, 24, ORANGE);
    sound('warp');
  }

  function spawnSaucer() {
    const small = Math.random() < Math.min(0.2 + wave * 0.1 + score / 50000, 0.85);
    const direction = Math.random() < 0.5 ? 1 : -1;
    saucer = {
      x: direction > 0 ? 0 : WIDTH - 1, y: random(80, HEIGHT - 80),
      vx: direction * (80 + Math.min(wave, 12) * 3), vy: random(-30, 30),
      radius: small ? 14 : 24, small, ttl: 12, shootTimer: 1.1, turnTimer: 1.6
    };
  }

  function updateSaucer(dt) {
    saucerTimer -= dt;
    if (!saucer && saucerTimer <= 0) spawnSaucer();
    if (!saucer) return;
    const target = saucer;
    move(target, dt);
    target.ttl -= dt;
    target.turnTimer -= dt;
    target.shootTimer -= dt;
    if (target.turnTimer <= 0) {
      target.vy = random(-55, 55);
      target.turnTimer = random(1, 2.5);
    }
    if (target.shootTimer <= 0 && ship) {
      let angle = random(0, TAU);
      if (target.small) {
        let dx = ship.x - target.x;
        let dy = ship.y - target.y;
        if (Math.abs(dx) > WIDTH / 2) dx -= Math.sign(dx) * WIDTH;
        if (Math.abs(dy) > HEIGHT / 2) dy -= Math.sign(dy) * HEIGHT;
        angle = Math.atan2(dy, dx) + random(-0.17, 0.17);
      }
      enemyBullets.push({ x: target.x, y: target.y, vx: Math.cos(angle) * 280, vy: Math.sin(angle) * 280, ttl: 2.3 });
      target.shootTimer = target.small ? 0.85 : 1.3;
    }
    if (target.ttl <= 0) removeSaucer(false);
  }

  function removeSaucer(shot) {
    if (!saucer) return;
    if (shot) {
      addScore(saucer.small ? 1000 : 200);
      burst(saucer.x, saucer.y, 25, ORANGE);
      sound('explode');
    }
    saucer = null;
    saucerTimer = random(10, 18);
  }

  function updateParticles(dt) {
    for (const particle of particles) {
      move(particle, dt);
      particle.ttl -= dt;
      particle.vx *= 1 - dt * 1.2;
      particle.vy *= 1 - dt * 1.2;
    }
    particles = particles.filter((particle) => particle.ttl > 0);
  }

  function update(dt) {
    if (mode === 'paused') return;
    elapsed += dt;
    updateParticles(dt);
    shake = Math.max(0, shake - dt * 16);
    if (mode !== 'playing') {
      for (const rock of asteroids) {
        move(rock, dt);
        rock.angle += rock.spin * dt;
      }
      return;
    }
    fireCooldown = Math.max(0, fireCooldown - dt);
    warpCooldown = Math.max(0, warpCooldown - dt);
    if (!ship && respawnTimer > 0) {
      respawnTimer -= dt;
      if (respawnTimer <= 0) spawnShip();
    }
    if (ship) {
      ship.invulnerable = Math.max(0, ship.invulnerable - dt);
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      ship.angle += ((right ? 1 : 0) - (left ? 1 : 0)) * 4.3 * dt;
      ship.thrusting = keys.has('ArrowUp') || keys.has('KeyW');
      if (ship.thrusting) {
        ship.vx += Math.cos(ship.angle) * 240 * dt;
        ship.vy += Math.sin(ship.angle) * 240 * dt;
        if (elapsed - lastThrustSound > 0.075) {
          sound('thrust');
          lastThrustSound = elapsed;
        }
      }
      const speed = Math.hypot(ship.vx, ship.vy);
      if (speed > 340) {
        ship.vx *= 340 / speed;
        ship.vy *= 340 / speed;
      }
      // Momentum persists until the pilot counter-thrusts.
      move(ship, dt);
      if (keys.has('Space')) fire();
    }
    for (const rock of asteroids) {
      move(rock, dt);
      rock.angle += rock.spin * dt;
    }
    updateSaucer(dt);
    for (const bullet of [...bullets, ...enemyBullets]) {
      move(bullet, dt);
      bullet.ttl -= dt;
    }
    bullets = bullets.filter((bullet) => bullet.ttl > 0);
    enemyBullets = enemyBullets.filter((bullet) => bullet.ttl > 0);
    for (let i = bullets.length - 1; i >= 0; i--) {
      const bullet = bullets[i];
      const hit = asteroids.findIndex((rock) => collides(bullet, rock, rock.radius * 0.86 + 2));
      if (hit >= 0) {
        bullets.splice(i, 1);
        breakAsteroid(hit, true);
      } else if (saucer && collides(bullet, saucer, saucer.radius + 2)) {
        bullets.splice(i, 1);
        removeSaucer(true);
      }
    }
    for (let i = enemyBullets.length - 1; i >= 0; i--) {
      const bullet = enemyBullets[i];
      if (ship && ship.invulnerable <= 0 && collides(bullet, ship, ship.radius + 2)) {
        enemyBullets.splice(i, 1);
        destroyShip();
      } else {
        const hit = asteroids.findIndex((rock) => collides(bullet, rock, rock.radius * 0.86 + 2));
        if (hit >= 0) {
          enemyBullets.splice(i, 1);
          breakAsteroid(hit, false);
        }
      }
    }
    if (ship && ship.invulnerable <= 0) {
      const hit = asteroids.findIndex((rock) => collides(ship, rock, rock.radius * 0.82 + ship.radius));
      if (hit >= 0) {
        breakAsteroid(hit, false);
        destroyShip();
      } else if (saucer && collides(ship, saucer, ship.radius + saucer.radius)) {
        burst(saucer.x, saucer.y, 20, ORANGE);
        removeSaucer(false);
        destroyShip();
      }
    }
    if (mode === 'playing' && asteroids.length === 0) {
      if (waveTimer === 0) waveTimer = 2;
      waveTimer -= dt;
      if (waveTimer <= 0) spawnWave();
    }
  }

  function updateHUD() {
    const status = mode === 'ready' ? 'STANDBY' : mode === 'paused' ? 'PAUSED' : mode === 'gameover' ? 'GAME OVER' : !ship ? 'SHIP LOST' : waveTimer > 0 ? 'FIELD CLEAR' : 'IN FLIGHT';
    const warpText = warpCooldown > 0 ? `${warpCooldown.toFixed(1)}s` : 'READY';
    const signature = `${score}|${best}|${wave}|${lives}|${status}|${warpText}`;
    if (signature === hudCache) return;
    hudCache = signature;
    setText(ui.score, String(score).padStart(6, '0'));
    setText(ui.best, String(best).padStart(6, '0'));
    setText(ui.wave, String(Math.max(1, wave)).padStart(2, '0'));
    setText(ui.lives, String(lives).padStart(2, '0'));
    setText(ui.status, status);
    setText(ui.warp, warpText);
  }

  function wrappedDraw(body, radius, draw) {
    const xs = [0];
    const ys = [0];
    if (body.x < radius) xs.push(WIDTH);
    else if (body.x > WIDTH - radius) xs.push(-WIDTH);
    if (body.y < radius) ys.push(HEIGHT);
    else if (body.y > HEIGHT - radius) ys.push(-HEIGHT);
    for (const x of xs) for (const y of ys) {
      ctx.save();
      ctx.translate(body.x + x, body.y + y);
      draw();
      ctx.restore();
    }
  }

  function drawRock(rock) {
    wrappedDraw(rock, rock.radius * 1.2, () => {
      ctx.rotate(rock.angle);
      ctx.strokeStyle = mode === 'ready' ? '#777e7a' : '#b8beb4';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      rock.vertices.forEach((length, i) => {
        const angle = i / rock.vertices.length * TAU;
        const x = Math.cos(angle) * rock.radius * length;
        const y = Math.sin(angle) * rock.radius * length;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.closePath();
      ctx.stroke();
    });
  }

  function drawShip() {
    if (!ship) return;
    if (ship.invulnerable > 0 && Math.floor(elapsed * 9) % 2 === 0) ctx.globalAlpha = 0.35;
    wrappedDraw(ship, 27, () => {
      ctx.rotate(ship.angle);
      ctx.strokeStyle = ORANGE;
      ctx.lineWidth = 1.8;
      ctx.shadowBlur = 10;
      ctx.shadowColor = '#ff784f55';
      ctx.beginPath();
      ctx.moveTo(18, 0);
      ctx.lineTo(-12, -11);
      ctx.lineTo(-7, 0);
      ctx.lineTo(-12, 11);
      ctx.closePath();
      ctx.stroke();
      if (ship.thrusting && mode === 'playing') {
        ctx.strokeStyle = '#ffd4a0';
        ctx.beginPath();
        ctx.moveTo(-11, -5);
        ctx.lineTo(-20 - Math.sin(elapsed * 65) * 5, 0);
        ctx.lineTo(-11, 5);
        ctx.stroke();
      }
      ctx.shadowBlur = 0;
    });
    ctx.globalAlpha = 1;
  }

  function drawSaucer() {
    if (!saucer) return;
    wrappedDraw(saucer, saucer.radius, () => {
      const r = saucer.radius;
      ctx.strokeStyle = ORANGE;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(-r, 0); ctx.lineTo(-r * 0.45, -r * 0.3);
      ctx.lineTo(-r * 0.25, -r * 0.65); ctx.lineTo(r * 0.25, -r * 0.65);
      ctx.lineTo(r * 0.45, -r * 0.3); ctx.lineTo(r, 0);
      ctx.lineTo(r * 0.55, r * 0.35); ctx.lineTo(-r * 0.55, r * 0.35);
      ctx.closePath(); ctx.moveTo(-r, 0); ctx.lineTo(r, 0);
      ctx.moveTo(-r * 0.45, -r * 0.3); ctx.lineTo(r * 0.45, -r * 0.3);
      ctx.stroke();
    });
  }

  function draw() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#090d0b';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const scale = Math.min(canvas.width / WIDTH, canvas.height / HEIGHT);
    const offsetX = (canvas.width - WIDTH * scale) / 2;
    const offsetY = (canvas.height - HEIGHT * scale) / 2;
    ctx.setTransform(scale, 0, 0, scale, offsetX, offsetY);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, WIDTH, HEIGHT);
    ctx.clip();
    ctx.fillStyle = '#0b100e';
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    // Make the wrapping edges visible when the viewport needs letterboxing.
    ctx.strokeStyle = '#26312a';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, WIDTH - 1, HEIGHT - 1);
    for (const star of stars) {
      ctx.fillStyle = `rgba(202, 215, 201, ${star.alpha})`;
      ctx.fillRect(star.x, star.y, star.size, star.size);
    }
    // Faint navigation ticks anchor the otherwise open playing field.
    ctx.strokeStyle = '#26312a';
    ctx.lineWidth = 1;
    for (const x of [WIDTH / 2]) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 9);
      ctx.moveTo(x, HEIGHT); ctx.lineTo(x, HEIGHT - 9); ctx.stroke();
    }
    ctx.save();
    if (shake > 0 && !reducedMotion.matches && mode === 'playing') ctx.translate(random(-shake, shake), random(-shake, shake));
    asteroids.forEach(drawRock);
    drawSaucer();
    drawShip();
    for (const bullet of bullets) {
      ctx.fillStyle = WHITE;
      ctx.beginPath(); ctx.arc(bullet.x, bullet.y, 2, 0, TAU); ctx.fill();
    }
    for (const bullet of enemyBullets) {
      ctx.fillStyle = ORANGE;
      ctx.beginPath(); ctx.arc(bullet.x, bullet.y, 2.4, 0, TAU); ctx.fill();
    }
    for (const particle of particles) {
      ctx.globalAlpha = particle.ttl / particle.maxTtl;
      ctx.strokeStyle = particle.color;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(particle.x, particle.y);
      ctx.lineTo(particle.x - particle.vx * 0.025, particle.y - particle.vy * 0.025);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.restore();
    if (mode === 'playing' && waveTimer > 0) {
      ctx.textAlign = 'center';
      ctx.fillStyle = WHITE;
      ctx.font = '500 17px monospace';
      ctx.fillText('FIELD CLEAR', WIDTH / 2, HEIGHT / 2 - 24);
      ctx.fillStyle = '#93a28e';
      ctx.font = '12px monospace';
      ctx.fillText(`WAVE ${String(wave + 1).padStart(2, '0')} APPROACHING`, WIDTH / 2, HEIGHT / 2 + 4);
    }
    ctx.restore();
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
    draw();
  }

  function frame(timestamp) {
    const delta = lastFrame ? Math.min((timestamp - lastFrame) / 1000, 0.1) : 0;
    lastFrame = timestamp;
    accumulator += delta;
    while (accumulator >= STEP) {
      update(STEP);
      accumulator -= STEP;
    }
    draw();
    updateHUD();
    requestAnimationFrame(frame);
  }

  const movementCodes = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'KeyA', 'KeyD', 'KeyW', 'Space', 'ShiftLeft', 'ShiftRight', 'KeyX']);
  window.addEventListener('keydown', (event) => {
    const target = event.target;
    if (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName || '')) return;
    // Let native buttons and links handle their own keyboard activation once.
    if ((event.code === 'Enter' || event.code === 'Space') && target?.closest?.('button, a, summary')) return;
    if (movementCodes.has(event.code) && mode === 'playing') {
      event.preventDefault();
      keys.add(event.code);
      unlockAudio();
      if (!event.repeat && ['ShiftLeft', 'ShiftRight', 'KeyX'].includes(event.code)) hyperspace();
      return;
    }
    if (event.repeat) return;
    if (event.code === 'Enter') {
      event.preventDefault();
      if (mode === 'ready' || mode === 'gameover') startGame();
      else if (mode === 'paused') resumeGame();
    } else if (event.code === 'KeyP' || event.code === 'Escape') {
      if (mode === 'playing') { event.preventDefault(); pauseGame(); }
      else if (mode === 'paused') { event.preventDefault(); resumeGame(); }
    } else if (event.code === 'KeyM') {
      event.preventDefault();
      toggleSound();
    }
  });
  window.addEventListener('keyup', (event) => keys.delete(event.code));
  window.addEventListener('blur', () => { keys.clear(); pauseGame(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { keys.clear(); pauseGame(); }
  });
  ui.start?.addEventListener('click', () => mode === 'paused' ? resumeGame() : startGame());
  ui.pause?.addEventListener('click', () => mode === 'paused' ? resumeGame() : pauseGame());
  ui.sound?.addEventListener('click', (event) => {
    toggleSound();
    if (event.detail > 0 && mode === 'playing') canvas.focus({ preventScroll: true });
  });
  ui.fullscreen?.addEventListener('click', async (event) => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else {
        const container = $('game-shell') || canvas.parentElement;
        if (container.requestFullscreen) await container.requestFullscreen();
        else announce('Fullscreen is not available in this browser.');
      }
    } catch (_) { announce('Fullscreen could not be started in this browser.'); }
    if (event.detail > 0 && mode === 'playing') canvas.focus({ preventScroll: true });
  });
  document.addEventListener('fullscreenchange', () => {
    setText(ui.fullscreen, document.fullscreenElement ? 'Exit fullscreen' : 'Fullscreen');
    resize();
  });
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(resize).observe(canvas);
  else window.addEventListener('resize', resize);

  if (ui.pause) ui.pause.disabled = true;
  ui.sound?.setAttribute('aria-pressed', 'true');
  setText(ui.sound, 'Sound on');
  makeAttractField();
  updateHUD();
  resize();
  requestAnimationFrame(frame);
})();

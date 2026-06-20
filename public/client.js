// public/client.js
// ===================================================================
// Ludo Online — client logic.
// Handles: screen routing, socket events, canvas board rendering,
// token/dice animations, audio (Web Audio API), input, mobile, PWA.
// The server is authoritative; this client only sends roll-dice &
// move-token requests and renders the state it receives.
// ===================================================================
(function () {
  "use strict";

  // ---------------------------------------------------------------
  // Constants & state
  // ---------------------------------------------------------------
  const B = window.LudoBoard;
  const COLOR_HEX = {
    red: "#e74c3c", blue: "#3498db", green: "#2ecc71", yellow: "#f1c40f",
    purple: "#9b59b6", white: "#ffffff",
  };
  const COLOR_DARK = { red: "#b03a2e", blue: "#21618c", green: "#1e8449", yellow: "#b7950b" };
  const DICE_GLYPHS = ["⚀", "⚁", "⚂", "⚃", "⚄", "⚅"];

  const State = {
    socket: null,
    roomCode: null,
    playerId: null,
    myColor: null,
    myName: "",
    isHost: false,
    isSpectator: false,
    lobby: null,        // lobby payload
    game: null,         // game-state payload
    diceValue: null,    // last dice value shown
    diceHistory: [],
    chatLog: [],
    settings: { sound: true, music: false },
    sound: null,
    stats: null,
    // animation
    anim: null,         // {type, ...}
    tokenAnim: null,    // moving token animation
    captureAnim: null,
    pendingState: null,
    lastRenderedState: null,
    turnEndsAt: 0,
  };

  // ---------------------------------------------------------------
  // DOM helpers
  // ---------------------------------------------------------------
  const $ = function (id) { return document.getElementById(id); };
  const $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  function showScreen(id) {
    $$(".screen").forEach(function (s) { s.classList.remove("active"); });
    const el = $(id);
    if (el) el.classList.add("active");
    window.scrollTo(0, 0);
  }

  function toast(msg, type) {
    const c = $("toastContainer");
    const t = document.createElement("div");
    t.className = "toast" + (type ? " " + type : "");
    t.textContent = msg;
    c.appendChild(t);
    setTimeout(function () {
      t.style.transition = "opacity .4s";
      t.style.opacity = "0";
      setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 400);
    }, 2600);
  }

  // ---------------------------------------------------------------
  // LocalStorage session & stats
  // ---------------------------------------------------------------
  const LS_SESSION = "ludo_session";
  const LS_STATS = "ludo_stats";
  const LS_SETTINGS = "ludo_settings";

  function loadSession() {
    try { return JSON.parse(localStorage.getItem(LS_SESSION) || "null"); } catch (e) { return null; }
  }
  function saveSession(s) {
    if (s) localStorage.setItem(LS_SESSION, JSON.stringify(s));
    else localStorage.removeItem(LS_SESSION);
  }
  function loadStats() {
    try { return JSON.parse(localStorage.getItem(LS_STATS) || "null") || defaultStats(); } catch (e) { return defaultStats(); }
  }
  function saveStats(s) { localStorage.setItem(LS_STATS, JSON.stringify(s)); }
  function defaultStats() {
    return { gamesPlayed: 0, wins: 0, captures: 0, totalMoves: 0, bestRank: 0 };
  }
  function loadSettings() {
    try {
      const s = JSON.parse(localStorage.getItem(LS_SETTINGS) || "null");
      if (s) return { sound: s.sound !== false, music: s.music === true };
    } catch (e) {}
    return { sound: true, music: false };
  }
  function saveSettings() { localStorage.setItem(LS_SETTINGS, JSON.stringify(State.settings)); }

  State.settings = loadSettings();

  // ---------------------------------------------------------------
  // AUDIO (Web Audio API, graceful)
  // ---------------------------------------------------------------
  const Audio = (function () {
    let ctx = null;
    let musicNodes = null;

    function ensure() {
      if (ctx) return ctx;
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        ctx = new AC();
        return ctx;
      } catch (e) { return null; }
    }
    function tone(freq, dur, type, gain, when) {
      const c = ensure(); if (!c) return;
      try {
        if (c.state === "suspended") c.resume();
        const o = c.createOscillator();
        const g = c.createGain();
        o.type = type || "sine";
        o.frequency.value = freq;
        const t0 = (when || 0) + c.currentTime;
        g.gain.setValueAtTime(0, t0);
        g.gain.linearRampToValueAtTime(gain || 0.15, t0 + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        o.connect(g); g.connect(c.destination);
        o.start(t0); o.stop(t0 + dur + 0.02);
      } catch (e) {}
    }
    function noise(dur, gain) {
      const c = ensure(); if (!c) return;
      try {
        if (c.state === "suspended") c.resume();
        const buf = c.createBuffer(1, c.sampleRate * dur, c.sampleRate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
        const src = c.createBufferSource(); src.buffer = buf;
        const g = c.createGain(); g.gain.value = gain || 0.15;
        const f = c.createBiquadFilter(); f.type = "highpass"; f.frequency.value = 600;
        src.connect(f); f.connect(g); g.connect(c.destination);
        src.start();
      } catch (e) {}
    }
    return {
      dice: function () { if (!State.settings.sound) return; noise(0.18, 0.18); tone(220, 0.08, "square", 0.08); },
      move: function () { if (!State.settings.sound) return; tone(540, 0.06, "triangle", 0.12); },
      capture: function () { if (!State.settings.sound) return; noise(0.22, 0.2); tone(160, 0.18, "sawtooth", 0.12); },
      win: function () {
        if (!State.settings.sound) return;
        [523, 659, 784, 1047].forEach(function (f, i) { tone(f, 0.3, "triangle", 0.16, i * 0.13); });
      },
      click: function () { if (!State.settings.sound) return; tone(700, 0.04, "square", 0.06); },
      invalid: function () { if (!State.settings.sound) return; tone(180, 0.12, "sawtooth", 0.1); },
      toggleMusic: function () {
        const c = ensure(); if (!c) return;
        if (musicNodes) { try { musicNodes.stop(); } catch (e) {} musicNodes = null; }
        if (State.settings.music) {
          try {
            const o1 = c.createOscillator(); const o2 = c.createOscillator();
            const g = c.createGain(); g.gain.value = 0.04;
            o1.type = "sine"; o2.type = "triangle";
            o1.frequency.value = 220; o2.frequency.value = 277;
            o1.connect(g); o2.connect(g); g.connect(c.destination);
            o1.start(); o2.start();
            musicNodes = { stop: function () { try { o1.stop(); o2.stop(); } catch (e) {} } };
            // gentle melody loop
            let step = 0;
            const seq = [220, 247, 277, 330, 277, 247];
            musicNodes.interval = setInterval(function () {
              o1.frequency.setValueAtTime(seq[step % seq.length], c.currentTime);
              step++;
            }, 600);
          } catch (e) {}
        }
      },
      unlock: function () { const c = ensure(); if (c && c.state === "suspended") c.resume(); }
    };
  })();

  // ===============================================================
  // CANVAS RENDERING
  // ===============================================================
  const canvas = $("board");
  const ctx = canvas.getContext("2d");
  let dpr = window.devicePixelRatio || 1;

  function setupCanvas() {
    dpr = window.devicePixelRatio || 1;
    // internal resolution stays at 600 for crisp logic; CSS scales responsively
    canvas.width = B.SIZE * dpr;
    canvas.height = B.SIZE * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function roundRect(x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawBoardBackground() {
    // outer board
    ctx.fillStyle = "#1a1a2e";
    roundRect(0, 0, B.SIZE, B.SIZE, 18);
    ctx.fill();

    // grid lines (subtle)
    ctx.strokeStyle = "rgba(255,255,255,0.04)";
    ctx.lineWidth = 1;
    for (let i = 0; i <= B.GRID; i++) {
      const p = B.PADDING + i * B.CELL;
      ctx.beginPath(); ctx.moveTo(B.PADDING, p); ctx.lineTo(B.SIZE - B.PADDING, p); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(p, B.PADDING); ctx.lineTo(p, B.SIZE - B.PADDING); ctx.stroke();
    }
  }

  function drawBases() {
    B.COLORS.forEach(function (color) {
      const b = B.BASE_BOUNDS[color];
      const x = B.PADDING + b[1] * B.CELL;
      const y = B.PADDING + b[0] * B.CELL;
      const w = (b[3] - b[1] + 1) * B.CELL;
      const h = (b[2] - b[0] + 1) * B.CELL;
      const theme = B.COLOR_THEME[color];

      // base square
      const grad = ctx.createLinearGradient(x, y, x + w, y + h);
      grad.addColorStop(0, theme.light);
      grad.addColorStop(1, theme.dark);
      ctx.fillStyle = grad;
      roundRect(x + 4, y + 4, w - 8, h - 8, 16);
      ctx.fill();

      // inner white frame
      ctx.strokeStyle = "rgba(255,255,255,0.7)";
      ctx.lineWidth = 2;
      roundRect(x + 14, y + 14, w - 28, h - 28, 12);
      ctx.stroke();

      // token slots (empty circles)
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      B.BASE_SLOTS[color].forEach(function (slot) {
        const p = B.gridToPixel(slot[0], slot[1]);
        ctx.beginPath();
        ctx.arc(p.x, p.y, 13, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = theme.dark;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      });

      // color label
      ctx.fillStyle = "rgba(255,255,255,0.9)";
      ctx.font = "bold 11px Segoe UI";
      ctx.textAlign = "center";
      const labelPos = { red: { x: x + w / 2, y: y + h - 8 }, blue: { x: x + w / 2, y: y + h - 8 },
        green: { x: x + w / 2, y: y + 14 }, yellow: { x: x + w / 2, y: y + 14 } };
      ctx.fillText(color.toUpperCase(), labelPos[color].x, labelPos[color].y);
    });
  }

  function drawMainTrack() {
    // Draw every main-track cell
    B.MAIN_TRACK.forEach(function (rc, idx) {
      drawCell(rc[0], rc[1], idx);
    });
  }

  function drawCell(row, col, trackIdx) {
    const x = B.PADDING + col * B.CELL;
    const y = B.PADDING + row * B.CELL;
    const s = B.CELL;

    // Determine if this is a start cell or home-entry cell -> colored
    let fill = "#f5f0e6";
    let isStart = false;
    let startColor = null;
    B.COLORS.forEach(function (c) {
      if (B.START_INDEX[c] === trackIdx) { isStart = true; startColor = c; }
    });
    if (isStart) fill = B.COLOR_THEME[startColor].main;

    const isSafe = B.SAFE_CELLS.indexOf(trackIdx) !== -1;
    if (isSafe && !isStart) fill = "#ffe9a8";

    ctx.fillStyle = fill;
    roundRect(x + 1, y + 1, s - 2, s - 2, 5);
    ctx.fill();
    ctx.strokeStyle = "rgba(0,0,0,0.25)";
    ctx.lineWidth = 1;
    ctx.stroke();

    // safe star
    if (isSafe) {
      ctx.fillStyle = "rgba(0,0,0,0.55)";
      ctx.font = "bold 18px Segoe UI";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("★", x + s / 2, y + s / 2 + 1);
    }
  }

  function drawHomeStretches() {
    B.COLORS.forEach(function (color) {
      const theme = B.COLOR_THEME[color];
      B.HOME_STRETCH[color].forEach(function (rc) {
        const x = B.PADDING + rc[1] * B.CELL;
        const y = B.PADDING + rc[0] * B.CELL;
        const s = B.CELL;
        const grad = ctx.createLinearGradient(x, y, x + s, y + s);
        grad.addColorStop(0, theme.light);
        grad.addColorStop(1, theme.main);
        ctx.fillStyle = grad;
        roundRect(x + 1, y + 1, s - 2, s - 2, 5);
        ctx.fill();
        ctx.strokeStyle = "rgba(0,0,0,0.2)";
        ctx.lineWidth = 1;
        ctx.stroke();
        // arrow toward center
        ctx.fillStyle = "rgba(255,255,255,0.5)";
        ctx.font = "bold 14px Segoe UI";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
      });
    });
  }

  function drawCenter() {
    const c = B.gridToPixel(7, 7);
    const r = B.CELL * 1.5;
    // 4 triangles
    const points = [
      { color: "red", p1: [c.x - r, c.y - r], p2: [c.x, c.y], p3: [c.x + r, c.y - r] },     // top (red arrives from top? actually red home is col7 from top)
      { color: "blue", p1: [c.x - r, c.y - r], p2: [c.x, c.y], p3: [c.x - r, c.y + r] },    // left
      { color: "green", p1: [c.x - r, c.y + r], p2: [c.x, c.y], p3: [c.x + r, c.y + r] },   // bottom
      { color: "yellow", p1: [c.x + r, c.y - r], p2: [c.x, c.y], p3: [c.x + r, c.y + r] },  // right
    ];
    points.forEach(function (t) {
      ctx.fillStyle = B.COLOR_THEME[t.color].main;
      ctx.beginPath();
      ctx.moveTo(t.p1[0], t.p1[1]);
      ctx.lineTo(t.p2[0], t.p2[1]);
      ctx.lineTo(t.p3[0], t.p3[1]);
      ctx.closePath();
      ctx.fill();
    });
    // center circle
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    ctx.beginPath(); ctx.arc(c.x, c.y, 10, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "#8e44ad"; ctx.lineWidth = 2; ctx.stroke();
  }

  // Compute stack offset for tokens on the same cell
  function computeStackOffsets(game) {
    const map = {}; // key "color:pos" -> count, also global cell grouping
    const cellTokens = {}; // globalCellIndex -> [{color, idx}]
    game.players.forEach(function (p) {
      p.tokens.forEach(function (pos, idx) {
        if (pos >= 0 && pos <= 51) {
          const g = B.positionToGlobalCell(p.color, pos);
          if (!cellTokens[g]) cellTokens[g] = [];
          cellTokens[g].push({ color: p.color, idx: idx });
        }
      });
    });
    return cellTokens;
  }

  function drawToken(x, y, color, opts) {
    opts = opts || {};
    const r = opts.radius || 12;
    const theme = B.COLOR_THEME[color];

    // shadow
    ctx.beginPath();
    ctx.arc(x + 1, y + 3, r, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.fill();

    // glow if highlighted
    if (opts.highlight) {
      ctx.save();
      ctx.shadowColor = theme.glow;
      ctx.shadowBlur = 18;
      ctx.beginPath(); ctx.arc(x, y, r + 2, 0, Math.PI * 2);
      ctx.fillStyle = theme.main; ctx.fill();
      ctx.restore();
    }

    // body gradient
    const grad = ctx.createRadialGradient(x - r / 3, y - r / 3, 1, x, y, r);
    grad.addColorStop(0, theme.light);
    grad.addColorStop(1, theme.dark);
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();

    // border
    ctx.strokeStyle = "rgba(0,0,0,0.55)";
    ctx.lineWidth = 2;
    ctx.stroke();

    // inner dot
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    ctx.beginPath(); ctx.arc(x - r / 3, y - r / 3, r / 3.2, 0, Math.PI * 2); ctx.fill();

    if (opts.dim) {
      ctx.fillStyle = "rgba(20,20,40,0.55)";
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }
  }

  function renderTokens(game) {
    if (!game) return;
    const cellTokens = computeStackOffsets(game);
    const counts = {}; // per globalCell running index

    // legal-move highlight set for my tokens
    let highlightSet = {};
    if (State.game && State.game.currentColor === State.myColor && State.game.diceValue != null && !State.isSpectator) {
      const me = game.players.find(function (p) { return p.color === State.myColor; });
      if (me && !me.finished) {
        legalMovesFor(me, State.game.diceValue).forEach(function (i) { highlightSet[i] = true; });
      }
    }

    game.players.forEach(function (p) {
      p.tokens.forEach(function (pos, idx) {
        if (pos === 58) {
          // finished -> draw in finish slot
          const rc = B.FINISH_SLOTS[p.color][idx];
          const px = B.gridToPixel(rc[0], rc[1]);
          drawToken(px.x, px.y, p.color, { radius: 9 });
          return;
        }
        let px;
        if (pos < 0) {
          const rc = B.BASE_SLOTS[p.color][idx];
          px = B.gridToPixel(rc[0], rc[1]);
        } else if (pos <= 51) {
          const g = B.positionToGlobalCell(p.color, pos);
          const stack = cellTokens[g] || [{ color: p.color, idx: idx }];
          const myStackPos = (counts[g] = (counts[g] || 0))++;
          const rc = B.MAIN_TRACK[g];
          const base = B.gridToPixel(rc[0], rc[1]);
          // arrange stacked tokens in a small cluster
          const angle = (myStackPos / Math.max(1, stack.length)) * Math.PI * 2;
          px = { x: base.x + Math.cos(angle) * 5, y: base.y + Math.sin(angle) * 5 };
        } else {
          const rc = B.HOME_STRETCH[p.color][pos - 52];
          px = B.gridToPixel(rc[0], rc[1]);
        }

        // If this token is currently animating, skip (drawn by anim loop)
        if (State.tokenAnim && State.tokenAnim.color === p.color && State.tokenAnim.tokenIndex === idx) {
          return;
        }

        const isMine = (p.color === State.myColor);
        const canHighlight = isMine && highlightSet[idx];
        const dim = (isMine && State.game.diceValue != null && State.game.currentColor === State.myColor && !highlightSet[idx] && !State.isSpectator);
        drawToken(px.x, px.y, p.color, { highlight: canHighlight, dim: dim });
      });
    });
  }

  function render(game) {
    if (!game) return;
    ctx.clearRect(0, 0, B.SIZE, B.SIZE);
    drawBoardBackground();
    drawBases();
    drawMainTrack();
    drawHomeStretches();
    drawCenter();
    renderTokens(game);

    // capture animation overlay
    if (State.captureAnim) {
      const a = State.captureAnim;
      const t = (Date.now() - a.start) / a.dur;
      if (t >= 1) { State.captureAnim = null; }
      else {
        const scale = t < 0.5 ? 1 + t * 2 : (2 - t * 2) * 0.0 + (1 - (t - 0.5) * 2) * 1.5;
        ctx.save();
        ctx.globalAlpha = 1 - t;
        ctx.translate(a.x, a.y);
        ctx.scale(Math.max(0.1, scale), Math.max(0.1, scale));
        drawToken(0, 0, a.color, { radius: 12 });
        ctx.restore();
        requestRedraw();
      }
    }

    // moving token (animated)
    if (State.tokenAnim) {
      const a = State.tokenAnim;
      const t = Math.min(1, (Date.now() - a.start) / a.dur);
      const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; // ease-in-out
      const x = a.fromX + (a.toX - a.fromX) * ease;
      const y = a.fromY + (a.toY - a.fromY) * ease;
      drawToken(x, y, a.color, { radius: 13, highlight: true });
      if (t < 1) { requestRedraw(); }
      else { State.tokenAnim = null; }
    }
  }

  let redrawScheduled = false;
  function requestRedraw() {
    if (redrawScheduled) return;
    redrawScheduled = true;
    requestAnimationFrame(function () {
      redrawScheduled = false;
      render(State.game);
    });
  }

  // ---------------------------------------------------------------
  // Legal moves (client mirror of server logic, for highlighting)
  // ---------------------------------------------------------------
  function legalMovesFor(player, dice) {
    const moves = [];
    for (let i = 0; i < 4; i++) {
      const pos = player.tokens[i];
      if (pos === 58) continue;
      let newPos;
      if (pos === -1) { if (dice === 6) newPos = 0; else continue; }
      else { newPos = pos + dice; if (newPos > 58) continue; }
      let blocked = false;
      for (let j = 0; j < 4; j++) {
        if (j === i) continue;
        if (player.tokens[j] === newPos) { blocked = true; break; }
      }
      if (blocked) continue;
      moves.push(i);
    }
    return moves;
  }

  // ---------------------------------------------------------------
  // Click handling on canvas (move tokens)
  // ---------------------------------------------------------------
  function tokenPixelFor(me, i, pos) {
    let rc;
    if (pos < 0) rc = B.BASE_SLOTS[me.color][i];
    else if (pos <= 51) rc = B.MAIN_TRACK[B.positionToGlobalCell(me.color, pos)];
    else if (pos <= 57) rc = B.HOME_STRETCH[me.color][pos - 52];
    else rc = B.FINISH_SLOTS[me.color][i];
    return B.gridToPixel(rc[0], rc[1]);
  }

  canvas.addEventListener("click", function (e) {
    if (!State.game || State.isSpectator) return;
    if (State.game.currentColor !== State.myColor) return;
    if (State.game.diceValue == null) { toast("Roll the dice first.", "error"); return; }
    const me = State.game.players.find(function (p) { return p.color === State.myColor; });
    if (!me || me.finished) return;
    const legal = legalMovesFor(me, State.game.diceValue);
    if (!legal.length) { toast("No legal moves.", "error"); return; }

    const rect = canvas.getBoundingClientRect();
    const scale = B.SIZE / rect.width;
    const cx = (e.clientX - rect.left) * scale;
    const cy = (e.clientY - rect.top) * scale;

    // find nearest of my tokens among legal ones
    let best = -1, bestDist = 24 * 24;
    legal.forEach(function (i) {
      const px = tokenPixelFor(me, i, me.tokens[i]);
      const dx = cx - px.x, dy = cy - px.y;
      const d = dx * dx + dy * dy;
      if (d < bestDist) { bestDist = d; best = i; }
    });
    if (best >= 0) {
      Audio.click();
      State.socket.emit("move-token", { tokenIndex: best });
    } else {
      Audio.invalid();
      toast("Tap a glowing token.", "error");
    }
  });

  // ===============================================================
  // STATE / UI UPDATES
  // ===============================================================
  function updateGameUI() {
    const g = State.game;
    if (!g) return;

    // Turn indicator
    const cur = g.players.find(function (p) { return p.color === g.currentColor; });
    const ti = $("turnIndicator");
    if (cur) {
      $("turnName").textContent = cur.name + " (" + cur.color + ")";
      $("turnName").style.color = COLOR_HEX[cur.color] || "#fff";
      ti.classList.toggle("active", cur.color === State.myColor);
    } else {
      $("turnName").textContent = "—";
      ti.classList.remove("active");
    }

    // Players panel
    const list = $("gamePlayers");
    list.innerHTML = "";
    g.players.forEach(function (p) {
      const row = document.createElement("div");
      row.className = "gp-row" + (p.color === g.currentColor ? " current" : "");
      row.style.color = COLOR_HEX[p.color] || "#fff";
      const homeCount = p.tokens.filter(function (t) { return t === 58; }).length;
      row.innerHTML =
        '<span class="gp-dot" style="background:' + (COLOR_HEX[p.color] || "#fff") + '"></span>' +
        '<span class="gp-name">' + escapeHtml(p.name) + (p.color === State.myColor ? ' (you)' : '') + '</span>' +
        '<span class="gp-tokens">' + p.tokens.map(function (t) {
          return '<span class="gp-token-mini ' + (t === 58 ? 'home' : '') + '" style="background:' + (COLOR_HEX[p.color]) + '"></span>';
        }).join("") + '</span>' +
        (p.finished ? '<span class="gp-rank"> #' + p.rank + '</span>' : (homeCount > 0 ? '<span class="gp-rank">' + homeCount + '/4</span>' : ''));
      list.appendChild(row);
    });

    // Dice history
    const dh = $("diceHistoryBody");
    dh.innerHTML = "";
    (g.diceHistory || []).slice(-10).reverse().forEach(function (h) {
      const e = document.createElement("div");
      e.className = "dh-entry";
      e.innerHTML = '<span class="dh-dot" style="background:' + (COLOR_HEX[h.color] || "#fff") + '"></span>' +
        '<span class="dh-val">' + (DICE_GLYPHS[h.value - 1] || h.value) + '</span>';
      dh.appendChild(e);
    });

    // Action bar / roll button
    const myTurn = (g.currentColor === State.myColor) && !State.isSpectator;
    const me = g.players.find(function (p) { return p.color === State.myColor; });
    const btnRoll = $("btnRoll");
    const hint = $("actionHint");

    if (State.isSpectator) {
      btnRoll.disabled = true;
      hint.textContent = "👁 Spectating";
    } else if (me && me.finished) {
      btnRoll.disabled = true;
      hint.textContent = "🏆 You finished! Rank #" + me.rank;
    } else if (!myTurn) {
      btnRoll.disabled = true;
      hint.textContent = cur ? (cur.color === State.myColor ? "Your turn" : cur.name + "'s turn") : "Waiting…";
    } else {
      if (g.diceValue == null) {
        btnRoll.disabled = false;
        hint.textContent = "Your turn — roll the dice!";
      } else {
        btnRoll.disabled = true;
        const legal = me ? legalMovesFor(me, g.diceValue) : [];
        if (!legal.length) hint.textContent = "No moves — passing…";
        else hint.textContent = "Tap a glowing token to move " + g.diceValue + ".";
      }
    }

    // dice face value
    setDiceFace(g.diceValue);

    render(g);
  }

  function setDiceFace(val) {
    const face = $("diceFace");
    if (val == null) {
      face.textContent = "⚂";
      face.classList.remove("bounce");
    } else {
      face.textContent = DICE_GLYPHS[val - 1] || val;
    }
  }

  function animateDiceRoll(finalValue) {
    const face = $("diceFace");
    face.classList.add("rolling");
    let frames = 0;
    const maxFrames = 8;
    const interval = setInterval(function () {
      face.textContent = DICE_GLYPHS[Math.floor(Math.random() * 6)];
      frames++;
      if (frames >= maxFrames) {
        clearInterval(interval);
        face.classList.remove("rolling");
        face.textContent = DICE_GLYPHS[finalValue - 1] || finalValue;
        face.classList.add("bounce");
        setTimeout(function () { face.classList.remove("bounce"); }, 400);
      }
    }, 75);
  }

  // Animate token movement between previous and new state for the moved token
  function animateTokenMove(prevGame, newGame) {
    if (!prevGame || !newGame) return;
    // find a token that advanced (same color, idx, pos increased) for current player who just moved
    const prevCur = prevGame.players.find(function (p) { return p.color === prevGame.currentColor; });
    // The mover is the player whose turn it was before (prevGame.currentColor) OR
    // if same color kept turn (extra), still that color.
    const moverColor = prevGame.currentColor;
    const prevMover = prevGame.players.find(function (p) { return p.color === moverColor; });
    const newMover = newGame.players.find(function (p) { return p.color === moverColor; });
    if (!prevMover || !newMover) return;
    for (let i = 0; i < 4; i++) {
      const before = prevMover.tokens[i];
      const after = newMover.tokens[i];
      if (after !== before && after >= 0) {
        // animate from before -> after
        const fromRc = tokenRcForAnim(moverColor, i, before);
        const toRc = tokenRcForAnim(moverColor, i, after);
        if (!fromRc || !toRc) continue;
        const from = B.gridToPixel(fromRc[0], fromRc[1]);
        const to = B.gridToPixel(toRc[0], toRc[1]);
        State.tokenAnim = {
          color: moverColor, tokenIndex: i,
          fromX: from.x, fromY: from.y, toX: to.x, toY: to.y,
          start: Date.now(), dur: 300
        };
        Audio.move();
        requestRedraw();
        return;
      }
    }
  }

  function tokenRcForAnim(color, idx, pos) {
    if (pos < 0) return B.BASE_SLOTS[color][idx];
    if (pos <= 51) return B.MAIN_TRACK[B.positionToGlobalCell(color, pos)];
    if (pos <= 57) return B.HOME_STRETCH[color][pos - 52];
    return B.FINISH_SLOTS[color][idx];
  }

  function animateCapture(prevGame, newGame) {
    if (!prevGame || !newGame) return;
    prevGame.players.forEach(function (prevP) {
      const newP = newGame.players.find(function (x) { return x.color === prevP.color; });
      if (!newP) return;
      for (let i = 0; i < 4; i++) {
        if (prevP.tokens[i] >= 0 && newP.tokens[i] < 0) {
          // captured
          const rc = tokenRcForAnim(prevP.color, i, prevP.tokens[i]);
          const px = B.gridToPixel(rc[0], rc[1]);
          State.captureAnim = { color: prevP.color, x: px.x, y: px.y, start: Date.now(), dur: 450 };
          Audio.capture();
          toast(prevP.color + " token captured!", "success");
          requestRedraw();
        }
      }
    });
  }

  // ===============================================================
  // LOBBY UI
  // ===============================================================
  function updateLobbyUI() {
    const l = State.lobby;
    if (!l) return;
    $("lobbyCode").textContent = l.code;
    $("lobbyPlayerCount").textContent = "Players: " + l.players.length + "/" + l.playerCount;
    $("lobbySpectatorChip").textContent = "👁 " + (l.spectatorCount || 0);

    const grid = $("lobbyPlayers");
    grid.innerHTML = "";
    l.players.forEach(function (p) {
      const card = document.createElement("div");
      card.className = "player-card" + (p.id === State.playerId ? " you" : "");
      card.innerHTML =
        (p.isHost ? '<span class="host-badge">👑</span>' : '') +
        '<div class="pdot" style="background:' + COLOR_HEX[p.color] + '"></div>' +
        '<div class="pname">' + escapeHtml(p.name) + '</div>' +
        '<div class="pstatus">' +
          '<span>' + (p.connected ? '🟢 Online' : '🔴 Offline') + '</span>' +
          '<span>' + (p.ready ? '✅ Ready' : '⬜ Not Ready') + '</span>' +
        '</div>';
      grid.appendChild(card);
    });

    // Host controls
    const isHost = (l.hostId === State.playerId);
    State.isHost = isHost;
    $("hostControls").classList.toggle("hidden", !isHost);
    $("btnDeleteRoom").classList.toggle("hidden", !isHost);
    $("readyControls").classList.toggle("hidden", isHost);

    const allReady = l.players.length >= 2 && l.players.every(function (p) { return p.ready; });
    const enough = l.players.length >= 2;
    const startBtn = $("btnStartGame");
    startBtn.disabled = !(isHost && allReady && enough);
    $("startHint").textContent = !enough
      ? "Waiting for at least 2 players…"
      : (!allReady ? "Waiting for all players to be ready…" : "Ready to start!");

    // Ready button label
    const me = l.players.find(function (p) { return p.id === State.playerId; });
    const rbtn = $("btnReady");
    if (me) {
      rbtn.textContent = me.ready ? "✅ Ready (tap to undo)" : "⬜ Mark Ready";
      rbtn.classList.toggle("btn-primary", me.ready);
      rbtn.classList.toggle("btn-secondary", !me.ready);
    }
  }

  // ===============================================================
  // CHAT
  // ===============================================================
  function appendChat(targetId, msg) {
    const log = $(targetId);
    const div = document.createElement("div");
    div.className = "chat-msg" + (msg.winner ? " winner" : "");
    const color = COLOR_HEX[msg.color] || "#fff";
    div.innerHTML = '<span class="cname" style="color:' + color + '">' +
      '<span class="cdot" style="background:' + color + '"></span>' +
      escapeHtml(msg.playerName) + (msg.winner ? ' 🏆' : '') + ':</span> ' +
      escapeHtml(msg.message);
    log.appendChild(div);
    log.scrollTop = log.scrollHeight;
    // keep last 100
    while (log.children.length > 100) log.removeChild(log.firstChild);
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  // ===============================================================
  // SOCKET WIRING
  // ===============================================================
  function connectSocket() {
    const socket = io({
      transports: ["websocket", "polling"],
      reconnection: true,
      reconnectionAttempts: 5,
      reconnectionDelay: 500,
      reconnectionDelayMax: 5000,
    });
    State.socket = socket;

    socket.on("connect", function () {
      // try resume session
      const sess = loadSession();
      if (sess && sess.roomCode && sess.playerId) {
        socket.emit("reconnect-session", sess, function (res) {
          if (res && res.ok) {
            State.roomCode = sess.roomCode;
            State.playerId = sess.playerId;
            State.myColor = sess.color;
            State.myName = sess.nickname;
            toast("Reconnected to room " + sess.roomCode);
          } else {
            saveSession(null);
            showScreen("homeScreen");
          }
        });
      } else {
        showScreen("homeScreen");
      }
    });

    socket.on("disconnect", function () {
      toast("Connection lost. Reconnecting…", "error");
    });
    socket.on("reconnect_failed", function () {
      toast("Could not reconnect.", "error");
    });

    socket.on("session", function (s) {
      State.playerId = s.playerId;
      State.roomCode = s.roomCode;
      State.myColor = s.color;
      State.myName = s.nickname;
      saveSession(s);
    });

    socket.on("room-update", function (lobby) {
      State.lobby = lobby;
      State.roomCode = lobby.code;
      const me = lobby.players.find(function (p) { return p.id === State.playerId; });
      if (me) { State.myColor = me.color; State.myName = me.name; }
      updateLobbyUI();
      if (!State.game || !State.game.started) showScreen("lobbyScreen");
    });

    socket.on("game-started", function (game) {
      State.game = game;
      State.lastRenderedState = JSON.parse(JSON.stringify(game));
      showScreen("gameScreen");
      updateGameUI();
    });

    socket.on("game-state-update", function (game) {
      const prev = State.game;
      // animate diff
      if (prev && game) {
        animateCapture(prev, game);
        animateTokenMove(prev, game);
      }
      State.game = game;
      updateGameUI();
    });

    socket.on("dice-rolled", function (data) {
      State.diceValue = data.value;
      Audio.dice();
      animateDiceRoll(data.value);
      if (State.game) {
        State.game.diceValue = data.value;
        State.game.diceHistory = (State.game.diceHistory || []).concat([{ color: data.color, value: data.value }]);
        updateGameUI();
      }
    });

    socket.on("your-turn", function (data) {
      State.turnEndsAt = Date.now() + (data.timerSeconds || 30) * 1000;
      startTimerDisplay();
      if (data.color === State.myColor) toast("Your turn!");
    });

    socket.on("game-over", function (data) {
      showGameOver(data);
    });

    socket.on("room-deleted", function () {
      toast("Room closed.");
      saveSession(null);
      State.lobby = null; State.game = null;
      showScreen("homeScreen");
    });

    socket.on("chat-message", function (msg) {
      const target = (State.game && State.game.started) ? "gameChatLog" : "lobbyChatLog";
      appendChat(target, msg);
    });

    socket.on("spectator-count", function (data) {
      if (State.lobby) {
        State.lobby.spectatorCount = data.count;
        $("lobbySpectatorChip").textContent = "👁 " + data.count;
      }
    });
  }

  // ===============================================================
  // TIMER display (client mirror; server-enforced)
  // ===============================================================
  let timerInterval = null;
  function startTimerDisplay() {
    if (timerInterval) clearInterval(timerInterval);
    const circle = $("timerCircle");
    const num = $("timerNum");
    const CIRC = 125.6;
    timerInterval = setInterval(function () {
      const left = Math.max(0, Math.round((State.turnEndsAt - Date.now()) / 1000));
      num.textContent = left;
      const frac = Math.max(0, left / 30);
      circle.style.strokeDashoffset = CIRC * (1 - frac);
      circle.classList.remove("warn", "danger");
      if (left <= 5) circle.classList.add("danger");
      else if (left <= 10) circle.classList.add("warn");
      if (left <= 0) { clearInterval(timerInterval); timerInterval = null; }
    }, 250);
  }

  // ===============================================================
  // GAME OVER
  // ===============================================================
  function showGameOver(data) {
    Audio.win();
    const stats = loadStats();
    stats.gamesPlayed = (stats.gamesPlayed || 0) + 1;
    // my result
    const me = data.finalStats.find(function (f) { return f.id === State.playerId; });
    if (me) {
      stats.captures = (stats.captures || 0) + (me.captures || 0);
      stats.totalMoves = (stats.totalMoves || 0) + (me.moves || 0);
      if (me.rank === 1) stats.wins = (stats.wins || 0) + 1;
      if (!stats.bestRank || me.rank < stats.bestRank) stats.bestRank = me.rank;
    }
    stats.winRate = stats.gamesPlayed ? Math.round((stats.wins / stats.gamesPlayed) * 100) : 0;
    saveStats(stats);

    const rankList = $("rankList");
    rankList.innerHTML = "";
    const sorted = data.finalStats.slice().sort(function (a, b) { return (a.rank || 99) - (b.rank || 99); });
    const medals = ["🥇", "🥈", "🥉", "🏅"];
    sorted.forEach(function (f, i) {
      const row = document.createElement("div");
      row.className = "rank-row" + (f.rank === 1 ? " r1" : "");
      row.innerHTML =
        '<span class="rank-num">' + (medals[i] || "#" + f.rank) + '</span>' +
        '<span class="rr-dot" style="background:' + COLOR_HEX[f.color] + '"></span>' +
        '<span class="rr-name">' + escapeHtml(f.name) + (f.id === State.playerId ? ' (you)' : '') + '</span>' +
        '<span class="rr-stats">Captures: ' + f.captures + ' • Moves: ' + f.moves + '</span>';
      rankList.appendChild(row);
    });

    const dur = Math.round((data.duration || 0) / 1000);
    const mm = Math.floor(dur / 60), ss = dur % 60;
    $("matchStats").innerHTML = "Match duration: " + mm + "m " + ss + "s";

    $("gameOverModal").classList.remove("hidden");
    launchConfetti();
  }

  // ===============================================================
  // CONFETTI (lightweight, no deps)
  // ===============================================================
  function launchConfetti() {
    const cv = $("confetti");
    cv.classList.add("active");
    cv.width = window.innerWidth; cv.height = window.innerHeight;
    const c = cv.getContext("2d");
    const colors = ["#e74c3c", "#3498db", "#2ecc71", "#f1c40f", "#9b59b6", "#fff"];
    const parts = [];
    for (let i = 0; i < 160; i++) {
      parts.push({
        x: Math.random() * cv.width,
        y: -20 - Math.random() * cv.height,
        r: 4 + Math.random() * 6,
        c: colors[Math.floor(Math.random() * colors.length)],
        vx: -2 + Math.random() * 4,
        vy: 2 + Math.random() * 4,
        rot: Math.random() * Math.PI,
        vr: -0.2 + Math.random() * 0.4
      });
    }
    let frame = 0;
    function step() {
      c.clearRect(0, 0, cv.width, cv.height);
      parts.forEach(function (p) {
        p.x += p.vx; p.y += p.vy; p.rot += p.vr; p.vy += 0.03;
        c.save(); c.translate(p.x, p.y); c.rotate(p.rot);
        c.fillStyle = p.c;
        c.fillRect(-p.r / 2, -p.r / 2, p.r, p.r * 0.6);
        c.restore();
      });
      frame++;
      if (frame < 360) requestAnimationFrame(step);
      else cv.classList.remove("active");
    }
    step();
  }

  // ===============================================================
  // STATS screen
  // ===============================================================
  function renderStats() {
    const s = loadStats();
    const winRate = s.gamesPlayed ? Math.round((s.wins / s.gamesPlayed) * 100) : 0;
    const cells = [
      ["Games", s.gamesPlayed || 0],
      ["Wins", s.wins || 0],
      ["Win Rate", winRate + "%"],
      ["Captures", s.captures || 0],
      ["Total Moves", s.totalMoves || 0],
      ["Best Rank", s.bestRank ? "#" + s.bestRank : "—"],
    ];
    const grid = $("statsGrid");
    grid.innerHTML = "";
    cells.forEach(function (c) {
      const d = document.createElement("div");
      d.className = "stat-cell";
      d.innerHTML = '<div class="v">' + c[1] + '</div><div class="k">' + c[0] + '</div>';
      grid.appendChild(d);
    });
  }

  // ===============================================================
  // EVENT BINDINGS
  // ===============================================================
  function bindEvents() {
    // Home
    $("btnCreate").addEventListener("click", function () { Audio.unlock(); Audio.click(); showScreen("createScreen"); });
    $("btnJoin").addEventListener("click", function () { Audio.click(); showScreen("joinScreen"); });
    $("btnStats").addEventListener("click", function () { Audio.click(); renderStats(); showScreen("statsScreen"); });
    $("btnResume").addEventListener("click", function () {
      const s = loadSession();
      if (s) {
        State.socket.emit("reconnect-session", s, function (res) {
          if (res && res.ok) toast("Resumed session.");
          else { toast("Session expired.", "error"); saveSession(null); }
        });
      }
    });

    // Back buttons
    $$(".back-btn").forEach(function (b) {
      b.addEventListener("click", function () { Audio.click(); showScreen(b.getAttribute("data-back")); });
    });

    // Create
    let selectedCreateColor = "red";
    let selectedPlayerCount = 3;
    $$("#createColorPicker .color-dot").forEach(function (d) {
      d.addEventListener("click", function () {
        Audio.click();
        $$("#createColorPicker .color-dot").forEach(function (x) { x.classList.remove("active"); });
        d.classList.add("active");
        selectedCreateColor = d.getAttribute("data-color");
      });
    });
    $$("#playerCountRow .count-btn").forEach(function (b) {
      b.addEventListener("click", function () {
        Audio.click();
        $$("#playerCountRow .count-btn").forEach(function (x) { x.classList.remove("active"); });
        b.classList.add("active");
        selectedPlayerCount = parseInt(b.getAttribute("data-count"), 10);
      });
    });
    $("btnDoCreate").addEventListener("click", function () {
      const name = $("createName").value.trim() || "Player";
      Audio.click();
      $("createError").classList.add("hidden");
      State.socket.emit("create-room", { playerName: name, color: selectedCreateColor, playerCount: selectedPlayerCount }, function (res) {
        if (res && res.ok) {
          State.roomCode = res.code;
          State.playerId = res.playerId;
          State.myColor = selectedCreateColor;
          State.myName = name;
          showScreen("lobbyScreen");
        } else {
          $("createError").textContent = (res && res.error) || "Failed to create room.";
          $("createError").classList.remove("hidden");
        }
      });
    });

    // Join
    $("btnDoJoin").addEventListener("click", function () {
      const name = $("joinName").value.trim() || "Player";
      const code = $("joinCode").value.trim().toUpperCase();
      Audio.click();
      $("joinError").classList.add("hidden");
      $("joinSpectator").classList.add("hidden");
      if (code.length < 4) {
        $("joinError").textContent = "Enter a valid room code.";
        $("joinError").classList.remove("hidden");
        return;
      }
      State.socket.emit("join-room", { roomCode: code, playerName: name }, function (res) {
        if (res && res.ok) {
          if (res.spectator) {
            State.isSpectator = true;
            State.roomCode = res.code;
            showScreen("gameScreen");
          } else {
            State.roomCode = res.code;
            State.playerId = res.playerId;
          }
        } else {
          $("joinError").textContent = (res && res.error) || "Failed to join room.";
          $("joinError").classList.remove("hidden");
          if (res && res.spectator) {
            $("joinSpectator").classList.remove("hidden");
          }
        }
      });
    });

    // Lobby actions
    $("btnCopyCode").addEventListener("click", function () {
      const code = $("lobbyCode").textContent;
      Audio.click();
      if (navigator.clipboard) {
        navigator.clipboard.writeText(code).then(function () { toast("Code copied: " + code, "success"); });
      } else {
        toast("Code: " + code);
      }
    });
    $("btnLeaveLobby").addEventListener("click", function () {
      Audio.click();
      State.socket.emit("leave-room", {});
      saveSession(null);
      State.lobby = null; State.game = null; State.isSpectator = false;
      showScreen("homeScreen");
    });
    $("btnDeleteRoom").addEventListener("click", function () {
      if (!confirm("Delete this room? All players will be kicked.")) return;
      Audio.click();
      State.socket.emit("delete-room", {}, function (res) {
        if (res && res.ok) {
          saveSession(null);
          State.lobby = null;
          showScreen("homeScreen");
        } else {
          toast((res && res.error) || "Could not delete.", "error");
        }
      });
    });
    $("btnReady").addEventListener("click", function () {
      const me = State.lobby && State.lobby.players.find(function (p) { return p.id === State.playerId; });
      const newReady = me ? !me.ready : true;
      Audio.click();
      State.socket.emit("player-ready", { ready: newReady });
    });
    $("btnStartGame").addEventListener("click", function () {
      Audio.click();
      State.socket.emit("start-game", {}, function (res) {
        if (!res || !res.ok) toast((res && res.error) || "Cannot start.", "error");
      });
    });

    // Lobby chat
    function sendLobbyChat() {
      const v = $("lobbyChatInput").value.trim();
      if (!v) return;
      Audio.click();
      State.socket.emit("send-chat", { message: v });
      $("lobbyChatInput").value = "";
    }
    $("btnLobbyChatSend").addEventListener("click", sendLobbyChat);
    $("lobbyChatInput").addEventListener("keydown", function (e) { if (e.key === "Enter") sendLobbyChat(); });

    // Game chat
    function sendGameChat() {
      const v = $("gameChatInput").value.trim();
      if (!v) return;
      Audio.click();
      State.socket.emit("send-chat", { message: v });
      $("gameChatInput").value = "";
    }
    $("btnGameChatSend").addEventListener("click", sendGameChat);
    $("gameChatInput").addEventListener("keydown", function (e) { if (e.key === "Enter") sendGameChat(); });

    // Dice roll
    $("btnRoll").addEventListener("click", function () {
      if (!State.game || State.game.currentColor !== State.myColor) return;
      if (State.game.diceValue != null) return;
      Audio.click();
      State.socket.emit("roll-dice", {});
    });

    // Leave game
    $("btnLeaveGame").addEventListener("click", function () {
      Audio.click();
      if (!confirm("Leave the game?")) return;
      State.socket.emit("leave-room", {});
      saveSession(null);
      State.game = null; State.lobby = null; State.isSpectator = false;
      $("gameOverModal").classList.add("hidden");
      showScreen("homeScreen");
    });

    // Sound / music toggles
    function updateSoundUI() {
      $("btnSound").textContent = State.settings.sound ? "🔊" : "🔇";
      $("btnMusic").textContent = State.settings.music ? "🎵" : "🎶";
    }
    updateSoundUI();
    $("btnSound").addEventListener("click", function () {
      Audio.unlock();
      State.settings.sound = !State.settings.sound;
      saveSettings(); updateSoundUI();
      Audio.click();
    });
    $("btnMusic").addEventListener("click", function () {
      Audio.unlock();
      State.settings.music = !State.settings.music;
      saveSettings(); updateSoundUI();
      Audio.toggleMusic();
    });

    // Game over modal
    $("btnPlayAgain").addEventListener("click", function () {
      Audio.click();
      $("gameOverModal").classList.add("hidden");
      // stay in room; lobby will show if host returns; otherwise go home
      if (State.lobby) showScreen("lobbyScreen");
      else { saveSession(null); showScreen("homeScreen"); }
    });
    $("btnGoHome").addEventListener("click", function () {
      Audio.click();
      $("gameOverModal").classList.add("hidden");
      State.socket.emit("leave-room", {});
      saveSession(null);
      State.game = null; State.lobby = null; State.isSpectator = false;
      showScreen("homeScreen");
    });

    // Reset stats
    $("btnResetStats").addEventListener("click", function () {
      if (!confirm("Reset all your stats?")) return;
      saveStats(defaultStats()); renderStats();
    });

    // Collapsible panels
    $$(".collapse-btn").forEach(function (b) {
      b.addEventListener("click", function () {
        const target = $(b.getAttribute("data-target"));
        if (!target) return;
        const hidden = target.style.display === "none";
        target.style.display = hidden ? "" : "none";
        b.textContent = hidden ? "▾" : "▸";
      });
    });

    // Mobile tabs
    $$(".mtab").forEach(function (t) {
      t.addEventListener("click", function () {
        Audio.click();
        $$(".mtab").forEach(function (x) { x.classList.remove("active"); });
        t.classList.add("active");
        const panel = t.getAttribute("data-panel");
        const left = document.querySelector(".game-side.left");
        const right = document.querySelector(".game-side.right");
        const center = document.querySelector(".game-center");
        if (left) left.classList.toggle("mobile-active", panel === "left");
        if (right) right.classList.toggle("mobile-active", panel === "right");
        if (panel === "center") { if (left) left.classList.remove("mobile-active"); if (right) right.classList.remove("mobile-active"); }
      });
    });

    // Resize handling
    window.addEventListener("resize", function () {
      const cv = $("confetti");
      cv.width = window.innerWidth; cv.height = window.innerHeight;
      requestRedraw();
    });
    window.addEventListener("orientationchange", function () { requestRedraw(); });
  }

  // ===============================================================
  // SERVICE WORKER (PWA)
  // ===============================================================
  function registerSW() {
    if ("serviceWorker" in navigator) {
      window.addEventListener("load", function () {
        navigator.serviceWorker.register("service-worker.js").catch(function () {});
      });
    }
  }

  // ===============================================================
  // INIT
  // ===============================================================
  function init() {
    setupCanvas();
    bindEvents();
    registerSW();

    // Show resume button if session exists
    if (loadSession()) $("btnResume").classList.remove("hidden");

    connectSocket();

    // periodic heartbeat
    setInterval(function () {
      if (State.socket && State.socket.connected) State.socket.emit("pong-heartbeat", {});
    }, 15000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();

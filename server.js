// server.js
// ===================================================================
// Ludo Online — authoritative multiplayer server.
// Node.js + Express + Socket.io. In-memory room management.
// All game logic, dice, captures, validation and timers run here.
// ===================================================================
"use strict";

const express = require("express");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const { nanoid } = require("nanoid");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 1e5,
  pingTimeout: 30000,
  pingInterval: 12000,
  connectionStateRecovery: {
    maxDisconnectionDuration: 60000,
  },
});

// -----------------------------------------------------------------
// Static files
// -----------------------------------------------------------------
app.use(express.static(path.join(__dirname, "public"), {
  maxAge: process.env.NODE_ENV === "production" ? "1h" : 0,
}));
app.get("/health", function (_req, res) { res.json({ ok: true, rooms: rooms.size }); });
app.get("*", function (_req, res) {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// -----------------------------------------------------------------
// Constants (mirrors public/board-data.js)
// -----------------------------------------------------------------
const COLORS = ["red", "blue", "green", "yellow"];
const START_INDEX = { red: 0, blue: 13, green: 26, yellow: 39 };
const SAFE_CELLS = [0, 8, 13, 21, 26, 34, 39, 47];
const TURN_SECONDS = 30;
const DISCONNECT_GRACE_MS = 60000;
const ROOM_TTL_AFTER_FINISH_MS = 5 * 60 * 1000;
const MAX_CHAT_HISTORY = 100;
const MAX_CHAT_MSG_LEN = 200;

// -----------------------------------------------------------------
// Rate limiting (in-memory, per socket)
// -----------------------------------------------------------------
const ACTION_WINDOW_MS = 500;
const CHAT_WINDOW_MS = 2000;
const lastAction = new Map(); // socketId -> ts

function rateLimited(socket, windowMs) {
  const now = Date.now();
  const last = lastAction.get(socket.id) || 0;
  if (now - last < windowMs) return true;
  lastAction.set(socket.id, now);
  return false;
}

// -----------------------------------------------------------------
// Room & player data structures
// -----------------------------------------------------------------
/** @type {Map<string, Room>} */
const rooms = new Map();
/** @type {Map<string, {roomCode:string, playerId:string}>} */ // socketId -> membership
const socketIndex = new Map();
/** @type {Map<string, {roomCode:string}>} */ // playerId -> room (for reconnect)
const playerIndex = new Map();

function rollDice() {
  return crypto.randomInt(1, 7); // true uniform 1..6
}

function makePlayer(id, name, color) {
  return {
    id: id,                   // persistent player id (nanoid)
    name: String(name).slice(0, 12),
    color: color,
    ready: false,
    isHost: false,
    connected: true,
    socketId: null,
    tokens: [-1, -1, -1, -1], // -1 base, 0..51 main, 52..57 home stretch, 58 finished
    finished: false,
    rank: 0,                  // finishing rank (1..N)
    captures: 0,
    moves: 0,
    disconnectTimer: null,
    lastSeen: Date.now(),
  };
}

function makeRoom(hostId, hostName, color, playerCount) {
  return {
    code: nanoid(7).toUpperCase().replace(/[^A-Z0-9]/g, "X"),
    hostId: hostId,
    playerCount: Math.max(2, Math.min(4, playerCount | 0)),
    players: [],            // [player]
    started: false,
    finished: false,
    currentColor: null,
    diceValue: null,        // last rolled value (cleared after move)
    diceHistory: [],        // [{color, value, ts}]
    winnerOrder: [],        // [playerId]
    turnStartedAt: 0,
    turnTimer: null,
    consecutiveSixes: 0,    // reset on non-six move
    createdAt: Date.now(),
    finishedAt: 0,
    chat: [],
    spectators: new Set(),  // socketId set
    finalizeTimer: null,
    emptyTimer: null,
    expectedPlayerCount: 0, // set on start
  };
}

function getRoomBySocket(socketId) {
  const m = socketIndex.get(socketId);
  return m ? rooms.get(m.roomCode) : null;
}
function getPlayer(room, playerId) {
  if (!room) return null;
  return room.players.find(function (p) { return p.id === playerId; }) || null;
}
function playerBySocket(room, socketId) {
  return room.players.find(function (p) { return p.socketId === socketId; }) || null;
}

function usedColors(room) {
  return room.players.map(function (p) { return p.color; });
}
function availableColors(room) {
  const used = new Set(usedColors(room));
  return COLORS.filter(function (c) { return !used.has(c); });
}

// Order players for turn rotation by color order (red, blue, green, yellow).
function orderedPlayers(room) {
  return COLORS
    .map(function (c) { return room.players.find(function (p) { return p.color === c; }); })
    .filter(Boolean);
}

// -----------------------------------------------------------------
// Position helpers (server-side, mirrors client board-data)
// -----------------------------------------------------------------
function positionToGlobalCell(color, position) {
  if (position < 0) return -1;
  if (position <= 51) return (START_INDEX[color] + position) % 52;
  return -2;
}

// -----------------------------------------------------------------
// Move legality
// -----------------------------------------------------------------
function legalMoves(player, dice) {
  if (!player || player.finished) return [];
  const moves = [];
  for (let i = 0; i < 4; i++) {
    const pos = player.tokens[i];
    if (pos === 58) continue;
    let newPos;
    if (pos === -1) {
      // need a 6 to leave base
      if (dice === 6) newPos = 0; else continue;
    } else {
      newPos = pos + dice;
      if (newPos > 58) continue; // overshoot home => illegal
    }
    // cannot land on own token
    let ownBlocked = false;
    for (let j = 0; j < 4; j++) {
      if (j === i) continue;
      if (player.tokens[j] === newPos) { ownBlocked = true; break; }
    }
    if (ownBlocked) continue;
    moves.push(i);
  }
  return moves;
}

// Returns the captured opponent token cell info, or null.
// Capture only on main track (position 0..51) and not on safe cells.
function computeCapture(room, mover, tokenIndex, newPos) {
  if (newPos < 0 || newPos > 51) return null;
  const globalCell = positionToGlobalCell(mover.color, newPos);
  if (SAFE_CELLS.indexOf(globalCell) !== -1) return null;
  const captures = [];
  room.players.forEach(function (other) {
    if (other === mover || other.finished) return;
    for (let i = 0; i < 4; i++) {
      if (other.tokens[i] < 0 || other.tokens[i] > 51) continue;
      if (positionToGlobalCell(other.color, other.tokens[i]) === globalCell) {
        captures.push({ player: other, tokenIndex: i });
      }
    }
  });
  return captures.length ? captures : null;
}

// -----------------------------------------------------------------
// Broadcasting
// -----------------------------------------------------------------
function publicPlayer(p) {
  return {
    id: p.id,
    name: p.name,
    color: p.color,
    ready: p.ready,
    isHost: p.isHost,
    connected: p.connected,
    finished: p.finished,
    rank: p.rank,
    tokens: p.tokens.slice(),
    captures: p.captures,
    moves: p.moves,
  };
}

function publicGameState(room) {
  return {
    code: room.code,
    started: room.started,
    finished: room.finished,
    currentColor: room.currentColor,
    diceValue: room.diceValue,
    diceHistory: room.diceHistory.slice(-10),
    players: room.players.map(publicPlayer),
    winnerOrder: room.winnerOrder.slice(),
    turnSecondsLeft: turnSecondsLeft(room),
    consecutiveSixes: room.consecutiveSixes,
    finishedAt: room.finishedAt,
  };
}

function lobbyState(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    playerCount: room.playerCount,
    started: room.started,
    players: room.players.map(publicPlayer),
    availableColors: availableColors(room),
    spectatorCount: room.spectators.size,
  };
}

function emitRoom(room, event, payload) {
  io.to(room.code).emit(event, payload);
}

function broadcastLobby(room) {
  emitRoom(room, "room-update", lobbyState(room));
}

function broadcastGameState(room) {
  emitRoom(room, "game-state-update", publicGameState(room));
}

function emitChat(room, msg) {
  room.chat.push(msg);
  if (room.chat.length > MAX_CHAT_HISTORY) room.chat.shift();
  emitRoom(room, "chat-message", msg);
}

// -----------------------------------------------------------------
// Turn management
// -----------------------------------------------------------------
function turnSecondsLeft(room) {
  if (!room.started || room.finished || !room.turnStartedAt) return TURN_SECONDS;
  const elapsed = Math.floor((Date.now() - room.turnStartedAt) / 1000);
  return Math.max(0, TURN_SECONDS - elapsed);
}

function clearTurnTimer(room) {
  if (room.turnTimer) { clearTimeout(room.turnTimer); room.turnTimer = null; }
}

function startTurnTimer(room) {
  clearTurnTimer(room);
  room.turnStartedAt = Date.now();
  // schedule timeout (server-enforced; client timer is purely visual)
  room.turnTimer = setTimeout(function () { onTurnTimeout(room); }, TURN_SECONDS * 1000);
  const player = room.players.find(function (p) { return p.color === room.currentColor; });
  if (player) {
    io.to(room.code).emit("your-turn", { playerIndex: room.players.indexOf(player), color: player.color, timerSeconds: TURN_SECONDS });
  }
  broadcastGameState(room);
}

function onTurnTimeout(room) {
  if (!room || room.finished || !room.started) return;
  room.turnTimer = null;
  // If dice not yet rolled -> just pass. If dice rolled but no move made -> pass.
  room.diceValue = null;
  room.consecutiveSixes = 0;
  advanceTurn(room, false);
}

function nextColor(room, fromColor) {
  const order = orderedPlayers(room).map(function (p) { return p.color; });
  if (!order.length) return null;
  if (!fromColor) return order[0];
  const idx = order.indexOf(fromColor);
  return order[(idx + 1) % order.length];
}

function activePlayers(room) {
  return orderedPlayers(room).filter(function (p) { return !p.finished; });
}

function beginTurn(room, color) {
  room.currentColor = color;
  room.diceValue = null;
  startTurnTimer(room);
}

function advanceTurn(room, extraTurn) {
  clearTurnTimer(room);
  if (room.finished) return;
  const active = activePlayers(room);
  if (active.length <= 1 && room.winnerOrder.length >= 1) {
    return endGame(room);
  }
  let next;
  if (extraTurn) {
    next = room.currentColor;
  } else {
    room.consecutiveSixes = 0;
    next = nextColor(room, room.currentColor);
  }
  beginTurn(room, next);
}

// -----------------------------------------------------------------
// Game start
// -----------------------------------------------------------------
function startGame(room) {
  if (room.started) return;
  if (room.players.length < 2) return;
  // only counts active (connected) but we allow disconnected to start frozen
  room.started = true;
  room.expectedPlayerCount = room.players.length;
  room.players.forEach(function (p) {
    p.tokens = [-1, -1, -1, -1];
    p.captures = 0;
    p.moves = 0;
    p.finished = false;
    p.rank = 0;
  });
  // first turn: first color present in color order
  beginTurn(room, orderedPlayers(room)[0].color);
  emitRoom(room, "game-started", publicGameState(room));
  broadcastGameState(room);
}

function endGame(room) {
  if (room.finished) return;
  room.finished = true;
  room.finishedAt = Date.now();
  clearTurnTimer(room);
  // assign final ranks to anyone not yet ranked
  const order = orderedPlayers(room);
  let nextRank = room.winnerOrder.length + 1;
  order.forEach(function (p) {
    if (p.rank === 0) {
      p.rank = nextRank++;
      if (room.winnerOrder.indexOf(p.id) === -1) room.winnerOrder.push(p.id);
    }
  });
  const finalStats = room.players.map(function (p) {
    return { id: p.id, name: p.name, color: p.color, rank: p.rank, captures: p.captures, moves: p.moves, finished: p.finished };
  });
  emitRoom(room, "game-over", {
    winnerOrder: room.winnerOrder.slice(),
    finalStats: finalStats,
    duration: Math.max(0, room.finishedAt - room.createdAt),
  });
  // schedule room cleanup
  scheduleFinalize(room);
}

function scheduleFinalize(room) {
  if (room.finalizeTimer) return;
  room.finalizeTimer = setTimeout(function () {
    deleteRoom(room.code, "match finished & idle");
  }, ROOM_TTL_AFTER_FINISH_MS);
}

// -----------------------------------------------------------------
// Player removal / room cleanup
// -----------------------------------------------------------------
function clearTimers(room) {
  clearTurnTimer(room);
  if (room.finalizeTimer) { clearTimeout(room.finalizeTimer); room.finalizeTimer = null; }
  if (room.emptyTimer) { clearTimeout(room.emptyTimer); room.emptyTimer = null; }
}

function deleteRoom(code, reason) {
  const room = rooms.get(code);
  if (!room) return;
  clearTimers(room);
  emitRoom(room, "room-deleted", { reason: reason || "deleted" });
  // Detach sockets from this room
  io.in(room.code).socketsLeave(room.code);
  room.players.forEach(function (p) {
    if (p.socketId) socketIndex.delete(p.socketId);
    playerIndex.delete(p.id);
  });
  room.spectators.forEach(function (sid) { socketIndex.delete(sid); });
  rooms.delete(code);
}

function transferHost(room) {
  const connected = room.players.filter(function (p) { return p.connected; });
  if (!connected.length) {
    // No connected players => schedule deletion if pre-game, else keep (frozen)
    if (!room.started) {
      if (!room.emptyTimer) {
        room.emptyTimer = setTimeout(function () { deleteRoom(room.code, "all players left"); }, 10000);
      }
    }
    return;
  }
  // oldest connected (by join order)
  room.hostId = connected[0].id;
  room.players.forEach(function (p) { p.isHost = (p.id === room.hostId); });
}

function playerLeave(socketId, reason) {
  const room = getRoomBySocket(socketId);
  if (!room) {
    // could be spectator
    socketIndex.delete(socketId);
    return null;
  }
  if (room.spectators.has(socketId)) {
    room.spectators.delete(socketId);
    socketIndex.delete(socketId);
    emitRoom(room, "spectator-count", { count: room.spectators.size });
    if (!room.started) broadcastLobby(room);
    return room;
  }
  const player = playerBySocket(room, socketId);
  if (!player) {
    socketIndex.delete(socketId);
    return room;
  }
  player.connected = false;
  player.socketId = null;
  player.lastSeen = Date.now();
  socketIndex.delete(socketId);

  if (!room.started) {
    // Pre-game: free the color slot & remove player entirely
    room.players = room.players.filter(function (p) { return p.id !== player.id; });
    playerIndex.delete(player.id);
    if (room.hostId === player.id) transferHost(room);
    broadcastLobby(room);
    if (room.players.length === 0) deleteRoom(room.code, "empty");
    return room;
  }

  // In-game: keep slot, start grace timer; if it was host, transfer
  if (player.disconnectTimer) clearTimeout(player.disconnectTimer);
  player.disconnectTimer = setTimeout(function () {
    forfeitPlayer(room, player);
  }, DISCONNECT_GRACE_MS);

  if (room.hostId === player.id) transferHost(room);

  // If it was their turn, the turn timer continues and will auto-skip.
  broadcastGameState(room);
  return room;
}

function forfeitPlayer(room, player) {
  player.finished = true; // freeze tokens; can't act
  player.disconnectTimer = null;
  // assign last rank
  if (player.rank === 0) {
    player.rank = room.players.length;
    if (room.winnerOrder.indexOf(player.id) === -1) room.winnerOrder.push(player.id);
  }
  playerIndex.delete(player.id);
  broadcastGameState(room);
  const active = activePlayers(room);
  if (active.length <= 1) endGame(room);
}

// -----------------------------------------------------------------
// Reconnection
// -----------------------------------------------------------------
function reconnectPlayer(socket, room, player) {
  if (player.disconnectTimer) { clearTimeout(player.disconnectTimer); player.disconnectTimer = null; }
  player.connected = true;
  player.socketId = socket.id;
  socket.join(room.code);
  socketIndex.set(socket.id, { roomCode: room.code, playerId: player.id });
  broadcastLobby(room);
  if (room.started) {
    socket.emit("game-started", publicGameState(room));
    broadcastGameState(room);
    // re-send chat history
    room.chat.slice(-30).forEach(function (m) { socket.emit("chat-message", m); });
  }
}

// -----------------------------------------------------------------
// Socket handlers
// -----------------------------------------------------------------
io.on("connection", function (socket) {
  socket.emit("connected", { id: socket.id });

  // ----- CREATE ROOM -----
  socket.on("create-room", function (payload, ack) {
    try {
      if (rateLimited(socket, ACTION_WINDOW_MS)) {
        if (ack) ack({ ok: false, error: "Slow down." });
        return;
      }
      if (!payload || typeof payload !== "object") return;
      const name = String(payload.playerName || "Player").trim().slice(0, 12);
      const color = COLORS.indexOf(payload.color) >= 0 ? payload.color : "red";
      const playerCount = Math.max(2, Math.min(4, parseInt(payload.playerCount, 10) || 2));

      const playerId = nanoid(12);
      // leave any previous
      playerLeave(socket.id);

      const room = makeRoom(playerId, name, color, playerCount);
      const host = makePlayer(playerId, name, color);
      host.isHost = true;
      host.socketId = socket.id;
      room.players.push(host);
      rooms.set(room.code, room);
      socketIndex.set(socket.id, { roomCode: room.code, playerId });
      playerIndex.set(playerId, { roomCode: room.code });
      socket.join(room.code);

      if (ack) ack({ ok: true, code: room.code, playerId: playerId });
      socket.emit("room-update", lobbyState(room));
      socket.emit("session", { playerId: playerId, roomCode: room.code, color: color, nickname: name });
    } catch (e) {
      if (ack) ack({ ok: false, error: "Server error." });
    }
  });

  // ----- JOIN ROOM -----
  socket.on("join-room", function (payload, ack) {
    try {
      if (rateLimited(socket, ACTION_WINDOW_MS)) {
        if (ack) ack({ ok: false, error: "Slow down." });
        return;
      }
      if (!payload || typeof payload !== "object") {
        if (ack) ack({ ok: false, error: "Invalid request." });
        return;
      }
      const code = String(payload.roomCode || "").toUpperCase().trim();
      const name = String(payload.playerName || "Player").trim().slice(0, 12);
      const color = COLORS.indexOf(payload.color) >= 0 ? payload.color : null;
      const room = rooms.get(code);
      if (!room) { if (ack) ack({ ok: false, error: "Room not found." }); return; }
      if (room.started && room.finished) { if (ack) ack({ ok: false, error: "Game over." }); return; }

      // If room is full or already started, allow as spectator
      const seatsTaken = room.players.filter(function (p) { return p.connected; }).length;
      if (room.started || seatsTaken >= room.playerCount) {
        // spectator
        room.spectators.add(socket.id);
        socketIndex.set(socket.id, { roomCode: room.code, playerId: null });
        socket.join(room.code);
        if (ack) ack({ ok: true, spectator: true, code: room.code });
        socket.emit("game-started", publicGameState(room));
        broadcastGameState(room);
        emitRoom(room, "spectator-count", { count: room.spectators.size });
        room.chat.slice(-30).forEach(function (m) { socket.emit("chat-message", m); });
        return;
      }

      if (!color || usedColors(room).indexOf(color) !== -1) {
        if (ack) ack({ ok: false, error: "Color unavailable. Please pick another.", availableColors: availableColors(room) });
        return;
      }

      playerLeave(socket.id);
      const playerId = nanoid(12);
      const player = makePlayer(playerId, name, color);
      player.socketId = socket.id;
      room.players.push(player);
      socketIndex.set(socket.id, { roomCode: room.code, playerId });
      playerIndex.set(playerId, { roomCode: room.code });
      socket.join(room.code);
      if (ack) ack({ ok: true, code: room.code, playerId: playerId });
      broadcastLobby(room);
      socket.emit("session", { playerId: playerId, roomCode: room.code, color: color, nickname: name });
    } catch (e) {
      if (ack) ack({ ok: false, error: "Server error." });
    }
  });

  // ----- RECONNECT (from localStorage on page load) -----
  socket.on("reconnect-session", function (payload, ack) {
    try {
      if (!payload || typeof payload !== "object") { if (ack) ack({ ok: false }); return; }
      const playerId = String(payload.playerId || "");
      const roomCode = String(payload.roomCode || "").toUpperCase();
      const room = rooms.get(roomCode);
      if (!room) { if (ack) ack({ ok: false, reason: "room-gone" }); return; }
      const player = getPlayer(room, playerId);
      if (!player) { if (ack) ack({ ok: false, reason: "unknown-player" }); return; }
      // re-associate
      if (player.socketId && player.socketId !== socket.id) {
        socketIndex.delete(player.socketId);
      }
      reconnectPlayer(socket, room, player);
      if (ack) ack({ ok: true, code: room.code, playerId: playerId });
    } catch (e) {
      if (ack) ack({ ok: false });
    }
  });

  // ----- PLAYER READY -----
  socket.on("player-ready", function (payload) {
    const room = getRoomBySocket(socket.id);
    if (!room || room.started) return;
    const player = playerBySocket(room, socket.id);
    if (!player) return;
    player.ready = !!payload.ready;
    broadcastLobby(room);
  });

  // ----- START GAME (host only) -----
  socket.on("start-game", function (_payload, ack) {
    const room = getRoomBySocket(socket.id);
    if (!room) return;
    const player = playerBySocket(room, socket.id);
    if (!player || room.hostId !== player.id) {
      if (ack) ack({ ok: false, error: "Only host can start." });
      return;
    }
    if (room.players.length < 2) { if (ack) ack({ ok: false, error: "Need at least 2 players." }); return; }
    if (room.players.some(function (p) { return !p.ready; })) {
      if (ack) ack({ ok: false, error: "Not everyone is ready." });
      return;
    }
    if (ack) ack({ ok: true });
    startGame(room);
  });

  // ----- DELETE ROOM (host only, pre-game) -----
  socket.on("delete-room", function (_payload, ack) {
    const room = getRoomBySocket(socket.id);
    if (!room) return;
    const player = playerBySocket(room, socket.id);
    if (!player || room.hostId !== player.id) {
      if (ack) ack({ ok: false, error: "Only host can delete." });
      return;
    }
    if (room.started) { if (ack) ack({ ok: false, error: "Cannot delete after start." }); return; }
    if (ack) ack({ ok: true });
    deleteRoom(room.code, "host deleted room");
  });

  // ----- LEAVE ROOM -----
  socket.on("leave-room", function () {
    playerLeave(socket.id, "manual");
  });

  // ----- ROLL DICE -----
  socket.on("roll-dice", function (_payload, ack) {
    if (rateLimited(socket, ACTION_WINDOW_MS)) return;
    const room = getRoomBySocket(socket.id);
    if (!room || !room.started || room.finished) return;
    const player = playerBySocket(room, socket.id);
    if (!player || player.finished) return;
    if (room.currentColor !== player.color) return;
    if (room.diceValue !== null) return; // already rolled, must move

    const value = rollDice();
    room.diceValue = value;
    room.diceHistory.push({ color: player.color, value: value, ts: Date.now() });
    if (room.diceHistory.length > 50) room.diceHistory.shift();

    // reset turn timer so player has time to move
    clearTurnTimer(room);
    room.turnStartedAt = Date.now();
    room.turnTimer = setTimeout(function () { onTurnTimeout(room); }, TURN_SECONDS * 1000);

    emitRoom(room, "dice-rolled", { value: value, color: player.color, playerId: player.id });

    // Always acknowledge the roll request so the client never hangs waiting.
    if (ack) ack({ ok: true, value: value });

    // Check if the player has any legal move; if not, end turn (but a 6 still grants extra)
    const moves = legalMoves(player, value);
    if (moves.length === 0) {
      // no legal move -> advance
      // If 6 but no move possible (e.g. all tokens home/finished and can't enter), still pass.
      room.diceValue = null;
      const extra = (value === 6);
      if (value === 6) room.consecutiveSixes++;
      // three sixes -> forfeit turn
      if (room.consecutiveSixes >= 3) {
        room.consecutiveSixes = 0;
        advanceTurn(room, false);
      } else {
        advanceTurn(room, extra);
      }
    } else {
      broadcastGameState(room);
    }
  });

  // ----- MOVE TOKEN -----
  socket.on("move-token", function (payload, ack) {
    if (rateLimited(socket, ACTION_WINDOW_MS)) return;
    const room = getRoomBySocket(socket.id);
    if (!room || !room.started || room.finished) return;
    const player = playerBySocket(room, socket.id);
    if (!player || player.finished) return;
    if (room.currentColor !== player.color) return;
    if (room.diceValue === null) return;
    const idx = parseInt(payload && payload.tokenIndex, 10);
    if (!(idx >= 0 && idx <= 3)) return;

    const dice = room.diceValue;
    const legal = legalMoves(player, dice);
    if (legal.indexOf(idx) === -1) {
      if (ack) ack({ ok: false, error: "Illegal move." });
      return;
    }
    const pos = player.tokens[idx];
    let newPos;
    if (pos === -1) newPos = 0;
    else newPos = pos + dice;

    // apply capture (server-side)
    const captured = computeCapture(room, player, idx, newPos);
    if (captured) {
      captured.forEach(function (c) {
        c.player.tokens[c.tokenIndex] = -1;
        player.captures++;
      });
    }

    player.tokens[idx] = newPos;
    player.moves++;
    room.diceValue = null;

    // Determine extra turn
    let extra = false;
    if (dice === 6) { room.consecutiveSixes++; extra = true; }
    else room.consecutiveSixes = 0;

    if (captured) extra = true;

    // Did the token reach home (58)?
    if (newPos === 58) {
      extra = true;
      // If all tokens finished -> assign rank
      const allHome = player.tokens.every(function (t) { return t === 58; });
      if (allHome) {
        player.finished = true;
        player.rank = room.winnerOrder.length + 1;
        if (room.winnerOrder.indexOf(player.id) === -1) room.winnerOrder.push(player.id);
      }
    }

    // Three consecutive sixes -> lose turn
    if (room.consecutiveSixes >= 3) {
      room.consecutiveSixes = 0;
      extra = false;
    }

    if (ack) ack({ ok: true });
    broadcastGameState(room);

    // Check end condition
    const active = activePlayers(room);
    if (room.winnerOrder.length >= room.players.length - 1 || active.length <= 1) {
      endGame(room);
      return;
    }
    if (player.finished) {
      // finished players still grant extra turn but skip to next
      advanceTurn(room, false);
      return;
    }

    advanceTurn(room, extra);
  });

  // ----- CHAT -----
  socket.on("send-chat", function (payload) {
    if (rateLimited(socket, CHAT_WINDOW_MS)) return;
    const room = getRoomBySocket(socket.id);
    if (!room) return;
    let name = "Spectator";
    let color = "purple";
    let isWinner = false;
    if (room.spectators.has(socket.id)) {
      name = "Spectator";
      color = "purple";
    } else {
      const player = playerBySocket(room, socket.id);
      if (!player) return;
      name = player.name;
      color = player.color;
      isWinner = !!player.finished;
    }
    const text = String((payload && payload.message) || "").trim().slice(0, MAX_CHAT_MSG_LEN);
    if (!text) return;
    emitChat(room, { playerName: name, color: color, message: text, timestamp: Date.now(), winner: isWinner });
  });

  // ----- DISCONNECT -----
  socket.on("disconnect", function () {
    lastAction.delete(socket.id);
    playerLeave(socket.id, "disconnect");
  });

  // heartbeat to update lastSeen
  socket.on("pong-heartbeat", function () {
    const room = getRoomBySocket(socket.id);
    if (room) {
      const p = playerBySocket(room, socket.id);
      if (p) p.lastSeen = Date.now();
    }
  });
});

// -----------------------------------------------------------------
// Periodic cleanup of stale rooms
// -----------------------------------------------------------------
setInterval(function () {
  const now = Date.now();
  rooms.forEach(function (room, code) {
    if (!room.started) {
      // remove rooms idle for > 2 hours with no activity
      if (now - room.createdAt > 2 * 60 * 60 * 1000 && room.players.length === 0) {
        deleteRoom(code, "idle");
      }
    }
  });
}, 5 * 60 * 1000).unref();

// -----------------------------------------------------------------
// Start
// -----------------------------------------------------------------
const PORT = process.env.PORT || 3000;
server.listen(PORT, function () {
  console.log("Ludo Online server running on http://localhost:" + PORT);
});

module.exports = { app, server, io };

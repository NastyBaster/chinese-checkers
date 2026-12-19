// Chinese checkers room server: one Durable Object, one fixed room, WebSocket hibernation.
// The rules engine below is the same code the page runs, generated from index.html.

/* ============================================================
   Rules engine — pure, no DOM. Shared by the page and the room server.
   Cube coordinates (x,y,z), x+y+z = 0.  Board = hexagon radius 4
   plus six 10-hole triangles. 121 holes.
   ============================================================ */
(function (global) {
  'use strict';

  var S3 = Math.sqrt(3), HY = S3 / 2;
  var DIRS = [[1,-1,0],[1,0,-1],[0,1,-1],[-1,1,0],[-1,0,1],[0,-1,1]];

  function k(x, y, z) { return x + ',' + y + ',' + z; }

  var CELLS = [];
  for (var x = -9; x <= 9; x++) {
    for (var y = -9; y <= 9; y++) {
      var z = -x - y;
      var hex = Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) <= 4;
      var arm = (x >= 5 && y >= -4 && z >= -4) || (y >= 5 && x >= -4 && z >= -4) ||
                (z >= 5 && x >= -4 && y >= -4) || (x <= -5 && y <= 4 && z <= 4) ||
                (y <= -5 && x <= 4 && z <= 4) || (z <= -5 && x <= 4 && y <= 4);
      if (hex || arm) CELLS.push({ x: x, y: y, z: z, k: k(x, y, z), X: x + z / 2, Y: HY * z });
    }
  }
  var CELL_BY_KEY = {};
  CELLS.forEach(function (c) { CELL_BY_KEY[c.k] = c; });

  function armName(c) {
    if (c.x >= 5) return '+x';
    if (c.x <= -5) return '-x';
    if (c.y >= 5) return '+y';
    if (c.y <= -5) return '-y';
    if (c.z >= 5) return '+z';
    if (c.z <= -5) return '-z';
    return null;
  }

  /* Six home triangles, ordered clockwise from the top of the board. */
  var byArm = {};
  CELLS.forEach(function (c) {
    var a = armName(c);
    if (a) (byArm[a] = byArm[a] || []).push(c);
  });
  var TRIS = Object.keys(byArm).map(function (name) {
    var cs = byArm[name];
    var cx = cs.reduce(function (s, c) { return s + c.X; }, 0) / cs.length;
    var cy = cs.reduce(function (s, c) { return s + c.Y; }, 0) / cs.length;
    return { name: name, cells: cs, cx: cx, cy: cy, ang: Math.atan2(cx, -cy) };
  }).sort(function (a, b) { return a.ang - b.ang; }).map(function (t, i) {
    t.index = i;
    t.cellKeys = t.cells.map(function (c) { return c.k; });
    return t;
  });

  var TRI_OF = {};
  TRIS.forEach(function (t) { t.cellKeys.forEach(function (kk) { TRI_OF[kk] = t.index; }); });

  function neighbour(c, d) { return CELL_BY_KEY[k(c.x + d[0], c.y + d[1], c.z + d[2])]; }
  function opposite(tri) { return (tri + 3) % 6; }

  /* Fair seat selection: spread the players as evenly as possible round the star.
     2 -> opposite triangles, 3 -> alternating, and so on. */
  function seatTris(n) {
    var out = [];
    for (var i = 0; i < n; i++) out.push(Math.round(i * 6 / n) % 6);
    return out;
  }

  function newGame(n) {
    var tris = seatTris(n);
    var players = tris.map(function (tri, i) {
      return { index: i, tri: tri, home: opposite(tri) };
    });
    var board = {};
    players.forEach(function (p) {
      TRIS[p.tri].cellKeys.forEach(function (kk) { board[kk] = p.index; });
    });
    return { n: n, players: players, board: board, turn: 0, winner: null, moves: 0, last: null };
  }

  function clone(s) {
    var board = {}, kk;
    for (kk in s.board) board[kk] = s.board[kk];
    return {
      n: s.n,
      players: s.players.map(function (p) { return { index: p.index, tri: p.tri, home: p.home }; }),
      board: board,
      turn: s.turn,
      winner: s.winner,
      moves: s.moves,
      last: s.last ? { from: s.last.from, to: s.last.to, path: s.last.path.slice(), mover: s.last.mover } : null
    };
  }

  /* Every hole reachable from `fromKey`: adjacent steps plus all legal jump
     chains. Returns { destKey: [path of keys] } with shortest paths. */
  function legalPaths(board, fromKey) {
    var from = CELL_BY_KEY[fromKey];
    var out = {};
    if (!from) return out;

    for (var i = 0; i < DIRS.length; i++) {
      var t = neighbour(from, DIRS[i]);
      if (t && board[t.k] === undefined) out[t.k] = [fromKey, t.k];
    }

    var seen = {}; seen[fromKey] = true;
    var queue = [{ at: fromKey, path: [fromKey] }];
    while (queue.length) {
      var cur = queue.shift();
      var c = CELL_BY_KEY[cur.at];
      for (var j = 0; j < DIRS.length; j++) {
        var d = DIRS[j];
        var mid = neighbour(c, d);
        if (!mid || board[mid.k] === undefined) continue;
        var dest = CELL_BY_KEY[k(c.x + 2 * d[0], c.y + 2 * d[1], c.z + 2 * d[2])];
        if (!dest || board[dest.k] !== undefined || seen[dest.k]) continue;
        seen[dest.k] = true;
        var path = cur.path.concat(dest.k);
        out[dest.k] = path;
        queue.push({ at: dest.k, path: path });
      }
    }
    return out;
  }

  function hasWon(s, playerIndex) {
    var keys = TRIS[s.players[playerIndex].home].cellKeys;
    for (var i = 0; i < keys.length; i++) if (s.board[keys[i]] !== playerIndex) return false;
    return true;
  }

  function homeCount(s, playerIndex) {
    var keys = TRIS[s.players[playerIndex].home].cellKeys, n = 0;
    for (var i = 0; i < keys.length; i++) if (s.board[keys[i]] === playerIndex) n++;
    return n;
  }

  /* Authoritative move check. from/to are hole keys; the whole jump chain is
     re-derived here, so a client cannot claim a route it did not have. */
  function applyMove(s, from, to) {
    if (s.winner !== null) return { ok: false, error: 'The game is over.' };
    if (!CELL_BY_KEY[from]) return { ok: false, error: 'No such hole.' };
    if (!CELL_BY_KEY[to]) return { ok: false, error: 'No such hole.' };
    var mover = s.board[from];
    if (mover === undefined) return { ok: false, error: 'There is no piece there.' };
    if (mover !== s.turn) return { ok: false, error: 'That piece is not yours to move.' };
    var paths = legalPaths(s.board, from);
    var path = paths[to];
    if (!path) return { ok: false, error: 'That move is not legal.' };

    var next = clone(s);
    delete next.board[from];
    next.board[to] = mover;
    next.last = { from: from, to: to, path: path, mover: mover };
    next.moves++;
    if (hasWon(next, mover)) next.winner = mover;
    else next.turn = (s.turn + 1) % s.n;
    return { ok: true, state: next, path: path };
  }

  global.CCEngine = {
    S3: S3, DIRS: DIRS, CELLS: CELLS, CELL_BY_KEY: CELL_BY_KEY, TRIS: TRIS, TRI_OF: TRI_OF,
    seatTris: seatTris, newGame: newGame, clone: clone, legalPaths: legalPaths,
    applyMove: applyMove, hasWon: hasWon, homeCount: homeCount, opposite: opposite, key: k
  };
})(typeof window !== 'undefined' ? window : globalThis);

/* ============================================================
   The room. One Durable Object per game, one fixed room name.
   WebSocket Hibernation API: an idle room holds no billable time.
   ============================================================ */
var E = globalThis.CCEngine;
var ROOM_NAME = 'family';
var SEAT_COUNT = 6;

function jsonResponse(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' }
  });
}

function emptyRoom() {
  var seats = [];
  for (var i = 0; i < SEAT_COUNT; i++) seats.push(null);
  return { seats: seats, host: null, phase: 'lobby', locked: false, order: [], game: null, v: 0 };
}

function newToken() {
  var b = new Uint8Array(18);
  crypto.getRandomValues(b);
  var s = '';
  for (var i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, '0');
  return s;
}

export default {
  async fetch(request, env) {
    var url = new URL(request.url);
    if (url.pathname === '/ws') {
      if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
        return jsonResponse({ error: 'expected a websocket upgrade' }, 426);
      }
      var id = env.ROOM.idFromName(ROOM_NAME);
      return env.ROOM.get(id).fetch(request);
    }
    if (url.pathname === '/health') return jsonResponse({ ok: true, room: ROOM_NAME });
    return jsonResponse({ name: 'chinese-checkers-room', room: ROOM_NAME, connect: '/ws' });
  }
};

export class GameRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.room = null;
    var self = this;
    ctx.blockConcurrencyWhile(async function () {
      var saved = await ctx.storage.get('room');
      self.room = saved || emptyRoom();
    });
  }

  /* The socket upgrade. acceptWebSocket is the hibernation path: the room can be
     evicted and wake up with its sockets and state intact. */
  async fetch(request) {
    if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
      return jsonResponse({ error: 'expected a websocket upgrade' }, 426);
    }
    var pair = new WebSocketPair();
    var client = pair[0];
    var server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ seat: null });
    this.sendTo(server, this.stateFor(server));
    return new Response(null, { status: 101, webSocket: client });
  }

  async save() {
    this.room.v++;
    await this.ctx.storage.put('room', this.room);
  }

  /* ---------- sockets ---------- */
  seatOf(ws) {
    var a = ws.deserializeAttachment();
    return a && typeof a.seat === 'number' ? a.seat : null;
  }

  socketsForSeat(seat) {
    var out = [];
    var list = this.ctx.getWebSockets();
    for (var i = 0; i < list.length; i++) if (this.seatOf(list[i]) === seat) out.push(list[i]);
    return out;
  }

  stateFor(ws) {
    var r = this.room;
    var seat = this.seatOf(ws);
    var seats = [];
    for (var i = 0; i < SEAT_COUNT; i++) {
      var s = r.seats[i];
      if (!s) { seats.push(null); continue; }
      var pIdx = r.order.indexOf(i);
      seats.push({
        seat: i,
        connected: this.socketsForSeat(i).length > 0,
        isHost: r.host === i,
        player: pIdx >= 0 ? pIdx : null
      });
    }
    var taken = 0;
    for (var j = 0; j < SEAT_COUNT; j++) if (r.seats[j]) taken++;
    return {
      t: 'state',
      v: r.v,
      phase: r.phase,
      locked: r.locked,
      host: r.host,
      seats: seats,
      taken: taken,
      order: r.order,
      game: r.game,
      you: {
        seat: seat,
        player: seat === null ? null : (r.order.indexOf(seat) >= 0 ? r.order.indexOf(seat) : null),
        isHost: seat !== null && r.host === seat,
        canStart: seat !== null && r.host === seat && taken >= 2 && r.phase === 'lobby',
        canJoin: !r.locked && taken < SEAT_COUNT
      }
    };
  }

  broadcast() {
    var list = this.ctx.getWebSockets();
    for (var i = 0; i < list.length; i++) {
      try { list[i].send(JSON.stringify(this.stateFor(list[i]))); } catch (e) { /* socket gone */ }
    }
  }

  sendTo(ws, obj) {
    try { ws.send(JSON.stringify(obj)); } catch (e) { /* socket gone */ }
  }

  /* ---------- hibernation handlers ---------- */
  async webSocketMessage(ws, message) {
    var msg;
    try { msg = JSON.parse(typeof message === 'string' ? message : new TextDecoder().decode(message)); }
    catch (e) { return this.sendTo(ws, { t: 'error', message: 'Unreadable message.' }); }

    if (msg.t === 'join') return this.onJoin(ws, msg);
    if (msg.t === 'start') return this.onStart(ws);
    if (msg.t === 'move') return this.onMove(ws, msg);
    if (msg.t === 'reset') return this.onReset(ws);
    if (msg.t === 'hello') return this.sendTo(ws, this.stateFor(ws));
    return this.sendTo(ws, { t: 'error', message: 'Unknown message.' });
  }

  async webSocketClose(ws) {
    this.broadcast();
  }

  async webSocketError(ws) {
    this.broadcast();
  }

  /* ---------- messages ---------- */
  async onJoin(ws, msg) {
    var r = this.room;
    // A socket that already holds a seat keeps it: joining twice must never
    // consume a second seat.
    var held = this.seatOf(ws);
    if (held !== null && r.seats[held]) {
      this.sendTo(ws, this.stateFor(ws));
      this.sendTo(ws, { t: 'seat', seat: held, token: r.seats[held].token });
      return;
    }
    var token = typeof msg.token === 'string' ? msg.token : '';
    var seat = null, i;

    if (token) {
      for (i = 0; i < SEAT_COUNT; i++) if (r.seats[i] && r.seats[i].token === token) { seat = i; break; }
    }
    if (seat === null && !r.locked) {
      for (i = 0; i < SEAT_COUNT; i++) if (!r.seats[i]) { seat = i; break; }
      if (seat !== null) {
        r.seats[seat] = { token: token || newToken(), since: Date.now() };
        if (r.host === null) r.host = seat;
      }
    }

    if (seat === null) {
      ws.serializeAttachment({ seat: null });
      this.sendTo(ws, this.stateFor(ws));
      this.sendTo(ws, { t: 'notice', message: r.locked ? 'The game is under way. You are watching.' : 'All six seats are taken. You are watching.' });
      return;
    }

    // A returning player takes over the seat; the old socket is dropped.
    var old = this.socketsForSeat(seat);
    for (i = 0; i < old.length; i++) { try { old[i].close(4000, 'replaced'); } catch (e) {} }

    ws.serializeAttachment({ seat: seat });
    await this.save();
    this.sendTo(ws, this.stateFor(ws));
    this.sendTo(ws, { t: 'seat', seat: seat, token: r.seats[seat].token });
    this.broadcast();
  }

  async onStart(ws) {
    var r = this.room;
    var seat = this.seatOf(ws);
    if (seat === null) return this.sendTo(ws, { t: 'error', message: 'Take a seat before starting.' });
    if (r.host !== seat) return this.sendTo(ws, { t: 'error', message: 'Only the host can start the game.' });
    if (r.phase !== 'lobby') return this.sendTo(ws, { t: 'error', message: 'The game has already started.' });
    var taken = [];
    for (var i = 0; i < SEAT_COUNT; i++) if (r.seats[i]) taken.push(i);
    if (taken.length < 2) return this.sendTo(ws, { t: 'error', message: 'Two players at least.' });

    r.order = taken;
    r.game = E.newGame(taken.length);
    r.phase = 'playing';
    r.locked = true;
    await this.save();
    this.broadcast();
  }

  async onMove(ws, msg) {
    var r = this.room;
    var seat = this.seatOf(ws);
    if (seat === null) return this.sendTo(ws, { t: 'error', message: 'You are watching, not playing.' });
    if (r.phase !== 'playing') return this.sendTo(ws, { t: 'error', message: 'The game is not running.' });
    var pIdx = r.order.indexOf(seat);
    if (pIdx < 0) return this.sendTo(ws, { t: 'error', message: 'You have no seat in this game.' });
    if (r.game.turn !== pIdx) return this.sendTo(ws, { t: 'error', message: 'It is not your turn.' });

    var res = E.applyMove(r.game, String(msg.from || ''), String(msg.to || ''));
    if (!res.ok) return this.sendTo(ws, { t: 'error', message: res.error });

    r.game = res.state;
    if (r.game.winner !== null) r.phase = 'over';
    await this.save();
    this.broadcast();
  }

  async onReset(ws) {
    var r = this.room;
    var seat = this.seatOf(ws);
    if (seat === null) return this.sendTo(ws, { t: 'error', message: 'Only players can start a new game.' });
    r.seats = emptyRoom().seats;
    r.host = null;
    r.phase = 'lobby';
    r.locked = false;
    r.order = [];
    r.game = null;
    await this.save();
    var list = this.ctx.getWebSockets();
    for (var i = 0; i < list.length; i++) {
      list[i].serializeAttachment({ seat: null });
      this.sendTo(list[i], { t: 'seats-freed' });
    }
    this.broadcast();
  }
}

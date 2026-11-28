'use strict';

const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const engine = require('./engine');
const bots = require('./bots');

const PORT = Number(process.env.PORT) || 3000;
const ROUND_MS = (Number(process.env.ROUND_SECONDS) || 30) * 1000;
const RECONNECT_GRACE_MS = (Number(process.env.RECONNECT_SECONDS) || 60) * 1000;
const BOT_MIN_DELAY_MS = Number(process.env.BOT_MIN_DELAY_MS ?? 800);
const BOT_MAX_DELAY_MS = Number(process.env.BOT_MAX_DELAY_MS ?? 3000);
const MAX_NAME_LENGTH = 20;

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));
app.get('/healthz', (req, res) => res.send('ok'));

/*
 * Session = one player identity.
 *  - token: secret, kept in the browser's localStorage, used to resume after a
 *    dropped connection. Never shown to other players.
 *  - id: public id, used in the lobby so others can challenge you.
 *
 * The server never trusts the client to say which player it is: the seat is
 * always looked up from the session attached to the socket.
 *
 * Match seats are either { type: 'human', token } or { type: 'bot', bot }.
 */
const sessions = new Map(); // token -> { token, id, name, socketId, inLobby, matchId, challenging, cleanupTimer }
const sessionsById = new Map(); // public id -> session
const matches = new Map(); // matchId -> match

// ---------- helpers ----------

const reply = (ack, payload) => {
  if (typeof ack === 'function') ack(payload);
};

function cleanName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH);
}

const isConnected = (s) => Boolean(s && s.socketId);
const isAvailable = (s) => Boolean(s && s.inLobby && !s.matchId && s.socketId);

function notice(session, message) {
  if (isConnected(session)) io.to(session.socketId).emit('notice', message);
}

// ---------- seats ----------

function seatOf(match, session) {
  return match.seats.findIndex((p) => p.type === 'human' && p.token === session.token);
}

function seatConnected(match, seat) {
  const p = match.seats[seat];
  return p.type === 'bot' || isConnected(sessions.get(p.token));
}

function humans(match) {
  return match.seats.filter((p) => p.type === 'human').map((p) => sessions.get(p.token)).filter(Boolean);
}

// ---------- state sent to each player ----------

function lobbyView(session) {
  const players = [];
  for (const other of sessions.values()) {
    if (other === session || !other.inLobby || !other.socketId) continue;
    players.push({
      id: other.id,
      name: other.name,
      status: other.matchId ? 'playing' : 'available',
      challengedYou: other.challenging === session.id,
      youChallenged: session.challenging === other.id,
    });
  }
  players.sort((a, b) => a.name.localeCompare(b.name));
  const target = session.challenging && sessionsById.get(session.challenging);
  return {
    players,
    bots: bots.list.map(({ id, name, description }) => ({ id, name, description })),
    challenging: target ? { id: target.id, name: target.name } : null,
  };
}

function stateFor(session) {
  const base = { name: session.name, id: session.id };
  if (session.matchId && matches.has(session.matchId)) {
    const match = matches.get(session.matchId);
    const seat = seatOf(match, session);
    const other = 1 - seat;
    const view = engine.viewFor(match.game, seat);
    view.opponent.isBot = match.seats[other].type === 'bot';
    view.opponent.connected = seatConnected(match, other);
    view.opponent.left = match.left[other];
    return {
      ...base,
      phase: 'match',
      ...view,
      roundMs: ROUND_MS,
      roundEndsInMs: match.deadline ? Math.max(0, match.deadline - Date.now()) : null,
      rematch: { you: match.rematch[seat], opponent: match.rematch[other] },
    };
  }
  if (session.inLobby) return { ...base, phase: 'lobby', ...lobbyView(session) };
  return { ...base, phase: 'idle' };
}

function pushState(session) {
  if (isConnected(session)) io.to(session.socketId).emit('state', stateFor(session));
}

function pushMatch(match) {
  for (const s of humans(match)) pushState(s);
}

/** Redraw the lobby for everyone in it (small scale: simply resend to all). */
function pushLobby() {
  for (const s of sessions.values()) if (s.inLobby && !s.matchId) pushState(s);
}

// ---------- challenges ----------

/** Remove every challenge to or from this player, telling challengers why. */
function dropChallenges(session, why) {
  session.challenging = null;
  for (const other of sessions.values()) {
    if (other.challenging === session.id) {
      other.challenging = null;
      if (why) notice(other, why);
    }
  }
}

// ---------- matches ----------

function startMatch(seats) {
  const names = seats.map((p) => (p.type === 'bot' ? p.bot.name : sessions.get(p.token).name));
  const match = {
    id: crypto.randomUUID(),
    game: engine.createGame(names),
    seats,
    left: [false, false],
    rematch: [false, false],
    deadline: null,
    roundTimer: null,
    forfeitTimers: [null, null],
    botTimers: [null, null],
  };
  matches.set(match.id, match);
  for (const s of humans(match)) {
    s.matchId = match.id;
    dropChallenges(s, `${s.name} started another game.`);
  }
  startRoundClock(match);
  pushMatch(match);
  pushLobby(); // others now see these players as "in a game"
  return match;
}

function stopRoundClock(match) {
  clearTimeout(match.roundTimer);
  match.botTimers.forEach(clearTimeout);
  match.roundTimer = null;
  match.deadline = null;
}

/**
 * Each round has a time limit; a player who has not bid when it runs out
 * bids 0. The clock pauses while a human player is disconnected, so a short
 * signal drop on a phone does not cost a round.
 */
function startRoundClock(match) {
  stopRoundClock(match);
  if (match.game.status !== 'playing') return;
  if (![0, 1].every((seat) => seatConnected(match, seat))) return;
  match.deadline = Date.now() + ROUND_MS;
  match.roundTimer = setTimeout(() => {
    match.roundTimer = null;
    if (!matches.has(match.id)) return;
    engine.forceResolve(match.game);
    afterRound(match);
  }, ROUND_MS);
  scheduleBots(match);
}

/** Bots "think" for a moment so the game feels natural, then bid. */
function scheduleBots(match) {
  match.seats.forEach((p, seat) => {
    if (p.type !== 'bot') return;
    if (match.game.players[seat].bid !== null) return;
    const spread = Math.max(0, BOT_MAX_DELAY_MS - BOT_MIN_DELAY_MS);
    const delay = Math.min(BOT_MIN_DELAY_MS + Math.random() * spread, ROUND_MS / 2);
    match.botTimers[seat] = setTimeout(() => botBid(match, seat), delay);
  });
}

function botBid(match, seat) {
  if (!matches.has(match.id) || match.game.status !== 'playing') return;
  const player = match.game.players[seat];
  if (player.bid !== null) return;
  let bid = 0;
  try {
    bid = match.seats[seat].bot.decide(engine.viewFor(match.game, seat));
  } catch (err) {
    console.error('bot error:', err);
  }
  // A buggy bot must never break the game: force a legal bid.
  bid = Number.isInteger(bid) ? Math.max(0, Math.min(player.coins, bid)) : 0;
  const result = engine.submitBid(match.game, seat, bid);
  if (result.ok && result.roundResult) afterRound(match);
  else pushMatch(match);
}

function afterRound(match) {
  if (match.game.status === 'playing') {
    startRoundClock(match);
  } else {
    stopRoundClock(match);
    // Bots are always up for a rematch.
    match.seats.forEach((p, seat) => { if (p.type === 'bot') match.rematch[seat] = true; });
  }
  pushMatch(match);
}

/** A player leaves their match for good (forfeits if it is still running). */
function leaveMatch(session) {
  const match = matches.get(session.matchId);
  session.matchId = null;
  if (!match) return;
  const seat = seatOf(match, session);
  match.left[seat] = true;
  match.rematch = [false, false];
  clearTimeout(match.forfeitTimers[seat]);
  engine.forfeit(match.game, seat);
  stopRoundClock(match);
  const everyHumanLeft = match.seats.every((p, i) => p.type === 'bot' || match.left[i]);
  if (everyHumanLeft) {
    match.forfeitTimers.forEach(clearTimeout);
    matches.delete(match.id);
  } else {
    pushMatch(match);
  }
}

function removeSession(session) {
  clearTimeout(session.cleanupTimer);
  if (session.matchId) leaveMatch(session);
  dropChallenges(session, `${session.name} went offline.`);
  sessions.delete(session.token);
  sessionsById.delete(session.id);
  pushLobby();
}

// ---------- connections ----------

io.on('connection', (socket) => {
  let session = null;

  // True only while this socket is the one attached to the session
  // (if the same player opens a second tab, the newest tab wins).
  const active = () => session && session.socketId === socket.id && sessions.has(session.token);

  function attach(s) {
    if (s.socketId && s.socketId !== socket.id) io.to(s.socketId).emit('replaced');
    session = s;
    s.socketId = socket.id;
    clearTimeout(s.cleanupTimer);
    s.cleanupTimer = null;

    const match = s.matchId && matches.get(s.matchId);
    if (match) {
      const seat = seatOf(match, s);
      clearTimeout(match.forfeitTimers[seat]);
      match.forfeitTimers[seat] = null;
      if (!match.roundTimer) startRoundClock(match);
      pushMatch(match);
    }
    pushState(s);
    pushLobby();
  }

  // Returning player: { token } -> same session (and seat) as before.
  socket.on('resume', (data, ack) => {
    const s = data && typeof data.token === 'string' ? sessions.get(data.token) : null;
    if (!s) return reply(ack, { ok: false });
    attach(s);
    reply(ack, { ok: true, name: s.name });
  });

  // Enter the lobby with a name (also used to change your name).
  socket.on('join', (data, ack) => {
    const name = cleanName(data && data.name);
    if (!name) return reply(ack, { ok: false, error: `Please enter a name (1–${MAX_NAME_LENGTH} characters).` });
    if (active() && session.matchId) return reply(ack, { ok: false, error: 'Finish or leave your game first.' });

    if (!active()) {
      const s = {
        token: crypto.randomUUID(),
        id: crypto.randomUUID().slice(0, 8),
        name,
        socketId: null,
        inLobby: false,
        matchId: null,
        challenging: null,
        cleanupTimer: null,
      };
      sessions.set(s.token, s);
      sessionsById.set(s.id, s);
      attach(s);
    }
    session.name = name;
    session.inLobby = true;
    pushLobby();
    reply(ack, { ok: true, token: session.token, name });
  });

  socket.on('leaveLobby', (data, ack) => {
    if (!active() || session.matchId) return reply(ack, { ok: false });
    session.inLobby = false;
    dropChallenges(session, `${session.name} left the lobby.`);
    pushState(session);
    pushLobby();
    reply(ack, { ok: true });
  });

  socket.on('challenge', (data, ack) => {
    if (!active() || !isAvailable(session)) return reply(ack, { ok: false, error: 'You cannot challenge right now.' });
    const target = data && sessionsById.get(data.id);
    if (!target || target === session) return reply(ack, { ok: false, error: 'That player is not here any more.' });
    if (!isAvailable(target)) return reply(ack, { ok: false, error: `${target.name} is busy right now.` });
    if (target.challenging === session.id) {
      // They already challenged us: treat as accepting.
      startMatch([{ type: 'human', token: target.token }, { type: 'human', token: session.token }]);
      return reply(ack, { ok: true });
    }
    session.challenging = target.id;
    notice(target, `${session.name} challenges you!`);
    pushLobby();
    reply(ack, { ok: true });
  });

  socket.on('cancelChallenge', (data, ack) => {
    if (!active()) return reply(ack, { ok: false });
    session.challenging = null;
    pushLobby();
    reply(ack, { ok: true });
  });

  // Answer a challenge: { id: challengerId, accept: true|false }
  socket.on('respond', (data, ack) => {
    if (!active() || !isAvailable(session)) return reply(ack, { ok: false });
    const challenger = data && sessionsById.get(data.id);
    if (!challenger || challenger.challenging !== session.id) {
      pushLobby();
      return reply(ack, { ok: false, error: 'That challenge is no longer open.' });
    }
    if (!data.accept) {
      challenger.challenging = null;
      notice(challenger, `${session.name} declined your challenge.`);
      pushLobby();
      return reply(ack, { ok: true });
    }
    if (!isAvailable(challenger)) {
      challenger.challenging = null;
      pushLobby();
      return reply(ack, { ok: false, error: `${challenger.name} is no longer available.` });
    }
    startMatch([{ type: 'human', token: challenger.token }, { type: 'human', token: session.token }]);
    reply(ack, { ok: true });
  });

  socket.on('playBot', (data, ack) => {
    if (!active() || !isAvailable(session)) return reply(ack, { ok: false, error: 'You cannot start a game right now.' });
    const bot = bots.get(data && data.id);
    if (!bot) return reply(ack, { ok: false, error: 'Unknown bot.' });
    startMatch([{ type: 'human', token: session.token }, { type: 'bot', bot }]);
    reply(ack, { ok: true });
  });

  socket.on('bid', (data, ack) => {
    if (!active() || !session.matchId) return reply(ack, { ok: false, error: 'You are not in a game.' });
    const match = matches.get(session.matchId);
    const result = engine.submitBid(match.game, seatOf(match, session), data && data.bid);
    if (!result.ok) return reply(ack, result);
    reply(ack, { ok: true });
    if (result.roundResult) afterRound(match);
    else pushMatch(match); // lets the opponent see "has bid"
  });

  socket.on('rematch', (data, ack) => {
    if (!active() || !session.matchId) return reply(ack, { ok: false });
    const match = matches.get(session.matchId);
    if (match.game.status !== 'finished' || match.left.some(Boolean)) {
      return reply(ack, { ok: false, error: 'A rematch is not possible right now.' });
    }
    match.rematch[seatOf(match, session)] = true;
    if (match.rematch.every(Boolean)) {
      engine.resetGame(match.game);
      match.rematch = [false, false];
      startRoundClock(match);
    }
    pushMatch(match);
    reply(ack, { ok: true });
  });

  // Leave the current match (forfeits a running game) and go back to the lobby.
  socket.on('leaveMatch', (data, ack) => {
    if (!active() || !session.matchId) return reply(ack, { ok: false });
    leaveMatch(session);
    session.inLobby = true;
    pushState(session);
    pushLobby();
    reply(ack, { ok: true });
  });

  socket.on('disconnect', () => {
    if (!active()) return; // an older tab, or never joined
    const s = session;
    s.socketId = null;

    const match = s.matchId && matches.get(s.matchId);
    if (match) {
      const seat = seatOf(match, s);
      stopRoundClock(match); // pause while someone is away
      pushMatch(match);
      // Not back in time: forfeit and give up the seat.
      match.forfeitTimers[seat] = setTimeout(() => {
        if (!isConnected(s)) removeSession(s);
      }, RECONNECT_GRACE_MS);
    } else {
      dropChallenges(s, `${s.name} went offline.`);
      s.cleanupTimer = setTimeout(() => {
        if (!isConnected(s)) removeSession(s);
      }, RECONNECT_GRACE_MS);
    }
    pushLobby();
  });
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`MORQ running on http://localhost:${PORT}`));
}

module.exports = { app, server, io, sessions, matches };

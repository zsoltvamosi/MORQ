'use strict';

/**
 * MORQ game rules. No networking in here: just plain functions on a plain
 * game object, so the same rules can run on the server, in tests, or in an
 * offline simulator for bots.
 *
 * Seats are 0 and 1. Each round both players secretly bid coins.
 *  - Higher bid wins the round (+1 score). BOTH players pay what they bid.
 *  - Equal bids: nobody pays, nobody scores, but the round still counts.
 *  - First to `winScore` wins. After `maxRounds` without a winner: draw.
 */

const DEFAULT_RULES = Object.freeze({
  startingCoins: 100,
  winScore: 5,
  maxRounds: 15,
});

function newPlayer(name, rules) {
  return { name, coins: rules.startingCoins, score: 0, bid: null };
}

function createGame(names, rules = {}) {
  const r = { ...DEFAULT_RULES, ...rules };
  return {
    rules: r,
    players: [newPlayer(names[0], r), newPlayer(names[1], r)],
    round: 0, // number of completed rounds
    history: [], // [{ round, bids: [a, b], winner: 0 | 1 | null }]
    status: 'playing', // 'playing' | 'finished'
    winner: null, // 0 | 1 | null (null + finished = draw)
    endReason: null, // 'score' | 'rounds' | 'forfeit'
  };
}

/** Returns an error message, or null if the bid is allowed. */
function validateBid(game, seat, bid) {
  if (game.status !== 'playing') return 'The game is over.';
  if (seat !== 0 && seat !== 1) return 'Invalid seat.';
  if (typeof bid !== 'number' || !Number.isInteger(bid)) return 'Your bid must be a whole number.';
  if (bid < 0) return 'Your bid cannot be negative.';
  const player = game.players[seat];
  if (bid > player.coins) return 'Your bid exceeds your available coins.';
  if (player.bid !== null) return 'You have already bid this round.';
  return null;
}

/**
 * Place a bid. If it completes the round, the round is resolved immediately.
 * Returns { ok: false, error } or { ok: true, roundResult } where roundResult
 * is the new history entry (or null if still waiting for the other player).
 */
function submitBid(game, seat, bid) {
  const error = validateBid(game, seat, bid);
  if (error) return { ok: false, error };
  game.players[seat].bid = bid;
  const bothIn = game.players.every((p) => p.bid !== null);
  return { ok: true, roundResult: bothIn ? resolveRound(game) : null };
}

/** Time ran out: anyone who has not bid bids 0, then the round is resolved. */
function forceResolve(game) {
  if (game.status !== 'playing') return null;
  for (const p of game.players) if (p.bid === null) p.bid = 0;
  return resolveRound(game);
}

function resolveRound(game) {
  const [a, b] = game.players;
  const bids = [a.bid, b.bid];
  let winner = null;
  if (bids[0] !== bids[1]) {
    winner = bids[0] > bids[1] ? 0 : 1;
    a.coins -= bids[0];
    b.coins -= bids[1];
    game.players[winner].score += 1;
  }
  game.round += 1;
  const entry = { round: game.round, bids, winner };
  game.history.push(entry);
  a.bid = null;
  b.bid = null;

  const scorer = game.players.findIndex((p) => p.score >= game.rules.winScore);
  if (scorer !== -1) finish(game, scorer, 'score');
  else if (game.round >= game.rules.maxRounds) finish(game, null, 'rounds');
  return entry;
}

function finish(game, winner, reason) {
  game.status = 'finished';
  game.winner = winner;
  game.endReason = reason;
  for (const p of game.players) p.bid = null;
}

/** The player in `seat` gives up (left or did not come back). */
function forfeit(game, seat) {
  if (game.status !== 'playing') return false;
  finish(game, 1 - seat, 'forfeit');
  return true;
}

/** Start over with the same players and rules. */
function resetGame(game) {
  const fresh = createGame(game.players.map((p) => p.name), game.rules);
  Object.assign(game, fresh);
  return game;
}

/**
 * What the player in `seat` is allowed to see. The opponent's current bid
 * is hidden; only whether they have bid yet is shown.
 */
function viewFor(game, seat) {
  const other = 1 - seat;
  const rel = (w) => (w === null ? null : w === seat ? 'you' : 'opponent');
  const me = game.players[seat];
  const opp = game.players[other];
  return {
    rules: game.rules,
    round: game.round,
    status: game.status,
    winner: rel(game.winner),
    endReason: game.endReason,
    you: { name: me.name, coins: me.coins, score: me.score, hasBid: me.bid !== null, bid: me.bid },
    opponent: { name: opp.name, coins: opp.coins, score: opp.score, hasBid: opp.bid !== null },
    history: game.history.map((h) => ({
      round: h.round,
      yourBid: h.bids[seat],
      opponentBid: h.bids[other],
      winner: rel(h.winner),
    })),
  };
}

module.exports = {
  DEFAULT_RULES,
  createGame,
  validateBid,
  submitBid,
  forceResolve,
  forfeit,
  resetGame,
  viewFor,
};

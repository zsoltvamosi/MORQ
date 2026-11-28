'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../engine');

const newGame = (rules) => E.createGame(['Ann', 'Bob'], rules);

test('higher bid wins the round and both players pay', () => {
  const g = newGame();
  assert.equal(E.submitBid(g, 0, 30).roundResult, null);
  const r = E.submitBid(g, 1, 20).roundResult;
  assert.deepEqual(r, { round: 1, bids: [30, 20], winner: 0 });
  assert.equal(g.players[0].coins, 70);
  assert.equal(g.players[1].coins, 80);
  assert.equal(g.players[0].score, 1);
  assert.equal(g.players[1].score, 0);
});

test('tie: nobody pays or scores, round still counts', () => {
  const g = newGame();
  E.submitBid(g, 0, 15);
  E.submitBid(g, 1, 15);
  assert.equal(g.round, 1);
  assert.equal(g.players[0].coins, 100);
  assert.equal(g.players[1].score, 0);
});

test('rejects negative, fractional, non-number, too-large and double bids', () => {
  const g = newGame();
  assert.match(E.submitBid(g, 0, -5).error, /negative/);
  assert.match(E.submitBid(g, 0, 2.5).error, /whole/);
  assert.match(E.submitBid(g, 0, '10').error, /whole/);
  assert.match(E.submitBid(g, 0, NaN).error, /whole/);
  assert.match(E.submitBid(g, 0, 101).error, /exceeds/);
  assert.ok(E.submitBid(g, 0, 0).ok);
  assert.match(E.submitBid(g, 0, 5).error, /already/);
  assert.match(E.submitBid(g, 2, 5).error, /seat/);
});

test('first to 5 wins and further bids are refused', () => {
  const g = newGame();
  for (let i = 0; i < 5; i++) {
    E.submitBid(g, 0, 1);
    E.submitBid(g, 1, 0);
  }
  assert.equal(g.status, 'finished');
  assert.equal(g.winner, 0);
  assert.equal(g.endReason, 'score');
  assert.match(E.submitBid(g, 0, 1).error, /over/);
});

test('draw after 15 rounds without a winner', () => {
  const g = newGame();
  for (let i = 0; i < 15; i++) {
    E.submitBid(g, 0, 0);
    E.submitBid(g, 1, 0);
  }
  assert.equal(g.status, 'finished');
  assert.equal(g.winner, null);
  assert.equal(g.endReason, 'rounds');
});

test('timeout: missing bid counts as 0', () => {
  const g = newGame();
  E.submitBid(g, 1, 7);
  const r = E.forceResolve(g);
  assert.deepEqual(r.bids, [0, 7]);
  assert.equal(r.winner, 1);
});

test('forfeit gives the win to the other player', () => {
  const g = newGame();
  assert.ok(E.forfeit(g, 0));
  assert.equal(g.winner, 1);
  assert.equal(g.endReason, 'forfeit');
  assert.equal(E.forfeit(g, 1), false);
});

test('reset restores a fresh game with the same players', () => {
  const g = newGame();
  E.submitBid(g, 0, 10);
  E.submitBid(g, 1, 5);
  E.resetGame(g);
  assert.equal(g.round, 0);
  assert.equal(g.players[0].coins, 100);
  assert.equal(g.players[1].name, 'Bob');
  assert.equal(g.history.length, 0);
});

test('view hides the opponent bid but shows that they bid', () => {
  const g = newGame();
  E.submitBid(g, 1, 42);
  const v = E.viewFor(g, 0);
  assert.equal(v.opponent.hasBid, true);
  assert.equal('bid' in v.opponent, false);
  assert.equal(JSON.stringify(v).includes('42'), false);
  E.submitBid(g, 0, 50);
  assert.deepEqual(E.viewFor(g, 1).history[0], { round: 1, yourBid: 42, opponentBid: 50, winner: 'opponent' });
});

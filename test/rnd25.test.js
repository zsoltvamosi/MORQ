'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../engine');
const rnd25 = require('../bots/rnd25');

// Build a view for the bot (seat 0) from a few numbers.
function view({ mine = 100, theirs = 100, myScore = 0, theirScore = 0, round = 0 } = {}) {
  return {
    rules: { ...E.DEFAULT_RULES },
    round,
    status: 'playing',
    you: { name: 'RND25', coins: mine, score: myScore, hasBid: false, bid: null },
    opponent: { name: 'Ann', coins: theirs, score: theirScore, hasBid: false },
    history: [],
  };
}
const always = (x) => () => x; // fake random number generator

test('random bid is 0..25', () => {
  assert.equal(rnd25.decide(view(), always(0)), 0);
  assert.equal(rnd25.decide(view(), always(0.9999)), 25);
});

test('random bid never exceeds coins', () => {
  assert.equal(rnd25.decide(view({ mine: 7 }), always(0.9999)), 7);
});

test('no coins: bids 0', () => {
  assert.equal(rnd25.decide(view({ mine: 0 })), 0);
});

test('4 stars and more coins than opponent: all in', () => {
  assert.equal(rnd25.decide(view({ mine: 60, theirs: 40, myScore: 4 })), 60);
});

test('4 stars but not more coins: no all in, plays normally', () => {
  assert.equal(rnd25.decide(view({ mine: 40, theirs: 60, myScore: 4 }), always(0)), 0);
});

test('opponent has 4 stars: outbids everything they have', () => {
  assert.equal(rnd25.decide(view({ mine: 60, theirs: 30, theirScore: 4 })), 31);
});

test('opponent has 4 stars and more coins: goes all in', () => {
  assert.equal(rnd25.decide(view({ mine: 20, theirs: 30, theirScore: 4 })), 20);
});

test('opponent out of coins: bids 1', () => {
  assert.equal(rnd25.decide(view({ mine: 50, theirs: 0 })), 1);
});

test('nobody can still win: bids 0', () => {
  // 13 rounds played, 2 left, both need 3+ more wins.
  assert.equal(rnd25.decide(view({ round: 13, myScore: 2, theirScore: 1 }), always(0.9)), 0);
});

test('1000 bot-vs-bot games: every bid is legal', () => {
  for (let i = 0; i < 1000; i++) {
    const g = E.createGame(['A', 'B']);
    while (g.status === 'playing') {
      for (const seat of [0, 1]) {
        const r = E.submitBid(g, seat, rnd25.decide(E.viewFor(g, seat)));
        assert.ok(r.ok, r.error);
      }
    }
  }
});

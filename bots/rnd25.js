'use strict';

/**
 * RND25: plays an "obvious" bid when the situation has one, otherwise bids
 * a random whole number from 0 to 25 (never more than it has).
 *
 * A bot is just a function: (view) => bid. `view` is exactly what a human
 * player sees (engine.viewFor), so any future bot, internal or external,
 * gets the same information and nothing more.
 */

const MAX_RANDOM = 25;

function decide(view, random = Math.random) {
  const { rules, you, opponent } = view;
  const mine = you.coins;
  const theirs = opponent.coins;
  const need = rules.winScore - 1; // one more win ends the game
  const roundsLeft = rules.maxRounds - view.round;

  // 1. Nothing to bid with.
  if (mine === 0) return 0;

  // 2. One win from victory and the opponent can't match us: all in wins the game.
  if (you.score === need && mine > theirs) return mine;

  // 3. Opponent is one win from victory: stop them. Bidding one more than
  //    they have wins the round for sure; if we can't afford that, go all in.
  if (opponent.score === need) return Math.min(mine, theirs + 1);

  // 4. Opponent is out of coins: 1 coin wins the round.
  if (theirs === 0) return 1;

  // 5. Nobody can reach the win score any more: it's a draw whatever we do, so save coins.
  if (rules.winScore - you.score > roundsLeft && rules.winScore - opponent.score > roundsLeft) return 0;

  // Otherwise: random 0..25.
  const max = Math.min(MAX_RANDOM, mine);
  return Math.floor(random() * (max + 1));
}

module.exports = {
  id: 'rnd25',
  name: 'RND25',
  description: 'Bids randomly up to 25, but never misses an obvious move.',
  decide,
};

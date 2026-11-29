'use strict';

/*
 * MORQ browser client. The server sends one 'state' message whenever anything
 * changes and the page simply redraws from it. That keeps the client simple
 * and makes reconnecting trivial: after a resume we just get the state again.
 */

const socket = io();
const $ = (id) => document.getElementById(id);

/*
 * Where things are remembered:
 *  - the session token in sessionStorage: one per tab, so every tab or window
 *    is its own player, yet it survives a page reload or the phone
 *    discarding and restoring the tab.
 *  - the last used name in localStorage, shared by all tabs, only to prefill
 *    the name field.
 */
function storage(kind) {
  return {
    get(key) { try { return window[kind].getItem(key); } catch { return null; } },
    set(key, value) { try { window[kind].setItem(key, value); } catch { /* private mode */ } },
    del(key) { try { window[kind].removeItem(key); } catch { /* ignore */ } },
  };
}
const tabStore = storage('sessionStorage');
const sharedStore = storage('localStorage');
const TOKEN_KEY = 'morq.token';
const NAME_KEY = 'morq.name';
const store = {
  get: (key) => (key === TOKEN_KEY ? tabStore : sharedStore).get(key),
  set: (key, value) => (key === TOKEN_KEY ? tabStore : sharedStore).set(key, value),
  del: (key) => (key === TOKEN_KEY ? tabStore : sharedStore).del(key),
};

let state = null;
let deadline = null; // local performance.now() time when the round ends
let roundMs = 30000;
let lastRoundSeen = -1;

// ---------- screens ----------

function show(screen) {
  for (const id of ['screen-name', 'screen-lobby', 'screen-game']) $(id).hidden = id !== screen;
}

function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.hidden = true; }, 3000);
}

// ---------- connection ----------

socket.on('connect', () => {
  $('conn-banner').hidden = true;
  const token = store.get(TOKEN_KEY);
  if (!token) return showNameScreen();
  socket.emit('resume', { token }, (res) => {
    if (!res || !res.ok) {
      store.del(TOKEN_KEY);
      showNameScreen();
    }
  });
});

socket.on('disconnect', () => {
  $('conn-banner').hidden = false;
});

socket.on('replaced', () => {
  $('conn-banner').textContent = 'This player was opened in another tab. Use that one, or reload this page to play as a new player.';
  store.del(TOKEN_KEY);
  $('conn-banner').hidden = false;
  socket.disconnect();
});

socket.on('state', (s) => {
  state = s;
  render();
});

socket.on('notice', (message) => {
  toast(message);
  if (navigator.vibrate) navigator.vibrate(40);
});

// Send a request and show the error, if any.
function send(event, data) {
  socket.emit(event, data, (res) => {
    if (res && !res.ok && res.error) toast(res.error);
  });
}

// ---------- start screen ----------

function showNameScreen() {
  $('name-input').value = (state && state.name) || store.get(NAME_KEY) || '';
  show('screen-name');
}

$('name-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('name-input').value.trim();
  if (!name) return;
  socket.emit('join', { name }, (res) => {
    if (!res || !res.ok) {
      $('name-error').textContent = (res && res.error) || 'Could not join.';
      $('name-error').hidden = false;
      return;
    }
    $('name-error').hidden = true;
    store.set(TOKEN_KEY, res.token);
    store.set(NAME_KEY, res.name);
  });
});

// ---------- lobby ----------

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label, className, onClick) {
  const b = el('button', `btn ${className}`, label);
  b.addEventListener('click', onClick);
  return b;
}

function renderLobby() {
  show('screen-lobby');
  $('lobby-name').textContent = state.name;

  // Challenges you received
  const incoming = $('incoming');
  incoming.replaceChildren();
  for (const p of state.players.filter((x) => x.challengedYou)) {
    const card = el('div', 'card challenge');
    card.append(el('div', 'challenge-text', `${p.name} challenges you!`));
    const actions = el('div', 'actions');
    actions.append(
      button('Decline', 'ghost', () => send('respond', { id: p.id, accept: false })),
      button('Accept', 'primary', () => send('respond', { id: p.id, accept: true })),
    );
    card.append(actions);
    incoming.append(card);
  }

  // Your open challenge
  $('outgoing').hidden = !state.challenging;
  if (state.challenging) $('outgoing-text').textContent = `Waiting for ${state.challenging.name} to answer…`;

  // Bots
  const botList = $('bot-list');
  botList.replaceChildren();
  for (const b of state.bots) {
    const li = el('li', 'row');
    const info = el('div', 'info');
    const nameLine = el('div', 'row-name', b.name);
    nameLine.append(el('span', 'bot-tag', 'BOT'));
    info.append(nameLine, el('div', 'row-sub muted', b.description));
    li.append(info, button('Play', 'primary small', () => send('playBot', { id: b.id })));
    botList.append(li);
  }

  // Other players
  const list = $('player-list');
  list.replaceChildren();
  for (const p of state.players) {
    const li = el('li', 'row');
    const info = el('div', 'info');
    const sub = p.status === 'playing' ? 'In a game' : p.challengedYou ? 'Challenged you' : 'Available';
    info.append(el('div', 'row-name', p.name), el('div', `row-sub ${p.status === 'playing' ? 'muted' : 'ok'}`, sub));
    let action;
    if (p.status === 'playing') {
      action = button('Busy', 'ghost small', () => {});
      action.disabled = true;
    } else if (p.challengedYou) {
      action = button('Accept', 'primary small', () => send('respond', { id: p.id, accept: true }));
    } else if (p.youChallenged) {
      action = button('Cancel', 'ghost small', () => send('cancelChallenge'));
    } else {
      action = button('Challenge', 'small', () => send('challenge', { id: p.id }));
    }
    li.append(info, action);
    list.append(li);
  }
  $('player-count').textContent = state.players.length ? `(${state.players.length})` : '';
  $('no-players').hidden = state.players.length > 0;
}

$('cancel-challenge-btn').addEventListener('click', () => send('cancelChallenge'));
$('change-name-btn').addEventListener('click', () => send('leaveLobby'));

// ---------- rendering ----------

function stars(score, of) {
  return '★'.repeat(Math.min(score, of)) + '☆'.repeat(Math.max(0, of - score));
}

const finePointer = window.matchMedia && window.matchMedia('(pointer: fine)').matches;

function render() {
  if (!state) return;
  document.body.classList.toggle('in-game', state.phase === 'match');
  if (state.phase === 'idle') return showNameScreen();
  if (state.phase === 'lobby') {
    lastRoundSeen = -1;
    return renderLobby();
  }
  show('screen-game');

  const { you, opponent, rules, status } = state;
  const playing = status === 'playing';

  $('round-label').innerHTML = '';
  if (playing) {
    $('round-label').append('Round ', el('b', '', String(Math.min(state.round + 1, rules.maxRounds))),
      ` of ${rules.maxRounds} · first to ${rules.winScore}`);
  } else {
    $('round-label').textContent = `Game over after ${state.round} rounds`;
  }

  // Player strip
  $('you-name').textContent = `${you.name} (you)`;
  $('opp-name').textContent = opponent.name;
  $('opp-bot').hidden = !opponent.isBot;
  $('you-stars').textContent = stars(you.score, rules.winScore);
  $('opp-stars').textContent = stars(opponent.score, rules.winScore);
  $('you-coins').textContent = you.coins;
  $('opp-coins').textContent = opponent.coins;
  $('opp-col').textContent = opponent.name;

  // Bottom bar: bid controls / waiting line / end panel
  const canBid = playing && !you.hasBid;
  $('bid-form').hidden = !canBid;
  $('locked').hidden = !(playing && you.hasBid);
  if (playing && you.hasBid) {
    $('locked').textContent = '';
    $('locked').append('You bid ', el('b', '', String(you.bid)), `. Waiting for ${opponent.name}…`);
  }
  $('bid-input').max = you.coins;
  if (state.round !== lastRoundSeen) {
    // New round: keep the last bid if still affordable.
    const isNewRound = lastRoundSeen !== -1 && state.round > lastRoundSeen;
    setBid(Math.min(readBid(), you.coins));
    lastRoundSeen = state.round;
    renderHistory(isNewRound);
    if (isNewRound) roundFeedback();
    if (canBid && finePointer) $('bid-input').focus();
  } else {
    renderHistory(false);
  }
  if (readBid() > you.coins) setBid(you.coins);

  // Timer
  roundMs = state.roundMs || roundMs;
  deadline = state.roundEndsInMs == null ? null : performance.now() + state.roundEndsInMs;
  $('timer').hidden = !playing;
  tick();

  renderEnd();
}

function renderEnd() {
  const { status, winner, endReason, opponent, rematch } = state;
  const finished = status === 'finished';
  $('end-panel').hidden = !finished;
  if (!finished) return;

  let title = 'Draw';
  if (winner === 'you') title = 'You win!';
  if (winner === 'opponent') title = `${opponent.name} wins`;
  $('end-title').textContent = title;

  let sub = '';
  if (endReason === 'forfeit') sub = winner === 'you' ? `${opponent.name} left the game.` : 'You left the game.';
  else if (endReason === 'rounds') sub = `No one reached ${state.rules.winScore} stars in ${state.rules.maxRounds} rounds.`;
  if (opponent.left) sub = `${opponent.name} has left the game.`;
  else if (opponent.isBot) { /* bots always accept, no need to say so */ }
  else if (rematch.opponent && !rematch.you) sub = `${opponent.name} wants a rematch!`;
  else if (rematch.you) sub = `Waiting for ${opponent.name} to accept…`;
  $('end-sub').textContent = sub;
  $('end-sub').hidden = !sub;

  $('rematch-btn').hidden = opponent.left;
  $('rematch-btn').disabled = rematch.you;
  $('rematch-btn').textContent = rematch.opponent && !rematch.you && !opponent.isBot ? 'Accept rematch' : 'Rematch';
}

/** One row per round, oldest at the top, plus a dashed row for the round being played. */
function renderHistory(animateLast) {
  const list = $('history');
  list.replaceChildren();
  const { you, opponent, status } = state;

  state.history.forEach((h, i) => {
    const kind = h.winner || 'tie';
    const li = el('li', `round ${kind}`);
    if (animateLast && i === state.history.length - 1) li.classList.add('fresh');
    const label = h.winner === 'you' ? 'Won' : h.winner === 'opponent' ? 'Lost' : 'Tie';
    li.append(
      el('span', 'r', `R${h.round}`),
      el('span', `b${h.winner === 'you' || kind === 'tie' ? ' tile' : ''}`, String(h.yourBid)),
      el('span', `b${h.winner === 'opponent' || kind === 'tie' ? ' tile' : ''}`, String(h.opponentBid)),
      el('span', 'res', label),
    );
    li.setAttribute('aria-label', `Round ${h.round}: you ${h.yourBid}, ${opponent.name} ${h.opponentBid}, ${label}`);
    list.append(li);
  });

  if (status === 'playing') {
    const li = el('li', 'round current');
    let oppText = opponent.hasBid ? 'ready ✓' : 'thinking…';
    let oppClass = opponent.hasBid ? 'ready' : 'wait';
    if (opponent.left) { oppText = 'left'; oppClass = 'away'; }
    else if (!opponent.connected) { oppText = 'reconnecting…'; oppClass = 'away'; }
    li.append(
      el('span', 'r', `R${state.round + 1}`),
      you.hasBid ? el('span', 'b', String(you.bid)) : el('span', 'b wait', 'your bid…'),
      el('span', `b ${oppClass}`, oppText),
      el('span', 'res', ''),
    );
    list.append(li);
  }

  // Keep the newest round in view.
  list.scrollTop = list.scrollHeight;
}

function roundFeedback() {
  const last = state.history[state.history.length - 1];
  if (last && navigator.vibrate && last.winner) navigator.vibrate(last.winner === 'you' ? 40 : [30, 60, 30]);
}

// ---------- timer ----------

function tick() {
  if (deadline === null) {
    $('timer-bar').style.width = '100%';
    $('timer-text').textContent = state && state.status === 'playing' ? 'Paused' : '';
    $('timer').classList.remove('low');
    return;
  }
  const left = Math.max(0, deadline - performance.now());
  $('timer-bar').style.width = `${(left / roundMs) * 100}%`;
  $('timer-text').textContent = `${Math.ceil(left / 1000)}s`;
  $('timer').classList.toggle('low', left < 5000);
}
setInterval(tick, 200);

// ---------- bidding ----------

function readBid() {
  const n = parseInt($('bid-input').value, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function setBid(n) {
  const max = state && state.you ? state.you.coins : 100;
  $('bid-input').value = Math.max(0, Math.min(max, Math.round(n)));
}

$('bid-input').addEventListener('change', () => setBid(readBid()));
$('bid-input').addEventListener('focus', (e) => e.target.select());

for (const b of document.querySelectorAll('[data-step]')) {
  b.addEventListener('click', () => setBid(readBid() + Number(b.dataset.step)));
}

$('bid-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const bid = readBid();
  setBid(bid);
  $('bid-btn').disabled = true;
  socket.emit('bid', { bid }, (res) => {
    $('bid-btn').disabled = false;
    if (!res || !res.ok) toast((res && res.error) || 'Bid not accepted.');
  });
});

// ---------- end of game / leaving ----------

$('rematch-btn').addEventListener('click', () => send('rematch'));
$('lobby-btn').addEventListener('click', () => send('leaveMatch'));
$('leave-btn').addEventListener('click', () => {
  if (state && state.status === 'playing' && !state.opponent.left
      && !window.confirm('Leave the game? This counts as a loss.')) return;
  send('leaveMatch');
});

// ---------- install as an app (PWA) ----------

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

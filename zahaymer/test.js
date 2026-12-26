// Run with: npm test
'use strict';
const assert = require('assert');
const { randomInt } = require('crypto');
const { Game, GameError, points, newDeck } = require('./game');

const C = (r, s = 'S') => ({ r, s });
function setup(n, hands) {
  const g = new Game();
  for (let i = 0; i < n; i++) g.addPlayer('p' + i, 'Player ' + i);
  g.deal();
  g.players.forEach((p, i) => { if (hands?.[i]) p.hand = hands[i].map((c, k) => ({ id: `${i}-${k}`, card: c })); });
  g.beginPlay();
  return g;
}
const throws = (f) => assert.throws(f, GameError);
const pick = (a) => a[randomInt(a.length)];

// Points and deck
assert.equal(newDeck().length, 108);
assert.deepEqual(['H', 'D', 'S', 'C'].map((s) => points(C('10', s))), [0, 0, 10, 10]);
assert.deepEqual(['A', '2', '9', 'J', 'Q', 'K', 'JOKER'].map((r) => points(C(r))), [1, 2, 9, 10, 10, 10, 10]);

// Looking: only your own bottom two, only after you ask
{
  const g = new Game();
  g.addPlayer('a', 'A'); g.addPlayer('b', 'B'); g.deal();
  assert(!g.view('a').players[0].hand.some((s) => s.card));
  throws(() => g.act('a', { type: 'ready' }));
  g.act('a', { type: 'look' });
  assert.deepEqual(g.view('a').players[0].hand.map((s) => !!s.card), [false, true, false, true]);
  assert(!g.view('b').players[0].hand.some((s) => s.card));
  throws(() => g.act('a', { type: 'shuffle' }));
  g.act('a', { type: 'ready' }); g.act('b', { type: 'look' }); g.act('b', { type: 'ready' });
  assert.equal(g.phase, 'play');
}
// Swap, then burn a match; wrong burn costs a card; not on someone else's turn
{
  const g = setup(2, [[C('6'), C('6', 'H'), C('9'), C('3')], [C('2'), C('6'), C('4'), C('5')]]);
  throws(() => g.act('p1', { type: 'draw' }));
  g.deck.push(C('2', 'H'));
  g.act('p0', { type: 'draw' });
  throws(() => g.act('p0', { type: 'end' }));
  assert.equal(g.view('p1').turn.pending, null);
  g.act('p0', { type: 'swap', slot: '0-0' });
  throws(() => g.act('p1', { type: 'burn', slot: '1-1' }));
  g.act('p0', { type: 'burn', slot: '0-1' });
  assert.equal(g.slots(g.players[0]).length, 3);
  assert.equal(g.players[0].hand[1], null);
  g.act('p0', { type: 'burn', slot: '0-2' });
  assert.equal(g.slots(g.players[0]).length, 4);
  assert(g.players[0].hand.some((s) => s?.id === '0-2'));
}
// Jack
{
  const g = setup(2, [[C('9')], [C('A')]]);
  g.deck.push(C('J')); g.act('p0', { type: 'draw' });
  throws(() => g.act('p0', { type: 'discard' }));
  throws(() => g.act('p0', { type: 'swap', slot: '0-0' }));
  g.act('p0', { type: 'jack', slot: '0-0', target: 'p1', theirSlot: '1-0' });
  assert.equal(g.players[0].hand[0].card.r, 'A');
  assert.equal(g.players[1].hand[0].card.r, '9');
  assert.equal(g.view('p0').peek.card.r, 'A');
  assert.equal(g.view('p1').peek, null);
}
// Queen, king (two cards, any order), joker
{
  const g = setup(3, [[C('9')], [C('A')], [C('2')]]);
  g.deck.push(C('Q')); g.act('p0', { type: 'draw' });
  g.act('p0', { type: 'queen', slot: '0-0' });
  assert.equal(g.view('p0').peek.card.r, '9');
  g.act('p0', { type: 'end' });
  g.deck.push(C('JOKER', 'R'), C('4'), C('K')); g.act('p1', { type: 'draw' });
  g.act('p1', { type: 'king' });
  assert.equal(g.turn.pending.length, 2);
  g.act('p1', { type: 'joker', i: g.turn.pending.findIndex((c) => c.r === 'JOKER'), targets: ['p0', 'p2'] });
  assert.equal(g.slots(g.players[0]).length, 2);
  assert.equal(g.slots(g.players[2]).length, 2);
  assert.equal(g.turn.stage, 'resolve');
  g.act('p1', { type: 'swap', slot: '1-0' });
  assert.equal(g.turn.stage, 'end');
}
// Stop: everyone gets exactly one more turn, the caller last
{
  const g = setup(3, [[C('A')], [C('10', 'H')], [C('K')]]);
  g.act('p0', { type: 'stop' });
  for (const p of ['p1', 'p2', 'p0']) {
    assert.equal(g.turn.pid, p);
    g.deck.push(C('8')); g.act(p, { type: 'draw' }); g.act(p, { type: 'discard' }); g.act(p, { type: 'end' });
  }
  assert.equal(g.phase, 'reveal');
  assert.deepEqual(g.winners, ['p1']);
  assert.deepEqual(g.players.map((p) => p.total), [2, 0, 10]);
}
// Wrong stop doubles the caller only, ties included; caller's cards stay in play
{
  const last = (g, p) => { g.deck.push(C('8')); g.act(p, { type: 'draw' }); g.act(p, { type: 'discard' }); g.act(p, { type: 'end' }); };
  let g = setup(2, [[C('7')], [C('3')]]);
  g.act('p0', { type: 'stop' }); last(g, 'p1'); assert.equal(g.phase, 'play'); last(g, 'p0');
  assert.deepEqual(g.players.map((p) => p.total), [14, 3]);
  assert.deepEqual(g.winners, ['p1']);
  assert(g.view('p1').players[0].doubled);
  g = setup(2, [[C('3', 'H')], [C('3')]]);
  g.act('p0', { type: 'stop' }); last(g, 'p1'); last(g, 'p0');
  assert.deepEqual(g.players.map((p) => p.total), [6, 3]);
  assert.deepEqual(g.winners, ['p1']);
  g = setup(2, [[C('2')], [C('3')]]);
  g.act('p0', { type: 'stop' }); last(g, 'p1'); last(g, 'p0');
  assert.deepEqual(g.players.map((p) => p.total), [2, 3]);
  assert.deepEqual(g.winners, ['p0']);
  g = setup(2, [[C('A')], [C('9')]]);
  g.act('p0', { type: 'stop' });
  g.deck.push(C('J')); g.act('p1', { type: 'draw' });
  g.act('p1', { type: 'jack', slot: '1-0', target: 'p0', theirSlot: '0-0' }); g.act('p1', { type: 'end' }); last(g, 'p0');
  assert.deepEqual(g.players.map((p) => p.total), [18, 1]);
}
// Random full games, 2 to 10 players: no crashes, no lost or duplicated cards, nothing leaks
let moves = 0;
for (let n = 0; n < 1500; n++) {
  const g = setup(2 + (n % 9));
  for (let k = 0; g.phase === 'play' && k < 3000; k++) {
    moves++;
    const t = g.turn, me = g.player(t.pid), mine = g.slots(me);
    const others = g.players.filter((p) => p !== me);
    let a;
    if (k > 40 && randomInt(400) === 0 && g.players.length > 2) { g.removePlayer(pick(g.players).id); }
    else if (randomInt(200) === 0) g.skip();
    else {
      if (t.stage !== 'resolve') {
        if (g.dead.length && mine.length && randomInt(6) === 0) a = { type: 'burn', slot: pick(mine).id };
        else if (!g.stopper && randomInt(60) === 0) a = { type: 'stop' };
        else a = { type: t.stage === 'start' ? 'draw' : 'end' };
      } else {
        const i = randomInt(t.pending.length), c = t.pending[i];
        if (!g.usable(c, me)) a = { type: 'discard' };
        else if (c.r === 'J') { const o = pick(others.filter((p) => g.slots(p).length)); a = { type: 'jack', slot: pick(mine).id, target: o.id, theirSlot: pick(g.slots(o)).id }; }
        else if (c.r === 'Q') a = { type: 'queen', slot: pick(mine).id };
        else if (c.r === 'K') a = { type: 'king' };
        else if (c.r === 'JOKER') a = { type: 'joker', targets: [pick(others).id, pick(others).id] };
        else a = mine.length && randomInt(2) ? { type: 'swap', slot: pick(mine).id } : { type: 'discard' };
        a.i = i;
      }
      try { g.act(me.id, a); } catch (e) {
        if (!/No cards left/.test(e.message)) throw e;
        g.skip();
      }
    }
    const count = g.deck.length + g.dead.length + (g.turn?.pending.length || 0) + g.players.reduce((s, p) => s + g.slots(p).length, 0);
    assert.equal(count, 108);
    if (g.phase === 'play') for (const p of g.players) assert(!g.view(p.id).players.some((q) => q.hand.some((s) => s?.card)));
  }
}
console.log(`All rules pass (${moves} random moves checked)`);

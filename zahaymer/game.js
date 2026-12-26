// Rules engine. No networking here, so rules can be changed and tested alone.
'use strict';
const { randomInt, randomBytes } = require('crypto');

// ---------- House rules you may want to tweak ----------
const RULES = {
  minPlayers: 2,
  maxPlayers: 10,
  cardsEach: 4,        // dealt face down
  wrongBurnPenalty: 1, // cards drawn after a wrong burn
  wrongStopTimes: 2,   // caller's points are multiplied by this unless they alone are lowest
};

const SUITS = ['S', 'H', 'D', 'C'];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const POWERS = ['J', 'Q', 'K', 'JOKER'];

function points(c) {
  if (c.r === 'A') return 1;
  if (c.r === '10') return c.s === 'H' || c.s === 'D' ? 0 : 10;
  if (POWERS.includes(c.r)) return 10;
  return Number(c.r);
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function newDeck() {
  const d = [];
  for (let n = 0; n < 2; n++) {
    for (const s of SUITS) for (const r of RANKS) d.push({ r, s });
    d.push({ r: 'JOKER', s: 'R' }, { r: 'JOKER', s: 'B' });
  }
  return shuffle(d);
}

const NAMES = { A: 'ace', J: 'jack', Q: 'queen', K: 'king', JOKER: 'joker' };
const rankName = (r) => NAMES[r] || r;
const article = (r) => (r === 'A' || r === '8' ? 'an ' : 'a ') + rankName(r);

class GameError extends Error {}
const need = (ok, msg) => { if (!ok) throw new GameError(msg); };

class Game {
  constructor() {
    this.players = [];
    this.phase = 'lobby'; // lobby | peek | play | reveal
    this.round = 0;
    this.deck = [];
    this.dead = [];
    this.turn = null;     // { pid, stage: start|resolve|end, pending: [cards] }
    this.stopper = null;
    this.lastTurns = null; // ids still owed a turn after "stop"
    this.log = [];
    this.last = { n: 0, slots: [] };
    this.winners = [];
  }

  // ---------- helpers ----------
  player(id) { return this.players.find((p) => p.id === id); }
  slots(p) { return p.hand.filter(Boolean); }
  score(p) { return this.slots(p).reduce((t, s) => t + points(s.card), 0); }
  say(text, slots = []) {
    this.log.push(text);
    if (this.log.length > 40) this.log.shift();
    this.last = { n: this.last.n + 1, slots };
  }
  pull() {
    if (!this.deck.length && this.dead.length > 1) {
      const top = this.dead.pop();
      this.deck = shuffle(this.dead);
      this.dead = [top];
      this.say('The deck ran out, so the dead pile was reshuffled');
    }
    return this.deck.pop() || null;
  }
  // Cards never shift position: a new card fills the first gap, or a new spot.
  addCard(p, card) {
    const slot = { id: randomBytes(6).toString('hex'), card };
    const gap = p.hand.indexOf(null);
    if (gap >= 0) p.hand[gap] = slot; else p.hand.push(slot);
    return slot;
  }
  findSlot(p, id) {
    const s = p && p.hand.find((x) => x && x.id === id);
    need(s, 'That card is no longer there');
    return s;
  }

  // ---------- lobby ----------
  addPlayer(id, name) {
    need(this.phase === 'lobby' || this.phase === 'reveal', 'A round is in progress. Join when it ends.');
    need(this.players.length < RULES.maxPlayers, 'This room is full');
    name = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 14);
    need(name, 'Enter your name');
    need(!this.players.some((p) => p.name.toLowerCase() === name.toLowerCase()), 'Someone here already has that name');
    this.players.push({ id, name, hand: [], total: 0, roundScore: null, ready: false, peek: null });
    this.say(`${name} joined`);
  }

  removePlayer(id) {
    const i = this.players.findIndex((p) => p.id === id);
    if (i < 0) return;
    const p = this.players[i];
    const active = this.phase === 'peek' || this.phase === 'play';
    const isTurn = this.phase === 'play' && this.turn.pid === id;
    const next = this.players[(i + 1) % this.players.length].id;
    if (active) {
      const back = this.slots(p).map((s) => s.card);
      if (isTurn) back.push(...this.turn.pending);
      this.deck = shuffle(this.deck.concat(back));
    }
    this.players.splice(i, 1);
    if (this.lastTurns) this.lastTurns = this.lastTurns.filter((x) => x !== id);
    this.say(`${p.name} left`);
    if (!active) return;
    if (this.players.length < RULES.minPlayers) {
      this.phase = 'lobby';
      this.turn = null;
      this.stopper = this.lastTurns = null;
      this.players.forEach((q) => { q.hand = []; q.peek = null; });
    } else if (this.phase === 'peek') {
      if (this.players.every((q) => q.ready)) this.beginPlay();
    } else if (this.lastTurns && !this.lastTurns.length) {
      this.reveal();
    } else if (isTurn) {
      this.startTurn(next);
    }
  }

  deal() {
    need(this.phase === 'lobby' || this.phase === 'reveal', 'A round is already going');
    need(this.players.length >= RULES.minPlayers, 'You need at least 2 players');
    this.round++;
    this.deck = newDeck();
    this.dead = [];
    this.stopper = this.lastTurns = this.turn = null;
    this.winners = [];
    this.log = [];
    for (const p of this.players) {
      p.hand = [];
      p.ready = false;
      p.looked = false;
      p.peek = null;
      p.roundScore = null;
      for (let i = 0; i < RULES.cardsEach; i++) this.addCard(p, this.deck.pop());
    }
    this.phase = 'peek';
    this.say(`Round ${this.round} dealt`);
  }

  beginPlay() {
    this.phase = 'play';
    this.players.forEach((p) => { p.ready = true; });
    this.startTurn(this.players[(this.round - 1) % this.players.length].id);
  }

  startTurn(pid) { this.turn = { pid, stage: 'start', pending: [] }; }

  endTurn(calledStop = false) {
    const { pid } = this.turn;
    if (this.lastTurns && !calledStop) {
      this.lastTurns = this.lastTurns.filter((x) => x !== pid);
      if (!this.lastTurns.length) return this.reveal();
    }
    const i = this.players.findIndex((p) => p.id === pid);
    this.startTurn(this.players[(i + 1) % this.players.length].id);
  }

  reveal() {
    this.phase = 'reveal';
    this.turn = null;
    for (const p of this.players) {
      p.peek = null;
      p.roundScore = this.score(p);
      p.doubled = false;
    }
    const low = Math.min(...this.players.map((p) => p.roundScore));
    // The caller must be lowest alone: on a tie, the others win and the caller is penalised.
    const caller = this.player(this.stopper);
    const lowest = this.players.filter((p) => p.roundScore === low);
    const won = lowest.length > 1 ? lowest.filter((p) => p !== caller) : lowest;
    this.winners = won.map((p) => p.id);
    if (caller && !won.includes(caller)) {
      caller.roundScore *= RULES.wrongStopTimes;
      caller.doubled = true;
    }
    for (const p of this.players) p.total += p.roundScore;
    this.say(`${won.map((p) => p.name).join(' and ')} won with ${low}`);
  }

  // Remove a pending card from the turn, moving on when none are left.
  take(i) {
    const [c] = this.turn.pending.splice(i, 1);
    return c;
  }
  settle() { this.turn.stage = this.turn.pending.length ? 'resolve' : 'end'; }

  // A power that has nothing to act on is simply discarded.
  usable(card, me) {
    if (card.r === 'J') return this.slots(me).length > 0 && this.players.some((p) => p !== me && this.slots(p).length);
    if (card.r === 'Q') return this.slots(me).length > 0;
    return true;
  }

  // Host only: move past someone who has dropped off.
  skip() {
    need(this.phase === 'play', 'Nothing to skip');
    const p = this.player(this.turn.pid);
    this.dead.push(...this.turn.pending);
    this.say(`${p.name} was skipped`);
    this.endTurn();
  }

  // ---------- player actions ----------
  act(pid, a) {
    const me = this.player(pid);
    need(me, 'You are not in this room');

    if (a.type === 'dismiss') { me.peek = null; return; }
    if (this.phase === 'peek') {
      need(!me.ready, 'Waiting for the others');
      if (a.type === 'shuffle') {
        need(!me.looked, 'You already looked at your cards');
        shuffle(me.hand);
        return;
      }
      if (a.type === 'look') { me.looked = true; return; }
      if (a.type === 'ready') {
        need(me.looked, 'Look at your bottom two first');
        me.ready = true;
        if (this.players.every((p) => p.ready)) this.beginPlay();
        return;
      }
      throw new GameError('Look at your cards first');
    }

    need(this.phase === 'play', 'No round in progress');
    const t = this.turn;
    need(t.pid === pid, 'It is not your turn');

    if (['burn', 'end', 'stop'].includes(a.type)) need(t.stage !== 'resolve', 'Play the card you pulled first');

    switch (a.type) {
      case 'draw': {
        need(t.stage === 'start', 'You already pulled a card');
        const c = this.pull();
        need(c, 'No cards left to pull');
        t.pending = [c];
        t.stage = 'resolve';
        me.peek = null;
        this.say(`${me.name} pulled a card`);
        return;
      }
      case 'burn': {
        const top = this.dead[this.dead.length - 1];
        need(top, 'The dead pile is empty');
        const s = this.findSlot(me, a.slot);
        if (s.card.r === top.r) {
          me.hand[me.hand.indexOf(s)] = null;
          this.dead.push(s.card);
          this.say(`${me.name} burned ${article(s.card.r)}`);
        } else {
          const added = [];
          for (let i = 0; i < RULES.wrongBurnPenalty; i++) {
            const c = this.pull();
            if (c) added.push(this.addCard(me, c).id);
          }
          this.say(`${me.name} tried to burn ${article(s.card.r)} and took a penalty card`, [s.id, ...added]);
        }
        return;
      }
      case 'stop': {
        need(!this.stopper, 'Stop has already been called');
        this.stopper = pid;
        this.lastTurns = this.players.map((p) => p.id);
        this.say(`${me.name} called stop! One last turn each`);
        this.endTurn(true); // the caller still gets a last turn, after everyone else
        return;
      }
      case 'end':
        need(t.stage === 'end', 'Pull a card first');
        this.endTurn();
        return;
    }

    // Everything below plays one pending card.
    need(t.stage === 'resolve', 'Pull a card first');
    const i = Number.isInteger(a.i) ? a.i : 0;
    const card = t.pending[i];
    need(card, 'That card is no longer there');
    const power = POWERS.includes(card.r);

    switch (a.type) {
      case 'swap': {
        need(!power, 'You must use this card’s power');
        const s = this.findSlot(me, a.slot);
        this.take(i);
        this.dead.push(s.card);
        this.say(`${me.name} kept a card and threw out ${article(s.card.r)}`, [s.id]);
        s.card = card;
        break;
      }
      case 'discard':
        need(!power || !this.usable(card, me), 'You must use this card’s power');
        this.take(i);
        this.dead.push(card);
        this.say(`${me.name} threw out ${article(card.r)}`);
        break;
      case 'jack': {
        need(card.r === 'J', 'That is not a jack');
        need(a.target !== pid, 'Pick another player');
        const other = this.player(a.target);
        const mine = this.findSlot(me, a.slot);
        const theirs = this.findSlot(other, a.theirSlot);
        this.take(i);
        this.dead.push(card);
        [mine.card, theirs.card] = [theirs.card, mine.card];
        me.peek = { card: mine.card, slot: mine.id, why: `You took this from ${other.name}` };
        this.say(`${me.name} played a jack and swapped a card with ${other.name}`, [mine.id, theirs.id]);
        break;
      }
      case 'queen': {
        need(card.r === 'Q', 'That is not a queen');
        const s = this.findSlot(me, a.slot);
        this.take(i);
        this.dead.push(card);
        me.peek = { card: s.card, slot: s.id, why: 'Your face down card' };
        this.say(`${me.name} played a queen and looked at a card`, [s.id]);
        break;
      }
      case 'king': {
        need(card.r === 'K', 'That is not a king');
        this.take(i);
        this.dead.push(card);
        const got = [this.pull(), this.pull()].filter(Boolean);
        t.pending.push(...got);
        this.say(`${me.name} played a king and took ${got.length} more`);
        break;
      }
      case 'joker': {
        need(card.r === 'JOKER', 'That is not a joker');
        need(Array.isArray(a.targets) && a.targets.length === 2, 'Pick who gets the two cards');
        const to = a.targets.map((x) => this.player(x));
        need(to.every((p) => p && p !== me), 'Pick other players');
        this.take(i);
        this.dead.push(card);
        const ids = [];
        for (const p of to) {
          const c = this.pull();
          if (c) ids.push(this.addCard(p, c).id);
        }
        const who = to[0] === to[1] ? `${to[0].name} two cards` : `${to[0].name} and ${to[1].name} a card each`;
        this.say(`${me.name} played a joker and gave ${who}`, ids);
        break;
      }
      default:
        throw new GameError('Unknown move');
    }
    this.settle();
  }

  // ---------- what one player is allowed to see ----------
  view(pid) {
    const me = this.player(pid);
    const open = this.phase === 'reveal';
    const mine = this.turn && this.turn.pid === pid;
    return {
      you: pid,
      phase: this.phase,
      round: this.round,
      min: RULES.minPlayers,
      max: RULES.maxPlayers,
      deck: this.deck.length,
      dead: this.dead[this.dead.length - 1] || null,
      deadCount: this.dead.length,
      stopper: this.stopper,
      winners: this.winners,
      log: this.log.slice(-15),
      last: this.last,
      peek: me.peek,
      looked: !!me.looked,
      turn: this.turn && {
        pid: this.turn.pid,
        stage: this.turn.stage,
        count: this.turn.pending.length,
        pending: mine ? this.turn.pending.map((c) => ({ ...c, pts: points(c), usable: this.usable(c, me) })) : null,
      },
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        total: p.total,
        roundScore: p.roundScore,
        doubled: !!p.doubled,
        ready: p.ready,
        hand: p.hand.map((s, i) => {
          if (!s) return null;
          // Odd positions are the bottom row (cards are laid out in columns of two).
          const peeking = this.phase === 'peek' && p === me && me.looked && !me.ready && i % 2 === 1;
          return open || peeking ? { id: s.id, card: s.card, pts: points(s.card) } : { id: s.id };
        }),
      })),
    };
  }
}

module.exports = { Game, GameError, RULES, points, newDeck };

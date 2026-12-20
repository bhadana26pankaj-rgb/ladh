/* Ladh game engine.
   Pure logic, no DOM. Works in the browser (window.Ladh) and in Node (require). */
(function (root) {
  'use strict';

  const SUITS = ['S', 'H', 'D', 'C'];
  const SUIT_NAME = { S: 'Spades', H: 'Hearts', D: 'Diamonds', C: 'Clubs' };
  const SUIT_SYM = { S: '♠', H: '♥', D: '♦', C: '♣' };
  const RANK_NAME = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };

  const rankLabel = r => RANK_NAME[r] || String(r);
  const cardLabel = c => rankLabel(c.r) + SUIT_SYM[c.s];
  const cardId = c => c.s + c.r;
  const sameCard = (a, b) => a.s === b.s && a.r === b.r;

  // Small seeded random generator (mulberry32), so a seed always gives the same deal.
  function rng(seed) {
    let a = (seed >>> 0) || 1;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function sortHand(hand) {
    const order = { S: 0, H: 1, D: 2, C: 3 };
    return hand.sort((a, b) => order[a.s] - order[b.s] || b.r - a.r);
  }

  /* opts: { players: 2..6, seed, names[], human: index or -1,
             freeChoice: false, immediateCut: true } */
  function newGame(opts) {
    const n = opts.players | 0;
    if (n < 2 || n > 6) throw new Error('Ladh needs 2 to 6 players');
    const rand = rng(opts.seed);
    const deck = [];
    for (const s of SUITS) for (let r = 2; r <= 14; r++) deck.push({ s, r });
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    const players = [];
    for (let i = 0; i < n; i++) {
      players.push({
        name: (opts.names && opts.names[i]) || 'Player ' + (i + 1),
        human: i === opts.human,
        hand: [],
        out: false,
        place: 0
      });
    }
    deck.forEach((c, i) => players[i % n].hand.push(c));
    players.forEach(p => sortHand(p.hand));

    const starter = players.findIndex(p => p.hand.some(c => c.s === 'S' && c.r === 14));
    const g = {
      rand, voids: {},
      n,
      seed: opts.seed,
      rules: { freeChoice: !!opts.freeChoice, immediateCut: opts.immediateCut !== false },
      players,
      hand: 1,               // trick number
      first: true,           // the opening trick must start with A♠
      leader: starter,
      current: starter,
      trick: [],             // [{p, card}]
      order: [],             // seats taking part in this trick, in play order
      leadSuit: null,
      cut: false,
      discard: [],
      finished: [],          // seats in the order they went out
      over: false,
      loser: -1,
      last: null,            // result of the last finished trick
      log: []
    };
    say(g, 'info', 'New deal: ' + n + ' players, seed ' + opts.seed + '.');
    say(g, 'lead', players[starter].name + ' holds A♠ and opens hand #1.');
    startTrick(g, starter);
    return g;
  }

  function say(g, kind, text) { g.log.push({ kind, text, hand: g.hand }); }

  function active(g) { return g.players.map((p, i) => i).filter(i => !g.players[i].out); }

  function nextActiveFrom(g, seat) {
    for (let k = 1; k <= g.n; k++) {
      const i = (seat + k) % g.n;
      if (!g.players[i].out) return i;
    }
    return -1;
  }

  function startTrick(g, leader) {
    g.leader = leader;
    g.current = leader;
    g.trick = [];
    g.leadSuit = null;
    g.cut = false;
    // Everyone still holding cards takes part, clockwise from the leader.
    g.order = [];
    for (let k = 0; k < g.n; k++) {
      const i = (leader + k) % g.n;
      if (!g.players[i].out) g.order.push(i);
    }
  }

  function legalMoves(g, seat) {
    if (g.over || seat !== g.current) return [];
    const hand = g.players[seat].hand;
    if (g.trick.length === 0) {
      if (g.first) return hand.filter(c => c.s === 'S' && c.r === 14);
      return hand.slice();
    }
    if (g.rules.freeChoice) return hand.slice();
    const follow = hand.filter(c => c.s === g.leadSuit);
    return follow.length ? follow : hand.slice();
  }

  // Highest card of the led suit played so far: {p, card} or null.
  function highest(g) {
    let best = null;
    for (const t of g.trick) {
      if (t.card.s !== g.leadSuit) continue;
      if (!best || t.card.r > best.card.r) best = t;
    }
    return best;
  }

  /* Play a card. Returns an event:
     {type:'play'} or {type:'trick', result} when the trick ended. Throws on an illegal move. */
  function play(g, seat, card) {
    if (g.over) throw new Error('Game is over');
    if (seat !== g.current) throw new Error('Not this player\u2019s turn');
    const legal = legalMoves(g, seat);
    const pick = legal.find(c => sameCard(c, card));
    if (!pick) throw new Error('Illegal card ' + cardLabel(card));
    const hand = g.players[seat].hand;
    hand.splice(hand.findIndex(c => sameCard(c, pick)), 1);

    const name = g.players[seat].name;
    if (g.trick.length === 0) {
      g.leadSuit = pick.s;
      g.trick.push({ p: seat, card: pick });
      say(g, 'lead', name + ' leads ' + cardLabel(pick) + ' (suit: ' + SUIT_NAME[pick.s] + ').');
    } else if (pick.s === g.leadSuit) {
      g.trick.push({ p: seat, card: pick });
      say(g, 'play', name + ' follows with ' + cardLabel(pick) + '.');
    } else {
      g.trick.push({ p: seat, card: pick, cut: true });
      g.cut = true;
      (g.voids[seat] = g.voids[seat] || {})[g.leadSuit] = true;
      say(g, 'cut', name + ' cuts with ' + cardLabel(pick) + '. Cut!');
      if (g.rules.immediateCut) return { type: 'trick', result: resolve(g) };
    }

    if (g.trick.length >= g.order.length) return { type: 'trick', result: resolve(g) };
    g.current = g.order[g.trick.length];
    return { type: 'play' };
  }

  function resolve(g) {
    const best = highest(g);
    const cards = g.trick.map(t => t.card);
    const result = {
      hand: g.hand,
      cut: g.cut,
      collector: -1,
      winner: best.p,
      cards: g.trick.slice(),
      leadSuit: g.leadSuit,
      newlyOut: []
    };
    let next;
    if (g.cut) {
      result.collector = best.p;
      const p = g.players[best.p];
      p.hand.push(...cards);
      sortHand(p.hand);
      say(g, 'collect', p.name + ' had the highest ' + SUIT_NAME[g.leadSuit] + ' (' + cardLabel(best.card) +
        ') and picks up ' + cards.length + ' cards.');
      next = best.p;
    } else {
      g.discard.push(...cards);
      say(g, 'clean', 'Clean hand. ' + g.players[best.p].name + ' wins with ' + cardLabel(best.card) +
        '; ' + cards.length + ' cards go to the discard pile.');
      next = best.p;
      // Last two players: if the winner just played their last card, the other player's cards
      // are shuffled and split between the two of them, and the winner starts the next round.
      const other = g.order.find(i => i !== best.p);
      if (g.order.length === 2 && g.players[best.p].hand.length === 0 && other != null && g.players[other].hand.length >= 2) {
        const pool = g.players[other].hand.splice(0);
        const rnd = g.rand || Math.random;
        for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
        const half = Math.floor(pool.length / 2);
        g.players[best.p].hand.push(...pool.slice(0, half));
        g.players[other].hand.push(...pool.slice(half));
        sortHand(g.players[best.p].hand); sortHand(g.players[other].hand);
        if (g.voids) { delete g.voids[best.p]; delete g.voids[other]; }
        result.split = { winner: best.p, other, count: pool.length, got: half };
        say(g, 'split', g.players[best.p].name + ' played the highest last card, so ' + g.players[other].name + '\u2019s ' + pool.length + ' cards are shuffled and shared between them.');
      }
    }

    // Anyone who has emptied their hand is out (the collector never is).
    g.players.forEach((p, i) => {
      if (!p.out && p.hand.length === 0) {
        p.out = true;
        g.finished.push(i);
        p.place = g.finished.length;
        result.newlyOut.push(i);
        say(g, 'out', p.name + ' has no cards left and is safe (#' + p.place + ').');
      }
    });

    g.first = false;
    g.last = result;
    const left = active(g);
    if (left.length <= 1) {
      g.over = true;
      g.loser = left.length ? left[0] : -1;
      g.current = -1;
      if (g.loser >= 0) say(g, 'over', g.players[g.loser].name + ' is left holding cards and is the Ladh!');
      else say(g, 'over', 'Everyone went out on the same hand. No Ladh this time.');
      result.over = true;
      result.loser = g.loser;
      return result;
    }
    if (g.players[next].out) next = nextActiveFrom(g, next);
    result.nextLeader = next;
    g.hand++;
    startTrick(g, next);
    say(g, 'lead', g.players[next].name + ' leads hand #' + g.hand + '.');
    return result;
  }

  /* A player whose turn it is to lead may take another player's whole hand
     (the other player chose to give it). The giver has no cards left, so they are out. */
  function canTake(g, from, to) {
    return !g.over && g.current === from && g.trick.length === 0 && to !== from &&
      g.players[to] && !g.players[to].out && g.players[to].hand.length > 0 && g.askedHand !== g.hand;
  }
  function takeHand(g, from, to) {
    if (!canTake(g, from, to)) throw new Error('Can\u2019t take that hand now');
    const a = g.players[from], b = g.players[to];
    const count = b.hand.length;
    a.hand.push(...b.hand); b.hand = [];
    if (g.voids) delete g.voids[from];
    sortHand(a.hand);
    g.askedHand = g.hand;
    say(g, 'collect', a.name + ' took ' + b.name + '\u2019s ' + count + ' cards.');
    b.out = true; g.finished.push(to); b.place = g.finished.length;
    say(g, 'out', b.name + ' has no cards left and is safe (#' + b.place + ').');
    const result = { from, to, count, newlyOut: [to] };
    const left = active(g);
    if (left.length <= 1) {
      g.over = true; g.loser = left.length ? left[0] : -1; g.current = -1;
      say(g, 'over', g.players[g.loser].name + ' is left holding cards and is the Ladh!');
      result.over = true; result.loser = g.loser;
    } else startTrick(g, from);
    return result;
  }

  /* Bot choice, same strategy as the original engine:
     - Leading hand #2+: shortest non-Spades suit, lowest card (else lowest valid card).
     - Following suit: lowest card of the required suit, to avoid winning or collecting.
     - Void (cutting): highest card in hand, to dump the biggest penalty on the collector. */
  function botMove(g, seat) {
    const legal = legalMoves(g, seat);
    if (legal.length <= 1) return legal[0];
    const low = arr => arr.slice().sort((a, b) => a.r - b.r)[0];
    const rnd = g.rand || Math.random;
    if (g.trick.length === 0) {
      // Lead a suit nobody is known to be out of (so the bot isn't cut straight away),
      // then the shorter suit, with a random pick between equals so play varies.
      const voidCount = s => active(g).filter(i => i !== seat && g.voids && g.voids[i] && g.voids[i][s]).length;
      const count = {};
      legal.forEach(c => { count[c.s] = (count[c.s] || 0) + 1; });
      const score = s => voidCount(s) * 100 + (s === 'S' ? 20 : 0) + count[s] + rnd() * 3;
      const suits = Object.keys(count).map(s => [s, score(s)]).sort((a, b) => a[1] - b[1]);
      const inSuit = legal.filter(c => c.s === suits[0][0]).sort((a, b) => a.r - b.r);
      // Usually the lowest card, sometimes the second lowest.
      return inSuit.length > 1 && rnd() < 0.3 ? inSuit[1] : inSuit[0];
    }
    const follow = legal.filter(c => c.s === g.leadSuit);
    if (follow.length) return low(follow);
    return legal.slice().sort((a, b) => b.r - a.r)[0];
  }

  const Ladh = {
    SUITS, SUIT_NAME, SUIT_SYM, rankLabel, cardLabel, cardId, sameCard,
    newGame, legalMoves, play, botMove, highest, active, rng, canTake, takeHand
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Ladh;
  else root.Ladh = Ladh;
})(typeof self !== 'undefined' ? self : this);

const http = require('http'), fs = require('fs'), path = require('path');
const { WebSocketServer } = require('ws');
const { PORT = 3000 } = process.env;
const BOT_TOKEN = process.env.BOT_TOKEN?.trim();
const WEBAPP_URL = (process.env.WEBAPP_URL || process.env.RENDER_EXTERNAL_URL || '').trim().replace(/\/$/, '');
const page = path.join(__dirname, 'public', 'index.html');

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  fs.createReadStream(page).pipe(res);
});

const rooms = new Map();
const bank = new Map(), STAKE = 100; // віртуальні фішки, живуть до перезапуску
const coins = uid => bank.get(uid) ?? 1000;
const PRICES = { classic: 0, vintage: 300, night: 500, neon: 800 }, inventory = new Map();
const owned = uid => inventory.get(uid) || ['classic'];
let botLink = ''; // посилання на бота, дізнаємось через getMe
const rank = c => +c.slice(0, -1), suit = c => c.slice(-1);

function deal(room) {
  for (const p of room.players)
    bank.set(p.uid, (coins(p.uid) < STAKE ? 1000 : coins(p.uid)) - STAKE);
  const deck = [];
  for (const s of '♠♥♦♣') for (let r = 6; r <= 14; r++) deck.push(r + s);
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  const hands = room.players.map(() => deck.splice(0, 6));
  const trump = suit(deck[0]); // козир лежить унизу колоди
  const low = hands.map(h => Math.min(99, ...h.filter(c => suit(c) === trump).map(rank)));
  const att = low.indexOf(Math.min(...low));
  room.g = { deck, hands, trump, trumpCard: deck[0], table: [], att,
    def: (att + 1) % hands.length, passed: new Set(), limit: 6, over: null };
}

// наступний після i гравець, у якого ще є карти
function next(g, i) {
  const n = g.hands.length;
  for (let k = 1; k <= n; k++) if (g.hands[(i + k) % n].length) return (i + k) % n;
  return i;
}
const attackers = g => [...g.hands.keys()].filter(p => p !== g.def && g.hands[p].length);

function endRound(g, took) {
  const def = g.def, n = g.hands.length;
  if (took) g.hands[def].push(...g.table.flat().filter(Boolean));
  g.table = [];
  g.passed.clear();
  // добирають по колу від того, хто ходив; захисник останній
  const order = [...g.hands.keys()].map(k => (g.att + k) % n).filter(p => p !== def);
  for (const p of [...order, def])
    while (g.hands[p].length < 6 && g.deck.length) g.hands[p].push(g.deck.pop());
  const left = [...g.hands.keys()].filter(p => g.hands[p].length);
  if (!g.deck.length && left.length < 2) g.over = left.length ? left[0] : 'draw';
  g.att = !took && g.hands[def].length ? def : next(g, def);
  g.def = next(g, g.att);
  g.limit = Math.min(6, g.hands[g.def].length);
}

// чи час завершувати раунд
function check(g) {
  if (!g.table.length || !g.table.every(x => x[1])) return;
  if (!g.hands[g.def].length || g.table.length >= g.limit ||
      attackers(g).every(p => g.passed.has(p))) endRound(g, false);
}

const beats = (d, a, t) =>
  (suit(d) === suit(a) && rank(d) > rank(a)) || (suit(d) === t && suit(a) !== t);

function move(g, p, m) {
  if (g.over !== null) return;
  const hand = g.hands[p], defending = p === g.def;
  const open = g.table.find(x => !x[1]);
  if (m.type === 'card' && hand.includes(m.card)) {
    if (defending) {
      if (!open || !beats(m.card, open[0], g.trump)) return;
      open[1] = m.card;
    } else {
      const ranks = g.table.flat().filter(Boolean).map(rank);
      if (!ranks.length && p !== g.att) return; // перший хід тільки в нападника
      if (g.table.length >= g.limit || (ranks.length && !ranks.includes(rank(m.card)))) return;
      g.table.push([m.card, null]);
    }
    hand.splice(hand.indexOf(m.card), 1);
    g.passed.clear();
    check(g);
  } else if (m.type === 'take' && defending && open) endRound(g, true);
  else if (m.type === 'pass' && !defending && g.table.length && !open) {
    g.passed.add(p);
    check(g);
  }
}

function payout(room) {
  const g = room.g;
  if (!g || g.over === null || g.paid) return;
  g.paid = true;
  const win = room.players.filter((_, i) => i !== g.over);
  for (const p of win) bank.set(p.uid, coins(p.uid) + STAKE * room.players.length / win.length);
}

function send(room) {
  payout(room);
  const n = room.players.length;
  room.players.forEach((pl, i) => {
    if (pl.ws.readyState !== 1) return;
    const g = room.g;
    const opps = room.players.slice(1).map((_, k) => {
      const j = (i + k + 1) % n, o = room.players[j];
      return { id: j, name: o.name, photo: o.photo, coins: coins(o.uid), online: o.ws.readyState === 1, cards: g?.hands[j].length };
    });
    pl.ws.send(JSON.stringify({ link: botLink, me: i, size: room.size, coins: coins(pl.uid), bank: g ? STAKE * n : 0, opps,
      game: g && { hand: g.hands[i], table: g.table, trump: g.trump, trumpCard: g.trumpCard,
        deck: g.deck.length, att: g.att, def: g.def, passed: g.passed.has(i), over: g.over } }));
  });
}

new WebSocketServer({ server, maxPayload: 2048 }).on('connection', ws => {
  let room, i;
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m) return;
    if ((m.type === 'hello' || m.type === 'buy') && typeof m.uid === 'string') {
      const have = owned(m.uid), price = PRICES[m.skin];
      if (m.type === 'buy' && price > 0 && !have.includes(m.skin) && coins(m.uid) >= price) {
        bank.set(m.uid, coins(m.uid) - price);
        inventory.set(m.uid, [...have, m.skin]);
      }
      return ws.send(JSON.stringify({ coins: coins(m.uid), owned: owned(m.uid), prices: PRICES,
        rooms: [...rooms].filter(([id, r]) => !r.g && r.players.length && !id.startsWith('x')).slice(0, 30)
          .map(([id, r]) => ({ id, size: r.size, count: r.players.length, host: r.players[0].name })) }));
    }
    if (m.type === 'join' && !room) {
      if (typeof m.room !== 'string' || typeof m.uid !== 'string') return;
      const r = rooms.get(m.room) || { players: [], size: +(m.room.match(/_([234])$/)?.[1] || 2) };
      let n = r.players.findIndex(p => p.uid === m.uid);
      if (n < 0) {
        if (r.players.length >= r.size) return ws.close(4000);
        n = r.players.push({ uid: m.uid }) - 1;
      }
      Object.assign(r.players[n], { ws, name: String(m.name || 'Гравець').slice(0, 20),
        photo: typeof m.photo === 'string' && m.photo.startsWith('https://') && m.photo.length < 500 ? m.photo : '' });
      room = r; i = n; rooms.set(m.room, r);
      if (r.players.length === r.size && !r.g) deal(r);
    } else if (!room) return;
    else if (m.type === 'again' && room.g?.over != null) deal(room);
    else if (room.g) move(room.g, room.players.findIndex(p => p.ws === ws), m);
    room.seen = Date.now();
    send(room);
  });
  ws.on('close', () => {
    if (!room) return;
    if (!room.g) { // гра ще не почалась: звільняємо місце
      room.players = room.players.filter(p => p.ws !== ws);
      if (!room.players.length) rooms.forEach((r, k) => r === room && rooms.delete(k));
    }
    send(room);
  });
});

setInterval(() => rooms.forEach((r, k) => { // чистимо покинуті кімнати
  if (Date.now() - r.seen > 36e5 && r.players.every(p => p.ws.readyState !== 1)) rooms.delete(k);
}), 6e5);

// бот: на /start надсилає кнопку з грою
async function bot(offset = 0) {
  const api = (method, body) => fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
  try {
    if (!botLink) botLink = 'https://t.me/' + (await api('getMe', {})).result.username;
    const { result = [] } = await api('getUpdates', { offset, timeout: 30 });
    for (const u of result) {
      offset = u.update_id + 1;
      if (u.message?.text?.startsWith('/start'))
        await api('sendMessage', { chat_id: u.message.chat.id, text: 'Зіграємо в дурака?',
          reply_markup: { inline_keyboard: [[{ text: 'Грати', web_app: { url: WEBAPP_URL + (/^\/start [\w-]{1,40}$/.test(u.message.text) ? '?room=' + u.message.text.slice(7) : '') } }]] } });
    }
  } catch (e) { console.error(e.message); }
  setTimeout(() => bot(offset), 1000);
}
if (BOT_TOKEN && WEBAPP_URL) bot();
else console.log('Бот вимкнений: немає BOT_TOKEN або WEBAPP_URL');
server.listen(PORT, () => console.log('http://localhost:' + PORT));

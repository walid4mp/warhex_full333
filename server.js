require('dotenv').config();
const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cors = require('cors');
const { Server } = require('socket.io');

const db = require('./db');

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';
const NODE_ENV = process.env.NODE_ENV || 'development';
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || '*';
const BASE_URL = process.env.PUBLIC_BASE_URL || '';

db.initPg();

function signToken(username) {
  return jwt.sign({ username }, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });
}
function verifyToken(token) {
  try { return jwt.verify(token, JWT_SECRET); }
  catch { return null; }
}
function getIceServers() {
  const ice = [{ urls: process.env.STUN_URL || 'stun:stun.l.google.com:19302' }];
  if (process.env.TURN_URL) {
    ice.push({
      urls: process.env.TURN_URL,
      username: process.env.TURN_USERNAME || '',
      credential: process.env.TURN_CREDENTIAL || '',
    });
  }
  return ice;
}
function createBaseUrl(req) {
  if (BASE_URL) return BASE_URL.replace(/\/$/, '');
  return `${req.protocol}://${req.get('host')}`;
}
function roomUrl(code) {
  return `${BASE_URL || ''}/join/${code}`;
}
function normalizeRoomCode(input) {
  const raw = String(typeof input === 'object' ? input?.code || '' : input || '').trim();
  const match = raw.match(/([A-Z0-9]{6})$/i);
  return match ? match[1].toUpperCase() : raw.toUpperCase();
}
function clampPlayers(gameType, requested) {
  const hard = { chess: 2, warhex: 2, connect4: 2, ludo: 4, jackaroo: 4 }[gameType] || 4;
  return Math.max(2, Math.min(hard, Number(requested || hard)));
}

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: CLIENT_ORIGIN, methods: ['GET', 'POST'] },
  maxHttpBufferSize: 1e6,
});

app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(cors({ origin: CLIENT_ORIGIN }));
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 40, message: { error: 'طلبات كثيرة، حاول لاحقًا' } });
const apiLimiter = rateLimit({ windowMs: 60 * 1000, max: 120, message: { error: 'طلبات كثيرة' } });
app.use('/api/', apiLimiter);
app.use('/api/login', authLimiter);
app.use('/api/register', authLimiter);

async function authMiddleware(req, res, next) {
  const decoded = verifyToken((req.headers.authorization || '').replace('Bearer ', ''));
  if (!decoded) return res.status(401).json({ error: 'غير مصرح' });
  const user = await db.findUser(decoded.username);
  if (!user) return res.status(401).json({ error: 'انتهت الجلسة' });
  req.user = db.safeUser(user);
  next();
}

const CONTACT = {
  whatsapp: 'https://wa.me/213779109990',
  instagram: 'https://www.instagram.com/wh.s.8',
  facebook: 'https://www.facebook.com/profile.php?id=61570663858487',
  email: 'mailto:ww608352@gmail.com',
};

async function buildBootstrap(username) {
  const user = db.safeUser(await db.findUser(username));
  const [history, social, leaderboardGlobal, leaderboardLocal, leaderboardFriends] = await Promise.all([
    db.getMatchHistory(username, 12),
    db.listSocial(username),
    db.getLeaderboard(20, 'global', username),
    db.getLeaderboard(20, 'local', username),
    db.getLeaderboard(20, 'friends', username),
  ]);
  return {
    user,
    history,
    social,
    store: db.getStore(),
    tournaments: db.getTournaments(),
    leaderboards: {
      global: leaderboardGlobal,
      local: leaderboardLocal,
      friends: leaderboardFriends,
    },
    season: {
      key: db.seasonKey(),
      reset_mode: 'seasonal',
      reward_slots: [10, 100],
    },
    contact: CONTACT,
  };
}

const userSockets = new Map();
const rooms = new Map();
const socketToRoom = new Map();
const socketToUser = new Map();

function bindUserSocket(username, socketId) {
  if (!userSockets.has(username)) userSockets.set(username, new Set());
  userSockets.get(username).add(socketId);
}
function unbindUserSocket(username, socketId) {
  const set = userSockets.get(username);
  if (!set) return;
  set.delete(socketId);
  if (set.size === 0) userSockets.delete(username);
}
function emitToUser(username, event, payload) {
  const set = userSockets.get(username);
  if (!set) return;
  for (const socketId of set) io.to(socketId).emit(event, payload);
}

function roomSnapshot(room) {
  return {
    code: room.code,
    name: room.name,
    gameType: room.gameType,
    hostId: room.hostId,
    mode: room.mode,
    stake: room.stake,
    stakePool: room.stakePool || 0,
    maxPlayers: room.maxPlayers,
    allowSpectators: room.allowSpectators,
    inviteLink: room.inviteLink,
    players: room.players,
    spectators: room.spectators,
    chat: room.chat.slice(-80),
    gameState: room.gameState || null,
    startedAt: room.startedAt || null,
  };
}
function emitRoom(room) {
  io.to(room.code).emit('room:update', roomSnapshot(room));
}

async function chargeStake(username, stake) {
  if (!stake?.amount || Number(stake.amount) <= 0) return true;
  const user = db.safeUser(await db.findUser(username));
  const currency = stake.currency === 'gems' ? 'gems' : 'coins';
  const amount = Number(stake.amount);
  if ((user[currency] || 0) < amount) return false;
  await db.updateUserStats(username, currency === 'coins' ? { coinsDelta: -amount } : { gemsDelta: -amount });
  return true;
}
async function refundStake(username, stake) {
  if (!stake?.amount || Number(stake.amount) <= 0) return;
  const amount = Number(stake.amount);
  await db.updateUserStats(username, stake.currency === 'gems' ? { gemsDelta: amount } : { coinsDelta: amount });
}
async function distributeStakeReward(room, winnerUsername, isDraw) {
  if (!room.stake?.amount || !room.stakePool) return;
  const currency = room.stake.currency === 'gems' ? 'gems' : 'coins';
  const totalReward = Math.floor(room.stakePool * 0.9);
  if (isDraw) {
    const share = Math.floor(totalReward / Math.max(1, room.players.length || 1));
    for (const p of room.players) {
      await db.updateUserStats(p.username, currency === 'coins' ? { coinsDelta: share } : { gemsDelta: share });
    }
  } else if (winnerUsername) {
    await db.updateUserStats(winnerUsername, currency === 'coins' ? { coinsDelta: totalReward } : { gemsDelta: totalReward });
  }
}

async function finishMatch(room) {
  if (!room.gameState || room.finished) return;
  room.finished = true;
  const gs = room.gameState;
  const winnerUsername = gs.winnerUsername || gs.winner || null;
  const isDraw = gs.winner === 'draw' || !winnerUsername;
  const players = room.players.map(p => {
    const result = isDraw ? 'draw' : p.username === winnerUsername ? 'win' : 'loss';
    return {
      username: p.username,
      color: gs.playerColors?.[p.username] || p.color || null,
      result,
    };
  });

  await db.saveMatch({
    game_type: room.gameType,
    room_code: room.code,
    players,
    winner: winnerUsername,
    state_snapshot: gs,
    duration_sec: room.startedAt ? Math.floor((Date.now() - room.startedAt) / 1000) : 0,
    mode: room.mode,
    stake: room.stake,
  });

  for (const p of players) {
    await db.updateUserStats(p.username, {
      win: p.result === 'win',
      loss: p.result === 'loss',
      draw: p.result === 'draw',
      xpGain: p.result === 'win' ? 110 : p.result === 'draw' ? 40 : 20,
      coinsDelta: p.result === 'win' ? 80 : p.result === 'draw' ? 25 : 5,
      gemsDelta: p.result === 'win' ? 5 : 0,
      seasonPointsDelta: p.result === 'win' ? 40 : p.result === 'draw' ? 12 : 3,
      rankPointsDelta: p.result === 'win' ? 28 : p.result === 'draw' ? 10 : -8,
    });
    emitToUser(p.username, 'profile:refresh', await buildBootstrap(p.username));
  }
  await distributeStakeReward(room, winnerUsername, isDraw);
}

app.get('/api/health', (_, res) => res.json({ ok: true, db: db.isPG() ? 'postgresql' : 'json', ts: Date.now() }));
app.get('/api/ice-servers', (_, res) => res.json({ iceServers: getIceServers() }));

app.post('/api/register', async (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  const email = String(req.body.email || '').trim();
  const phone = String(req.body.phone || '').trim();
  if (username.length < 3 || username.length > 24) return res.status(400).json({ error: 'اسم المستخدم يجب أن يكون بين 3 و24 حرفًا' });
  if (password.length < 4) return res.status(400).json({ error: 'كلمة المرور قصيرة' });
  if (email && !/^\S+@\S+\.\S+$/.test(email)) return res.status(400).json({ error: 'البريد الإلكتروني غير صالح' });
  if (await db.findUser(username)) return res.status(409).json({ error: 'اسم المستخدم مستخدم بالفعل' });
  if (email && await db.findUser(email)) return res.status(409).json({ error: 'البريد مستخدم بالفعل' });
  if (phone && await db.findUser(phone)) return res.status(409).json({ error: 'الهاتف مستخدم بالفعل' });

  const hash = bcrypt.hashSync(password, 12);
  const user = await db.createUser({
    username,
    passwordHash: hash,
    email,
    phone,
    gender: req.body.gender || 'male',
    bio: req.body.bio || '',
    avatar: req.body.avatar || '🛡️',
    avatar_url: req.body.avatar_url || '',
    country: req.body.country || 'DZ',
    locale: req.body.locale || 'ar',
  });
  res.json({ token: signToken(username), user: db.safeUser(user), bootstrap: await buildBootstrap(username) });
});

app.post('/api/login', async (req, res) => {
  const identifier = String(req.body.identifier || req.body.username || '').trim();
  const password = String(req.body.password || '');
  const user = await db.findUser(identifier);
  if (!user || !bcrypt.compareSync(password, user.password_hash || user.password || '')) {
    return res.status(401).json({ error: 'بيانات الدخول غير صحيحة' });
  }
  await db.setLastLogin(user.username);
  res.json({ token: signToken(user.username), user: db.safeUser(await db.findUser(user.username)), bootstrap: await buildBootstrap(user.username) });
});

app.get('/api/bootstrap', authMiddleware, async (req, res) => {
  res.json(await buildBootstrap(req.user.username));
});

app.get('/api/profile', authMiddleware, async (req, res) => {
  res.json({ user: db.safeUser(await db.findUser(req.user.username)) });
});

app.put('/api/profile', authMiddleware, async (req, res) => {
  const updated = await db.updateProfile(req.user.username, req.body || {});
  const safe = db.safeUser(updated);
  emitToUser(req.user.username, 'profile:refresh', await buildBootstrap(req.user.username));
  res.json({ user: safe });
});

app.post('/api/settings', authMiddleware, async (req, res) => {
  const updated = await db.updateProfile(req.user.username, { settings: req.body.settings || {} });
  res.json({ user: db.safeUser(updated) });
});

app.get('/api/leaderboard', authMiddleware, async (req, res) => {
  const scope = ['global', 'local', 'friends'].includes(req.query.scope) ? req.query.scope : 'global';
  res.json({ leaderboard: await db.getLeaderboard(100, scope, req.user.username) });
});

app.get('/api/history', authMiddleware, async (req, res) => {
  res.json({ history: await db.getMatchHistory(req.user.username, 20) });
});

app.get('/api/social', authMiddleware, async (req, res) => {
  res.json(await db.listSocial(req.user.username));
});

app.post('/api/friends/request', authMiddleware, async (req, res) => {
  try {
    await db.sendFriendRequest(req.user.username, req.body.target);
    const target = await db.findUser(req.body.target);
    if (target?.username) emitToUser(target.username, 'social:refresh', await buildBootstrap(target.username));
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: mapError(e) });
  }
});

app.post('/api/friends/respond', authMiddleware, async (req, res) => {
  try {
    await db.respondFriendRequest(req.user.username, req.body.from, !!req.body.accept);
    emitToUser(req.user.username, 'social:refresh', await buildBootstrap(req.user.username));
    emitToUser(req.body.from, 'social:refresh', await buildBootstrap(req.body.from));
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: mapError(e) });
  }
});

app.get('/api/messages/:friend', authMiddleware, async (req, res) => {
  res.json({ messages: await db.getConversation(req.user.username, req.params.friend, 80) });
});

app.post('/api/messages', authMiddleware, async (req, res) => {
  const to = String(req.body.to || '').trim();
  const text = String(req.body.text || '').trim();
  if (!to || !text) return res.status(400).json({ error: 'الرسالة ناقصة' });
  const target = await db.findUser(to);
  if (!target) return res.status(404).json({ error: 'المستلم غير موجود' });
  const msg = await db.sendDM(req.user.username, target.username, text);
  emitToUser(target.username, 'dm:new', { from: req.user.username, message: msg });
  res.json({ message: msg });
});

app.get('/api/store', authMiddleware, async (_, res) => {
  res.json({ store: db.getStore() });
});

app.post('/api/store/purchase', authMiddleware, async (req, res) => {
  try {
    let result;
    if (req.body.type === 'package') result = await db.purchasePackage(req.user.username, req.body.id, 'packages');
    else if (req.body.type === 'vip') result = await db.purchasePackage(req.user.username, req.body.id, 'vip');
    else result = await db.purchaseWithCurrency(req.user.username, req.body.id);
    emitToUser(req.user.username, 'profile:refresh', await buildBootstrap(req.user.username));
    res.json(result);
  } catch (e) {
    res.status(400).json({ error: mapError(e) });
  }
});

app.post('/api/store/redeem', authMiddleware, async (req, res) => {
  try {
    const result = await db.redeemCode(req.user.username, req.body.code);
    emitToUser(req.user.username, 'profile:refresh', await buildBootstrap(req.user.username));
    res.json(result);
  } catch (e) {
    res.status(400).json({ error: mapError(e) });
  }
});

app.post('/api/daily/claim', authMiddleware, async (req, res) => {
  try {
    const result = await db.claimDaily(req.user.username);
    emitToUser(req.user.username, 'profile:refresh', await buildBootstrap(req.user.username));
    res.json(result);
  } catch (e) {
    res.status(400).json({ error: mapError(e) });
  }
});

app.get('/api/tournaments', authMiddleware, async (_, res) => {
  res.json({ tournaments: db.getTournaments() });
});

app.post('/api/tournaments/join', authMiddleware, async (req, res) => {
  const result = await db.joinTournament(req.user.username, req.body.id || 'tournament');
  emitToUser(req.user.username, 'profile:refresh', await buildBootstrap(req.user.username));
  res.json(result);
});

function mapError(e) {
  const raw = e?.message || String(e || 'error');
  return {
    target_not_found: 'المستخدم المطلوب غير موجود',
    cannot_add_self: 'لا يمكنك إضافة نفسك',
    already_friends: 'أنتم أصدقاء بالفعل',
    already_requested: 'تم إرسال الطلب مسبقًا',
    insufficient_balance: 'الرصيد غير كافٍ',
    already_claimed: 'تم استلام الجائزة اليومية اليوم',
    invalid_code: 'الكود غير صالح',
    code_used: 'تم استخدام هذا الكود سابقًا',
    gift_not_found: 'الهدية غير موجودة',
    item_not_found: 'العنصر غير موجود',
  }[raw] || 'تعذر تنفيذ الطلب';
}

io.on('connection', socket => {
  socket.on('session:auth', async token => {
    const decoded = verifyToken(token);
    if (!decoded) return socket.emit('session:auth:error', 'توكن غير صالح');
    const user = await db.findUser(decoded.username);
    if (!user) return socket.emit('session:auth:error', 'جلسة منتهية');
    const safe = db.safeUser(user);
    socket.data.username = safe.username;
    socket.data.public_id = safe.public_id;
    socket.data.user = safe;
    socketToUser.set(socket.id, safe.username);
    bindUserSocket(safe.username, socket.id);
    socket.emit('session:auth:ok', { username: safe.username, public_id: safe.public_id, socketId: socket.id });
  });

  function ensureAuth() { return !!socket.data.username; }
  function me() { return socket.data.username; }

  socket.on('room:create', async payload => {
    if (!ensureAuth()) return socket.emit('room:error', 'سجّل دخول أولاً');
    const gameType = payload?.gameType || 'chess';
    const maxPlayers = clampPlayers(gameType, payload?.maxPlayers);
    const stake = { currency: payload?.stake?.currency === 'gems' ? 'gems' : 'coins', amount: Number(payload?.stake?.amount || 0) };
    if (!(await chargeStake(me(), stake))) return socket.emit('room:error', 'الرصيد غير كافٍ لدخول هذا الرهان');

    const code = crypto.randomBytes(4).toString('hex').slice(0, 6).toUpperCase();
    const user = db.safeUser(await db.findUser(me()));
    const room = {
      code,
      name: String(payload?.name || `${gameType} arena`),
      gameType,
      mode: payload?.mode || 'online',
      hostId: socket.id,
      maxPlayers,
      allowSpectators: payload?.allowSpectators !== false,
      stake,
      stakePool: stake.amount > 0 ? stake.amount : 0,
      inviteLink: roomUrl(code),
      players: [{ socketId: socket.id, username: user.username, public_id: user.public_id, avatar: user.avatar, level: user.level, ready: false, paidStake: stake.amount > 0 }],
      spectators: [],
      chat: [{ sender: 'System', text: `تم إنشاء الغرفة ${code}`, ts: Date.now() }],
      gameState: null,
      startedAt: null,
      finished: false,
    };
    rooms.set(code, room);
    socket.join(code);
    socketToRoom.set(socket.id, code);
    await db.recordRoomCreation(user.username);
    emitToUser(user.username, 'profile:refresh', await buildBootstrap(user.username));
    emitRoom(room);
  });

  socket.on('room:join', async raw => {
    if (!ensureAuth()) return socket.emit('room:error', 'سجّل دخول أولاً');
    const code = normalizeRoomCode(raw);
    const room = rooms.get(code);
    if (!room) return socket.emit('room:error', 'الغرفة غير موجودة');
    if (room.players.length >= room.maxPlayers) return socket.emit('room:error', 'الغرفة ممتلئة');
    if (room.players.some(p => p.username === me())) return;
    if (room.spectators.some(s => s.username === me())) return;
    if (!(await chargeStake(me(), room.stake))) return socket.emit('room:error', 'الرصيد غير كافٍ لدخول هذه المباراة');
    const user = db.safeUser(await db.findUser(me()));
    room.players.push({ socketId: socket.id, username: user.username, public_id: user.public_id, avatar: user.avatar, level: user.level, ready: false, paidStake: room.stake.amount > 0 });
    room.stakePool += room.stake.amount > 0 ? Number(room.stake.amount) : 0;
    room.chat.push({ sender: 'System', text: `${user.username} دخل الغرفة`, ts: Date.now() });
    socket.join(room.code);
    socketToRoom.set(socket.id, room.code);
    emitRoom(room);
  });

  socket.on('room:spectate', async raw => {
    if (!ensureAuth()) return socket.emit('room:error', 'سجّل دخول أولاً');
    const code = normalizeRoomCode(raw);
    const room = rooms.get(code);
    if (!room) return socket.emit('room:error', 'الغرفة غير موجودة');
    if (!room.allowSpectators) return socket.emit('room:error', 'المشاهدة غير مفعلة لهذه الغرفة');
    if (room.players.some(p => p.username === me())) return;
    if (room.spectators.some(s => s.username === me())) return;
    const user = db.safeUser(await db.findUser(me()));
    room.spectators.push({ socketId: socket.id, username: user.username, public_id: user.public_id, avatar: user.avatar, level: user.level });
    socket.join(room.code);
    socketToRoom.set(socket.id, room.code);
    await db.recordSpectate(user.username);
    emitRoom(room);
  });

  socket.on('room:leave', async () => {
    await leaveRoom(socket);
  });

  socket.on('room:chat', text => {
    const room = rooms.get(socketToRoom.get(socket.id));
    if (!room || !text) return;
    room.chat.push({ sender: me(), text: String(text).slice(0, 500), ts: Date.now(), kind: 'chat' });
    emitRoom(room);
  });

  socket.on('room:gift', async giftId => {
    const room = rooms.get(socketToRoom.get(socket.id));
    if (!room) return;
    try {
      const { gift } = await db.consumeGift(me(), giftId);
      room.chat.push({ sender: me(), text: `${gift.icon} أرسل ${gift.name}`, ts: Date.now(), kind: 'gift', gift });
      emitRoom(room);
      emitToUser(me(), 'profile:refresh', await buildBootstrap(me()));
    } catch (e) {
      socket.emit('room:error', mapError(e));
    }
  });

  socket.on('player:ready', () => {
    const room = rooms.get(socketToRoom.get(socket.id));
    if (!room) return;
    const player = room.players.find(p => p.socketId === socket.id);
    if (player) player.ready = !player.ready;
    emitRoom(room);
  });

  socket.on('game:start', () => {
    const room = rooms.get(socketToRoom.get(socket.id));
    if (!room || room.hostId !== socket.id) return;
    if (room.players.length < 2) return socket.emit('room:error', 'لازم لاعبين على الأقل');
    room.startedAt = Date.now();
    room.finished = false;
    room.gameState = null;
    emitRoom(room);
    io.to(room.code).emit('game:start', { gameType: room.gameType, players: room.players });
  });

  socket.on('game:state', async state => {
    const room = rooms.get(socketToRoom.get(socket.id));
    if (!room || room.hostId !== socket.id) return;
    room.gameState = state;
    emitRoom(room);
    if (state?.winner) await finishMatch(room);
  });

  socket.on('game:action', payload => {
    const room = rooms.get(socketToRoom.get(socket.id));
    if (!room) return;
    io.to(room.hostId).emit('game:action', { ...payload, senderSocketId: socket.id, sender: me() });
    socket.to(room.code).emit('game:action', { ...payload, senderSocketId: socket.id, sender: me() });
  });

  socket.on('dm:send', async payload => {
    if (!ensureAuth()) return;
    const target = String(payload?.to || '').trim();
    const text = String(payload?.text || '').trim();
    if (!target || !text) return;
    const user = await db.findUser(target);
    if (!user) return;
    const msg = await db.sendDM(me(), user.username, text);
    emitToUser(user.username, 'dm:new', { from: me(), message: msg });
    socket.emit('dm:new', { from: me(), message: msg });
  });

  socket.on('rtc:signal', ({ to, data }) => {
    if (!to || !data) return;
    io.to(to).emit('rtc:signal', { from: socket.id, data, sender: me() });
  });
  socket.on('rtc:join', () => {
    const room = rooms.get(socketToRoom.get(socket.id));
    if (!room) return;
    socket.to(room.code).emit('rtc:user-joined', { socketId: socket.id, username: me() });
  });

  socket.on('disconnect', async () => {
    await leaveRoom(socket);
    const username = socketToUser.get(socket.id);
    if (username) unbindUserSocket(username, socket.id);
    socketToUser.delete(socket.id);
  });
});

async function leaveRoom(socket) {
  const code = socketToRoom.get(socket.id);
  if (!code) return;
  const room = rooms.get(code);
  socketToRoom.delete(socket.id);
  if (!room) return;

  const spectatorIndex = room.spectators.findIndex(s => s.socketId === socket.id);
  if (spectatorIndex >= 0) {
    room.spectators.splice(spectatorIndex, 1);
    emitRoom(room);
    return;
  }

  const leaving = room.players.find(p => p.socketId === socket.id);
  if (!leaving) return;
  room.players = room.players.filter(p => p.socketId !== socket.id);
  room.chat.push({ sender: 'System', text: `${leaving.username} غادر الغرفة`, ts: Date.now() });

  if (!room.startedAt && leaving.paidStake) {
    await refundStake(leaving.username, room.stake);
    room.stakePool = Math.max(0, room.stakePool - Number(room.stake.amount || 0));
    emitToUser(leaving.username, 'profile:refresh', await buildBootstrap(leaving.username));
  }

  if (room.players.length === 0) {
    rooms.delete(code);
    return;
  }

  if (room.hostId === socket.id) room.hostId = room.players[0].socketId;
  if (room.gameState && !room.gameState.winner) {
    room.gameState.winner = 'forfeit';
    room.gameState.winnerUsername = room.players[0]?.username || null;
    await finishMatch(room);
  }
  emitRoom(room);
}

app.get('/join/:code', (_, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.get('*', (_, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

server.listen(PORT, () => {
  console.log(`\n⚔ Warhex Online Arena Plus — http://localhost:${PORT}`);
  console.log(`DB: ${db.isPG() ? 'PostgreSQL' : 'JSON fallback'} | ENV: ${NODE_ENV}\n`);
});
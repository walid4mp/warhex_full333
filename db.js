require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');

const DATA_DIR = path.join(__dirname, 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const MATCHES_FILE = path.join(DATA_DIR, 'matches.json');
const MESSAGES_FILE = path.join(DATA_DIR, 'messages.json');
const TRANSACTIONS_FILE = path.join(DATA_DIR, 'transactions.json');

for (const file of [DATA_DIR, USERS_FILE, MATCHES_FILE, MESSAGES_FILE, TRANSACTIONS_FILE]) {
  if (file === DATA_DIR) {
    if (!fs.existsSync(file)) fs.mkdirSync(file, { recursive: true });
  } else if (!fs.existsSync(file)) {
    fs.writeFileSync(file, '[]');
  }
}

let pool = null;
let usePG = false;

const STORE = {
  gifts: [
    { id: 'lion', name: 'أسد', icon: '🦁', price: 250, currency: 'coins', sound: 'lion' },
    { id: 'rose', name: 'وردة', icon: '🌹', price: 40, currency: 'coins', sound: 'rose' },
    { id: 'plane', name: 'طائرة', icon: '✈️', price: 120, currency: 'gems', sound: 'plane' },
  ],
  packages: [
    { id: 'gems_100', title: '100 جوهرة', priceLabel: '$0.99', priceUsd: 0.99, gems: 100 },
    { id: 'gems_1000', title: '1000 جوهرة', priceLabel: '$8.00', priceUsd: 8, gems: 1000 },
    { id: 'coins_1000', title: '1000 ذهبية', priceLabel: '$0.99', priceUsd: 0.99, coins: 1000 },
    { id: 'arena_pack', title: 'باقة المحترفين', priceLabel: '$4.99', priceUsd: 4.99, gems: 350, coins: 3500, vipDays: 7 },
    { id: 'season_bundle', title: 'باقة الموسم', priceLabel: '$9.99', priceUsd: 9.99, gems: 1200, coins: 8000, vipDays: 30 },
  ],
  vip: [
    { id: 'vip_week', title: 'VIP أسبوع', priceLabel: '$2.99', priceUsd: 2.99, vipDays: 7, gems: 50 },
    { id: 'vip_month', title: 'VIP شهر', priceLabel: '$7.99', priceUsd: 7.99, vipDays: 30, gems: 250 },
  ],
  cosmetics: [
    { id: 'frame_diamond', title: 'إطار Diamond', price: 300, currency: 'gems', type: 'frame' },
    { id: 'frame_champion', title: 'إطار Champion', price: 1500, currency: 'coins', type: 'frame' },
    { id: 'theme_neon', title: 'ثيم Neon', price: 500, currency: 'coins', type: 'theme' },
    { id: 'badge_legend', title: 'شارة Legend', price: 700, currency: 'gems', type: 'badge' },
  ],
  codes: {
    WELCOME100: { coins: 1000, gems: 100 },
    VIPARENA: { vipDays: 7, gems: 70 },
    WARHEX2026: { coins: 2500, gems: 250 },
  },
};

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return []; }
}
function writeJson(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

function seasonKey(date = new Date()) {
  const month = date.getUTCMonth() + 1;
  const quarter = Math.floor((month - 1) / 3) + 1;
  return `${date.getUTCFullYear()}-Q${quarter}`;
}

function dayKey(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function makePublicId() {
  return 'WX-' + crypto.randomBytes(3).toString('hex').toUpperCase();
}

function normalizeArray(value) {
  return Array.isArray(value) ? value : [];
}

function deriveTier(points = 0) {
  if (points >= 2200) return 'Diamond';
  if (points >= 1200) return 'Gold';
  if (points >= 500) return 'Silver';
  return 'Bronze';
}

function deriveTitle(points = 0, wins = 0) {
  if (points >= 3000 || wins >= 200) return 'Legend';
  if (points >= 1800 || wins >= 100) return 'Champion';
  if (points >= 900 || wins >= 35) return 'Master';
  return 'Rookie';
}

function defaultSettings(language = 'ar') {
  return {
    music: true,
    sfx: true,
    notifications: true,
    rememberLogin: true,
    language,
  };
}

function normalizeUser(user = {}) {
  const wins = Number(user.wins || 0);
  const losses = Number(user.losses || 0);
  const draws = Number(user.draws || 0);
  const level = Math.max(1, Number(user.level || 1));
  const seasonPoints = Number(user.season_points || user.seasonPoints || 0);
  const rankPoints = Number(user.rank_points || user.rankPoints || 0);
  const locale = user.locale || user.language || 'ar';
  const normalized = {
    id: user.id || Date.now(),
    public_id: user.public_id || makePublicId(),
    username: user.username,
    email: user.email || '',
    phone: user.phone || '',
    password_hash: user.password_hash || user.password || '',
    avatar: user.avatar || '🛡️',
    avatar_url: user.avatar_url || '',
    avatar_pack: user.avatar_pack || 'arena',
    gender: user.gender || 'male',
    bio: user.bio || 'جاهز للتحدي في ساحة Warhex.',
    country: user.country || 'DZ',
    locale,
    level,
    xp: Number(user.xp || 0),
    wins,
    losses,
    draws,
    coins: Number(user.coins ?? 5000),
    gems: Number(user.gems ?? 250),
    vip_until: user.vip_until || null,
    rank_points: rankPoints,
    season_points: seasonPoints,
    title: user.title || deriveTitle(rankPoints, wins),
    tier: user.tier || deriveTier(rankPoints),
    created_at: user.created_at || new Date().toISOString(),
    last_login: user.last_login || null,
    last_daily_claim: user.last_daily_claim || null,
    last_season_key: user.last_season_key || seasonKey(),
    social_links: user.social_links || { instagram: '', facebook: '', whatsapp: '', tiktok: '' },
    friends: normalizeArray(user.friends),
    friend_requests: normalizeArray(user.friend_requests),
    inventory: normalizeArray(user.inventory).length ? normalizeArray(user.inventory) : ['starter_frame'],
    redeemed_codes: normalizeArray(user.redeemed_codes),
    stats: {
      gifts_sent: Number(user.stats?.gifts_sent || 0),
      rooms_created: Number(user.stats?.rooms_created || 0),
      tournaments_joined: Number(user.stats?.tournaments_joined || 0),
      spectates: Number(user.stats?.spectates || 0),
    },
    settings: { ...defaultSettings(locale), ...(user.settings || {}) },
  };
  normalized.settings.language = normalized.settings.language || locale;
  normalized.locale = normalized.settings.language;
  return normalized;
}

function safeUser(user) {
  const u = normalizeUser(user);
  const totalGames = u.wins + u.losses + u.draws;
  const friendCount = u.friends.length;
  const achievements = buildAchievements(u);
  const tasks = buildTasks(u);
  return {
    id: u.id,
    public_id: u.public_id,
    username: u.username,
    email: u.email,
    phone: u.phone,
    avatar: u.avatar,
    avatar_url: u.avatar_url,
    avatar_pack: u.avatar_pack,
    gender: u.gender,
    bio: u.bio,
    country: u.country,
    locale: u.locale,
    level: u.level,
    xp: u.xp,
    wins: u.wins,
    losses: u.losses,
    draws: u.draws,
    total_games: totalGames,
    coins: u.coins,
    gems: u.gems,
    vip_until: u.vip_until,
    vip_active: !!(u.vip_until && new Date(u.vip_until).getTime() > Date.now()),
    rank_points: u.rank_points,
    season_points: u.season_points,
    title: u.title,
    tier: u.tier,
    social_links: u.social_links,
    friends: u.friends,
    friend_requests: u.friend_requests,
    inventory: u.inventory,
    settings: u.settings,
    stats: u.stats,
    achievements,
    tasks,
    friend_count: friendCount,
    created_at: u.created_at,
    last_login: u.last_login,
    last_daily_claim: u.last_daily_claim,
  };
}

function buildAchievements(u) {
  const list = [];
  if (u.wins >= 1) list.push({ id: 'first_win', icon: '🏅', title: 'أول انتصار', description: 'ربحت مباراة واحدة' });
  if (u.wins >= 25) list.push({ id: 'arena_veteran', icon: '⚔️', title: 'محارب الساحة', description: '25 فوزًا' });
  if (u.rank_points >= 500) list.push({ id: 'silver_rank', icon: '🥈', title: 'Silver Rank', description: 'وصلت إلى Silver' });
  if (u.rank_points >= 1200) list.push({ id: 'gold_rank', icon: '🥇', title: 'Gold Rank', description: 'وصلت إلى Gold' });
  if (u.rank_points >= 2200) list.push({ id: 'diamond_rank', icon: '💎', title: 'Diamond Rank', description: 'وصلت إلى Diamond' });
  if ((u.stats?.gifts_sent || 0) >= 10) list.push({ id: 'social_star', icon: '🎁', title: 'نجم اجتماعي', description: 'أرسلت 10 هدايا' });
  if (u.friends.length >= 5) list.push({ id: 'networker', icon: '🤝', title: 'Networker', description: '5 أصدقاء' });
  return list;
}

function buildTasks(u) {
  return [
    {
      id: 'daily_login',
      title: 'تسجيل دخول يومي',
      progress: u.last_daily_claim === dayKey() ? 1 : 0,
      target: 1,
      reward: '200 ذهب + 15 جوهرة',
      completed: u.last_daily_claim === dayKey(),
    },
    {
      id: 'win_two',
      title: 'فز بمباراتين',
      progress: Math.min(2, u.wins % 2 === 0 ? 2 : 1),
      target: 2,
      reward: '300 ذهب',
      completed: u.wins >= 2,
    },
    {
      id: 'make_friend',
      title: 'أضف صديقًا جديدًا',
      progress: Math.min(1, u.friends.length ? 1 : 0),
      target: 1,
      reward: '100 ذهب',
      completed: u.friends.length > 0,
    },
    {
      id: 'send_gift',
      title: 'أرسل هدية',
      progress: Math.min(1, (u.stats?.gifts_sent || 0) ? 1 : 0),
      target: 1,
      reward: '50 XP',
      completed: (u.stats?.gifts_sent || 0) > 0,
    },
  ];
}

function touchSeason(user) {
  const u = normalizeUser(user);
  const current = seasonKey();
  if (u.last_season_key !== current) {
    u.last_season_key = current;
    u.season_points = 0;
  }
  u.tier = deriveTier(u.rank_points);
  u.title = deriveTitle(u.rank_points, u.wins);
  return u;
}

function findJsonUser(identifier) {
  const users = readJson(USERS_FILE).map(touchSeason);
  return users.find(u => {
    const id = String(identifier || '').toLowerCase();
    return [u.username, u.email, u.phone, u.public_id].filter(Boolean).some(v => String(v).toLowerCase() === id);
  }) || null;
}

function saveJsonUser(user) {
  const users = readJson(USERS_FILE);
  const index = users.findIndex(u => String(u.username).toLowerCase() === String(user.username).toLowerCase());
  if (index >= 0) users[index] = touchSeason(user);
  else users.push(touchSeason(user));
  writeJson(USERS_FILE, users);
  return user;
}

function initPg() {
  const cs = process.env.DATABASE_URL;
  if (!cs || cs.includes('user:password@localhost')) {
    console.log('[db] JSON fallback active.');
    usePG = false;
    return false;
  }
  try {
    pool = new Pool({
      connectionString: cs,
      ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : undefined,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    });
    pool.query('SELECT 1').then(() => {
      usePG = true;
      console.log('[db] PostgreSQL connected.');
    }).catch(err => {
      console.warn('[db] PostgreSQL unavailable, using JSON fallback:', err.message);
      usePG = false;
      pool = null;
    });
    return true;
  } catch (e) {
    console.warn('[db] PG init failed, using JSON fallback:', e.message);
    usePG = false;
    return false;
  }
}

async function pgQuery(text, params = []) {
  if (!pool || !usePG) throw new Error('pg unavailable');
  return pool.query(text, params);
}

async function findUser(identifier) {
  const key = String(identifier || '').trim();
  if (!key) return null;
  if (usePG && pool) {
    try {
      const r = await pgQuery(
        `SELECT * FROM users WHERE LOWER(username)=LOWER($1) OR LOWER(COALESCE(email,''))=LOWER($1) OR LOWER(COALESCE(phone,''))=LOWER($1) OR LOWER(COALESCE(public_id,''))=LOWER($1) LIMIT 1`,
        [key]
      );
      if (r.rows[0]) return touchSeason(r.rows[0]);
    } catch {}
  }
  return findJsonUser(key);
}

async function createUser({ username, passwordHash, email = '', phone = '', gender = 'male', bio = '', avatar = '🛡️', avatar_url = '', country = 'DZ', locale = 'ar' }) {
  const user = touchSeason(normalizeUser({
    id: Date.now(), username, password_hash: passwordHash, email, phone, gender, bio, avatar, avatar_url, country, locale,
    coins: 5000, gems: 250, level: 1, xp: 0, wins: 0, losses: 0, draws: 0,
  }));

  if (usePG && pool) {
    try {
      const r = await pgQuery(
        `INSERT INTO users (username, password_hash, public_id, email, phone, avatar, avatar_url, gender, bio, country, locale, coins, gems, level, xp, wins, losses, draws, title, tier, rank_points, season_points, social_links, friends, friend_requests, inventory, settings, stats, redeemed_codes, last_season_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23::jsonb,$24::jsonb,$25::jsonb,$26::jsonb,$27::jsonb,$28::jsonb,$29::jsonb,$30)
         RETURNING *`,
        [
          user.username, user.password_hash, user.public_id, user.email, user.phone, user.avatar, user.avatar_url,
          user.gender, user.bio, user.country, user.locale, user.coins, user.gems, user.level, user.xp, user.wins,
          user.losses, user.draws, user.title, user.tier, user.rank_points, user.season_points,
          JSON.stringify(user.social_links), JSON.stringify(user.friends), JSON.stringify(user.friend_requests),
          JSON.stringify(user.inventory), JSON.stringify(user.settings), JSON.stringify(user.stats), JSON.stringify(user.redeemed_codes), user.last_season_key,
        ]
      );
      return r.rows[0];
    } catch (e) {
      console.warn('[db] createUser pg failed, saving to JSON:', e.message);
    }
  }
  saveJsonUser(user);
  return user;
}

async function updateProfile(username, patch = {}) {
  const user = await findUser(username);
  if (!user) throw new Error('user_not_found');
  const next = touchSeason({
    ...normalizeUser(user),
    bio: patch.bio ?? user.bio,
    gender: patch.gender ?? user.gender,
    avatar: patch.avatar ?? user.avatar,
    avatar_url: patch.avatar_url ?? user.avatar_url,
    country: patch.country ?? user.country,
    locale: patch.locale ?? user.locale,
    social_links: { ...(user.social_links || {}), ...(patch.social_links || {}) },
    settings: { ...(user.settings || defaultSettings(user.locale)), ...(patch.settings || {}) },
  });
  if (usePG && pool) {
    try {
      const r = await pgQuery(
        `UPDATE users SET avatar=$2, avatar_url=$3, gender=$4, bio=$5, country=$6, locale=$7, social_links=$8::jsonb, settings=$9::jsonb, title=$10, tier=$11, season_points=$12, rank_points=$13, last_season_key=$14 WHERE LOWER(username)=LOWER($1) RETURNING *`,
        [next.username, next.avatar, next.avatar_url, next.gender, next.bio, next.country, next.locale, JSON.stringify(next.social_links), JSON.stringify(next.settings), next.title, next.tier, next.season_points, next.rank_points, next.last_season_key]
      );
      return r.rows[0];
    } catch {}
  }
  saveJsonUser(next);
  return next;
}

async function updateUserStats(username, { win = false, loss = false, draw = false, xpGain = 0, coinsDelta = 0, gemsDelta = 0, seasonPointsDelta = 0, rankPointsDelta = 0, incStats = {} } = {}) {
  const user = await findUser(username);
  if (!user) return null;
  const next = touchSeason(normalizeUser(user));
  if (win) next.wins += 1;
  if (loss) next.losses += 1;
  if (draw) next.draws += 1;
  next.xp += xpGain;
  next.level = Math.max(1, Math.floor(next.xp / 500) + 1);
  next.coins += coinsDelta;
  next.gems += gemsDelta;
  next.season_points = Math.max(0, next.season_points + seasonPointsDelta);
  next.rank_points = Math.max(0, next.rank_points + rankPointsDelta);
  next.stats = { ...(next.stats || {}), ...Object.fromEntries(Object.entries(incStats).map(([k, v]) => [k, Number(next.stats?.[k] || 0) + Number(v || 0)])) };
  next.title = deriveTitle(next.rank_points, next.wins);
  next.tier = deriveTier(next.rank_points);
  next.last_login = new Date().toISOString();

  if (usePG && pool) {
    try {
      const r = await pgQuery(
        `UPDATE users SET wins=$2, losses=$3, draws=$4, xp=$5, level=$6, coins=$7, gems=$8, season_points=$9, rank_points=$10, title=$11, tier=$12, stats=$13::jsonb, last_login=NOW(), last_season_key=$14 WHERE LOWER(username)=LOWER($1) RETURNING *`,
        [next.username, next.wins, next.losses, next.draws, next.xp, next.level, next.coins, next.gems, next.season_points, next.rank_points, next.title, next.tier, JSON.stringify(next.stats), next.last_season_key]
      );
      return r.rows[0];
    } catch {}
  }
  saveJsonUser(next);
  return next;
}

async function setLastLogin(username) {
  return updateUserStats(username, {});
}

function sortLeaderboard(users) {
  return users
    .map(u => safeUser(u))
    .sort((a, b) => (b.season_points - a.season_points) || (b.rank_points - a.rank_points) || (b.wins - a.wins) || (b.level - a.level));
}

async function getLeaderboard(limit = 20, scope = 'global', currentUsername = '') {
  let users = usePG && pool ? [] : readJson(USERS_FILE);
  if (usePG && pool) {
    try {
      const r = await pgQuery('SELECT * FROM users', []);
      users = r.rows;
    } catch {
      users = readJson(USERS_FILE);
    }
  }
  users = users.map(touchSeason);
  const current = currentUsername ? users.find(u => String(u.username).toLowerCase() === String(currentUsername).toLowerCase()) : null;

  if (scope === 'friends' && current) {
    const names = new Set([current.username, ...(current.friends || []).map(f => f.username)]);
    users = users.filter(u => names.has(u.username));
  }
  if (scope === 'local' && current) {
    users = users.filter(u => (u.country || 'DZ') === (current.country || 'DZ'));
  }
  return sortLeaderboard(users).slice(0, limit).map((u, idx) => ({
    rank: idx + 1,
    username: u.username,
    public_id: u.public_id,
    wins: u.wins,
    losses: u.losses,
    draws: u.draws,
    level: u.level,
    season_points: u.season_points,
    rank_points: u.rank_points,
    tier: u.tier,
    title: u.title,
    country: u.country,
  }));
}

async function saveMatch(match) {
  const matches = readJson(MATCHES_FILE);
  const item = { id: matches.length + 1, finished_at: new Date().toISOString(), ...match };
  matches.push(item);
  writeJson(MATCHES_FILE, matches);
  return item.id;
}

async function getMatchHistory(username, limit = 20) {
  return readJson(MATCHES_FILE)
    .filter(m => (m.players || []).some(p => String(p.username).toLowerCase() === String(username).toLowerCase()))
    .sort((a, b) => new Date(b.finished_at) - new Date(a.finished_at))
    .slice(0, limit);
}

async function listSocial(username) {
  const user = await findUser(username);
  const safe = safeUser(user);
  return {
    friends: safe.friends,
    requests: safe.friend_requests,
  };
}

async function sendFriendRequest(fromUsername, targetIdentifier) {
  const from = normalizeUser(await findUser(fromUsername));
  const target = normalizeUser(await findUser(targetIdentifier));
  if (!target.username) throw new Error('target_not_found');
  if (String(from.username).toLowerCase() === String(target.username).toLowerCase()) throw new Error('cannot_add_self');
  if ((from.friends || []).some(f => String(f.username).toLowerCase() === String(target.username).toLowerCase())) throw new Error('already_friends');
  if ((target.friend_requests || []).some(r => String(r.username).toLowerCase() === String(from.username).toLowerCase())) throw new Error('already_requested');
  target.friend_requests.push({ username: from.username, public_id: from.public_id, avatar: from.avatar, level: from.level });
  saveJsonUser(target);
  return { ok: true };
}

async function respondFriendRequest(username, fromUsername, accept) {
  const user = normalizeUser(await findUser(username));
  const from = normalizeUser(await findUser(fromUsername));
  user.friend_requests = user.friend_requests.filter(r => String(r.username).toLowerCase() !== String(from.username).toLowerCase());
  if (accept) {
    if (!user.friends.some(f => String(f.username).toLowerCase() === String(from.username).toLowerCase())) {
      user.friends.push({ username: from.username, public_id: from.public_id, avatar: from.avatar, level: from.level });
    }
    if (!from.friends.some(f => String(f.username).toLowerCase() === String(user.username).toLowerCase())) {
      from.friends.push({ username: user.username, public_id: user.public_id, avatar: user.avatar, level: user.level });
    }
    saveJsonUser(from);
  }
  saveJsonUser(user);
  return { ok: true };
}

async function sendDM(from, to, text) {
  const messages = readJson(MESSAGES_FILE);
  const item = {
    id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
    from,
    to,
    text: String(text || '').slice(0, 500),
    ts: new Date().toISOString(),
  };
  messages.push(item);
  writeJson(MESSAGES_FILE, messages);
  return item;
}

async function getConversation(a, b, limit = 50) {
  return readJson(MESSAGES_FILE)
    .filter(m => (m.from === a && m.to === b) || (m.from === b && m.to === a))
    .sort((x, y) => new Date(x.ts) - new Date(y.ts))
    .slice(-limit);
}

function getStore() {
  return STORE;
}

async function claimDaily(username) {
  const user = normalizeUser(await findUser(username));
  const today = dayKey();
  if (user.last_daily_claim === today) throw new Error('already_claimed');
  user.last_daily_claim = today;
  user.coins += 200;
  user.gems += 15;
  user.xp += 40;
  user.level = Math.max(1, Math.floor(user.xp / 500) + 1);
  saveJsonUser(user);
  return { user: safeUser(user), reward: { coins: 200, gems: 15, xp: 40 } };
}

async function purchasePackage(username, id, type = 'packages') {
  const user = normalizeUser(await findUser(username));
  const group = STORE[type] || [];
  const item = group.find(x => x.id === id);
  if (!item) throw new Error('item_not_found');
  user.coins += Number(item.coins || 0);
  user.gems += Number(item.gems || 0);
  if (item.vipDays) {
    const base = user.vip_until && new Date(user.vip_until).getTime() > Date.now() ? new Date(user.vip_until) : new Date();
    base.setUTCDate(base.getUTCDate() + item.vipDays);
    user.vip_until = base.toISOString();
  }
  writeTransaction({ username, type: 'purchase_package', item_id: item.id, meta: item });
  saveJsonUser(user);
  return { user: safeUser(user), item };
}

function findCatalogItem(id) {
  for (const type of ['cosmetics', 'gifts']) {
    const found = STORE[type].find(x => x.id === id);
    if (found) return { ...found, catalogType: type };
  }
  return null;
}

async function purchaseWithCurrency(username, itemId) {
  const user = normalizeUser(await findUser(username));
  const item = findCatalogItem(itemId);
  if (!item) throw new Error('item_not_found');
  const currency = item.currency || 'coins';
  if ((user[currency] || 0) < item.price) throw new Error('insufficient_balance');
  user[currency] -= item.price;
  if (item.catalogType === 'cosmetics' && !user.inventory.includes(item.id)) user.inventory.push(item.id);
  writeTransaction({ username, type: 'purchase_currency', item_id: item.id, meta: item });
  saveJsonUser(user);
  return { user: safeUser(user), item };
}

async function redeemCode(username, code) {
  const user = normalizeUser(await findUser(username));
  const normalized = String(code || '').trim().toUpperCase();
  const reward = STORE.codes[normalized];
  if (!reward) throw new Error('invalid_code');
  if (user.redeemed_codes.includes(normalized)) throw new Error('code_used');
  user.redeemed_codes.push(normalized);
  user.coins += Number(reward.coins || 0);
  user.gems += Number(reward.gems || 0);
  if (reward.vipDays) {
    const base = user.vip_until && new Date(user.vip_until).getTime() > Date.now() ? new Date(user.vip_until) : new Date();
    base.setUTCDate(base.getUTCDate() + reward.vipDays);
    user.vip_until = base.toISOString();
  }
  saveJsonUser(user);
  writeTransaction({ username, type: 'redeem_code', item_id: normalized, meta: reward });
  return { user: safeUser(user), reward };
}

async function consumeGift(username, giftId) {
  const gift = STORE.gifts.find(g => g.id === giftId);
  if (!gift) throw new Error('gift_not_found');
  const user = normalizeUser(await findUser(username));
  const currency = gift.currency || 'coins';
  if ((user[currency] || 0) < gift.price) throw new Error('insufficient_balance');
  user[currency] -= gift.price;
  user.stats.gifts_sent = Number(user.stats.gifts_sent || 0) + 1;
  user.xp += 15;
  user.level = Math.max(1, Math.floor(user.xp / 500) + 1);
  saveJsonUser(user);
  writeTransaction({ username, type: 'room_gift', item_id: gift.id, meta: gift });
  return { user: safeUser(user), gift };
}

function writeTransaction(item) {
  const tx = readJson(TRANSACTIONS_FILE);
  tx.push({ id: tx.length + 1, ts: new Date().toISOString(), ...item });
  writeJson(TRANSACTIONS_FILE, tx);
}

async function recordRoomCreation(username) {
  return updateUserStats(username, { incStats: { rooms_created: 1 }, xpGain: 5 });
}

async function recordSpectate(username) {
  return updateUserStats(username, { incStats: { spectates: 1 }, xpGain: 3 });
}

async function joinTournament(username, tournamentId) {
  const user = normalizeUser(await findUser(username));
  user.stats.tournaments_joined = Number(user.stats.tournaments_joined || 0) + 1;
  user.xp += 25;
  user.level = Math.max(1, Math.floor(user.xp / 500) + 1);
  saveJsonUser(user);
  writeTransaction({ username, type: 'join_tournament', item_id: tournamentId, meta: {} });
  return { user: safeUser(user) };
}

function getTournaments() {
  const now = new Date();
  const daily = new Date(now.getTime() + 6 * 60 * 60 * 1000).toISOString();
  const weekly = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000).toISOString();
  const seasonal = new Date(now.getTime() + 25 * 24 * 60 * 60 * 1000).toISOString();
  return [
    { id: 'daily-blitz', title: 'بطولة يومية', kind: 'daily', reward: '500 ذهب + 40 جوهرة', players: '2–64', ends_at: daily, mode: 'سريعة', badge: '⚡' },
    { id: 'weekly-ladder', title: 'بطولة أسبوعية', kind: 'weekly', reward: '2000 ذهب + 150 جوهرة', players: '2–128', ends_at: weekly, mode: 'تصنيف نقاط', badge: '🏆' },
    { id: 'season-cup', title: 'بطولة موسمية', kind: 'seasonal', reward: 'جائزة ضخمة + لقب Champion', players: '2–256', ends_at: seasonal, mode: 'إقصائيات', badge: '👑' },
    { id: 'team-clash', title: 'بطولة الفرق', kind: 'team', reward: 'جوائز للفرق 2–4 لاعبين', players: '2–4', ends_at: weekly, mode: 'Teams', badge: '🛡️' },
    { id: 'gift-rush', title: 'بطولة الهدايا', kind: 'social', reward: 'شارة Social King', players: 'مفتوحة', ends_at: daily, mode: 'أكثر هدايا', badge: '🎁' },
  ];
}

module.exports = {
  initPg,
  findUser,
  createUser,
  safeUser,
  updateProfile,
  updateUserStats,
  setLastLogin,
  getLeaderboard,
  saveMatch,
  getMatchHistory,
  listSocial,
  sendFriendRequest,
  respondFriendRequest,
  sendDM,
  getConversation,
  getStore,
  claimDaily,
  purchasePackage,
  purchaseWithCurrency,
  redeemCode,
  consumeGift,
  recordRoomCreation,
  recordSpectate,
  joinTournament,
  getTournaments,
  seasonKey,
  dayKey,
  isPG: () => usePG,
};
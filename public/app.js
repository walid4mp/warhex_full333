const $ = s => document.querySelector(s);
const escapeHtml = v => String(v ?? '').replace(/[&<>"']/g, m => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[m]));

const AVATARS = ['🛡️','⚔️','♟️','🐺','🦅','👑','🔥','💠','🦁','🎯'];
const GAME_META = {
  chess: { icon: '♟', title: 'شطرنج', desc: 'قواعد كاملة مع كش وكش ملك', max: 2 },
  ludo: { icon: '🎲', title: 'لودو', desc: 'حتى 4 لاعبين على نفس الهاتف أو أونلاين', max: 4 },
  jackaroo: { icon: '🃏', title: 'جاكارو', desc: 'أوراق + تكتيك + تبديل ذكي', max: 4 },
  warhex: { icon: '⬡', title: 'Warhex', desc: 'معارك سداسية وقيادة تكتيكية', max: 2 },
  connect4: { icon: '🔴', title: 'Connect 4', desc: 'أربع قطع للفوز السريع', max: 2 },
};
const state = {
  token: localStorage.getItem('warhex_token') || '',
  user: JSON.parse(localStorage.getItem('warhex_user') || 'null'),
  bootstrap: null,
  socket: null,
  room: null,
  localMatch: null,
  selectedGame: 'warhex',
  playMode: 'online',
  activeTab: 'play',
  voiceActive: false,
  selectedDM: '',
  conversation: [],
  auth: { registerAvatar: '🛡️', registerAvatarUrl: '', profileAvatar: '', profileAvatarUrl: '' },
};

const AudioFX = {
  ctx: null, timer: null, mode: 'profile',
  ensure() {
    if (!this.ctx) this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    return this.ctx;
  },
  tone(freq = 440, dur = 0.12, type = 'sine', gain = 0.04, delay = 0) {
    if (!state.user?.settings?.sfx) return;
    const ctx = this.ensure();
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type; osc.frequency.value = freq; g.gain.value = 0.0001;
    osc.connect(g); g.connect(ctx.destination);
    g.gain.exponentialRampToValueAtTime(gain, now + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    osc.start(now); osc.stop(now + dur + 0.02);
  },
  play(name) {
    if (name === 'win') [660, 880, 1100].forEach((f, i) => this.tone(f, 0.16, 'triangle', 0.05, i * 0.08));
    if (name === 'lose') [330, 260, 200].forEach((f, i) => this.tone(f, 0.18, 'sawtooth', 0.04, i * 0.08));
    if (name === 'lion') [140, 110, 160].forEach((f, i) => this.tone(f, 0.22, 'sawtooth', 0.05, i * 0.09));
    if (name === 'plane') [600, 900, 1200].forEach((f, i) => this.tone(f, 0.14, 'square', 0.03, i * 0.05));
    if (name === 'rose') [640, 820].forEach((f, i) => this.tone(f, 0.12, 'triangle', 0.03, i * 0.07));
    if (name === 'click') this.tone(520, 0.08, 'triangle', 0.02);
  },
  startMusic(mode) {
    this.stopMusic();
    if (!state.user?.settings?.music) return;
    const ctx = this.ensure();
    const patterns = {
      profile: [220, 330, 262, 392],
      social: [260, 390, 320, 430],
      play: [220, 277, 330, 370],
      tournament: [330, 392, 494, 587],
    };
    const notes = patterns[mode] || patterns.profile;
    let i = 0;
    this.timer = setInterval(() => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = mode === 'tournament' ? 'square' : 'triangle';
      osc.frequency.value = notes[i % notes.length];
      g.gain.value = 0.0001;
      osc.connect(g); g.connect(ctx.destination);
      const now = ctx.currentTime;
      g.gain.exponentialRampToValueAtTime(0.012, now + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);
      osc.start(now); osc.stop(now + 0.45);
      i++;
    }, mode === 'tournament' ? 460 : 760);
  },
  stopMusic() { if (this.timer) clearInterval(this.timer); this.timer = null; },
  syncMode() {
    const mode = state.activeTab === 'tournaments' ? 'tournament' : state.activeTab === 'play' ? 'play' : state.activeTab === 'social' ? 'social' : 'profile';
    this.startMusic(mode);
  },
};

async function api(path, body = null, method = 'POST') {
  const opts = { method, headers: { 'Content-Type': 'application/json' } };
  if (body) opts.body = JSON.stringify(body);
  if (state.token) opts.headers.Authorization = 'Bearer ' + state.token;
  const r = await fetch(path, opts);
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || 'تعذر تنفيذ العملية');
  return j;
}
function me() { return state.user?.username || ''; }
function isHost() { return state.room && state.socket && state.room.hostId === state.socket.id; }
function persistSession() {
  if (state.token) localStorage.setItem('warhex_token', state.token); else localStorage.removeItem('warhex_token');
  if (state.user) localStorage.setItem('warhex_user', JSON.stringify(state.user)); else localStorage.removeItem('warhex_user');
}
function setSession(payload) {
  state.token = payload.token;
  state.bootstrap = payload.bootstrap || state.bootstrap;
  state.user = payload.user || payload.bootstrap?.user || state.user;
  persistSession();
  connectSocket();
  renderAll();
  AudioFX.syncMode();
}
async function refreshBootstrap() {
  if (!state.token) return;
  const data = await api('/api/bootstrap', null, 'GET');
  state.bootstrap = data;
  state.user = data.user;
  persistSession();
  renderAll();
}
function logout() {
  VoiceChat?.stop?.();
  AudioFX.stopMusic();
  state.token = '';
  state.user = null;
  state.bootstrap = null;
  state.room = null;
  state.localMatch = null;
  state.conversation = [];
  if (state.socket) state.socket.disconnect();
  state.socket = null;
  persistSession();
  renderAll();
}
function toast(text, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<b>${type === 'error' ? 'تنبيه' : type === 'success' ? 'نجاح' : 'معلومة'}</b><div style="margin-top:6px">${escapeHtml(text)}</div>`;
  $('#toastStack').appendChild(el);
  setTimeout(() => el.remove(), 3200);
}
function openModal(title, html) {
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = html;
  $('#modal').classList.remove('hidden');
}
function closeModal() { $('#modal').classList.add('hidden'); }
function formatAvatar(user) {
  return user?.avatar_url ? `<img src="${user.avatar_url}" alt="avatar">` : escapeHtml(user?.avatar || '🛡️');
}
function currentLang() { return state.user?.settings?.language || state.user?.locale || 'ar'; }
function applyLanguageShell() {
  const isAr = currentLang() !== 'en';
  document.documentElement.lang = isAr ? 'ar' : 'en';
  document.documentElement.dir = isAr ? 'rtl' : 'ltr';
  $('#heroBadge').textContent = isAr ? 'متصل الآن' : 'Live Multiplayer';
  $('#heroTitle').textContent = isAr ? 'منصة ألعاب متعددة بتصميم احترافي ونظام اجتماعي واقتصادي متكامل' : 'Modern multiplayer platform with social, economy, tournaments and immersive UI';
  $('#heroCopy').textContent = isAr ? 'دخول حديث، بروفايل غني، غرف واقعية، مشاهدة مباشرة، متجر، بطولات، تصنيف عالمي، ومؤثرات صوتية حماسية.' : 'Modern login, rich profile, realistic rooms, live spectating, store, tournaments, leaderboard and dynamic audio.';
}

function currencyName(currency) { return currency === 'gems' ? 'جواهر' : 'ذهب'; }
function medalIcon(index) { return ['🥇','🥈','🥉'][index] || '⭐'; }
function percent(value, total) {
  if (!total) return 0;
  return Math.max(6, Math.min(100, Math.round((value / total) * 100)));
}
function renderProfileMini() {
  const box = $('#profileMini');
  if (!state.user) return box.classList.add('hidden');
  box.classList.remove('hidden');
  box.innerHTML = `
    <div class="profile-mini-top">
      <div class="profile-avatar">${formatAvatar(state.user)}</div>
      <div>
        <b>${escapeHtml(state.user.username)}</b>
        <div class="muted">${escapeHtml(state.user.title)} • ${escapeHtml(state.user.tier)}</div>
        <div class="muted">ID: ${escapeHtml(state.user.public_id || '-')}</div>
      </div>
    </div>
    <div class="profile-mini-stats">
      <span>🪙 ${state.user.coins}</span>
      <span>💎 ${state.user.gems}</span>
      <span>🏆 ${state.user.season_points}</span>
      <span>🎖 Lv.${state.user.level}</span>
      <span>👑 VIP</span>
    </div>`;
}


function renderAuth() {
  $('#authRoot').innerHTML = `
    <div class="auth-shell">
      <section class="hero-panel glass panel-outline">
        <div class="premium-strip">
          <span class="kicker">AAA SOCIAL GAMING PLATFORM</span>
          <h2>تجربة فاخرة تجمع الألعاب، البث المباشر، الهدايا، والهوية الاجتماعية في واجهة واحدة</h2>
          <p class="muted">تم الحفاظ على المنطق الخلفي كما هو، مع توجيه الواجهة نحو إحساس لعبة موبايل فاخرة: وهج، عمق، بطاقات زجاجية، ومسارات واضحة للشحن واللعب والتفاعل.</p>
        </div>
        <div class="hero-grid">
          <div class="hero-card"><b>LIVE</b><small>غرف لعب وبث مباشر مع إحساس حي، مؤشرات حضور، ودخول تفاعلي.</small></div>
          <div class="hero-card"><b>GEMS</b><small>اقتصاد بصري واضح يضع الجواهر في مركز الشراء والدعم والهدايا.</small></div>
          <div class="hero-card"><b>VIP</b><small>طبقات هيبة، بطاقات مميزة، ومساحات مخصصة للإنجازات والرتب.</small></div>
        </div>
        <div class="spotlight-grid">
          <div class="spot-card"><b>🎮 Featured Games</b><p class="muted">لوحات لعبة أكبر، صعوبات، أنماط، وإبراز واضح لسرعة الانضمام.</p></div>
          <div class="spot-card"><b>🎙 Voice & Rooms</b><p class="muted">أسلوب غرف صوتية غني بصريًا مع هويات مضيئة وعناصر جاهزة للبث.</p></div>
          <div class="spot-card"><b>🏆 Tournaments</b><p class="muted">بطولات ومواسم بتقديم بصري أقرب لتطبيق لعبة تنافسي.</p></div>
        </div>
      </section>
      <section class="auth-panel glass panel-outline">
        <h2>ابدأ اللعب الآن</h2>
        <p class="muted">تسجيل سريع ثم دخول إلى صالة لعب حديثة مع بروفايل مرئي ومتجر وعناصر اجتماعية.</p>
        <div class="auth-grid">
          <div class="panel-card">
            <div class="section-head"><h3>تسجيل الدخول</h3></div>
            <div class="form-stack">
              <input id="loginIdentifier" class="input" placeholder="اسم المستخدم / البريد / الهاتف">
              <input id="loginPassword" class="input" type="password" placeholder="كلمة المرور">
              <div class="helper-row"><label class="remember-box"><input id="rememberLogin" type="checkbox" checked> حفظ الدخول</label><span>JWT Session</span></div>
              <button data-action="login" class="btn btn-primary full">دخول إلى المنصة</button>
            </div>
          </div>
          <div class="panel-card">
            <div class="section-head"><h3>إنشاء حساب</h3></div>
            <div class="form-stack">
              <div class="form-row">
                <input id="registerUsername" class="input" placeholder="اسم المستخدم">
                <input id="registerPassword" class="input" type="password" placeholder="كلمة المرور">
              </div>
              <div class="form-row">
                <input id="registerEmail" class="input" placeholder="البريد الإلكتروني">
                <input id="registerPhone" class="input" placeholder="رقم الهاتف">
              </div>
              <div class="form-row">
                <select id="registerGender" class="select"><option value="male">♂️ ذكر</option><option value="female">♀️ أنثى</option></select>
                <input id="registerCountry" class="input" value="DZ" placeholder="الدولة">
              </div>
              <textarea id="registerBio" class="textarea" placeholder="بايو قصير"></textarea>
              <div><span class="label">اختر صورة شخصية</span><div class="avatar-picker">${AVATARS.map(a => `<button class="avatar-tile ${state.auth.registerAvatar === a ? 'active' : ''}" data-action="pick-register-avatar" data-avatar="${a}">${a}</button>`).join('')}</div></div>
              <label class="avatar-upload">رفع صورة مخصصة<input id="registerAvatarUpload" type="file" accept="image/*" hidden></label>
              <button data-action="register" class="btn btn-secondary full">إنشاء الحساب</button>
            </div>
          </div>
        </div>
      </section>
    </div>`;
}


function renderStats() {
  const u = state.user;
  $('#statsRoot').innerHTML = `
    <div class="stats-grid">
      <div class="stat-card"><span class="icon">🪙</span><strong>${u.coins}</strong><small>ذهب متاح</small><div class="stat-tail">للرهانات والأنشطة الأساسية</div></div>
      <div class="stat-card"><span class="icon">💎</span><strong>${u.gems}</strong><small>جواهر مميزة</small><div class="stat-tail">الهدايا + VIP + العناصر الراقية</div></div>
      <div class="stat-card"><span class="icon">🎖</span><strong>${u.level}</strong><small>مستوى اللاعب</small><div class="stat-tail">تقدم مرئي داخل المنصة</div></div>
      <div class="stat-card"><span class="icon">🏆</span><strong>${u.season_points}</strong><small>نقاط الموسم</small><div class="stat-tail">التقدم في البطولات والتصنيف</div></div>
      <div class="stat-card"><span class="icon">👑</span><strong>${escapeHtml(u.tier)}</strong><small>${escapeHtml(u.title)}</small><div class="stat-tail">هوية اللاعب وهيبته</div></div>
    </div>`;
}


function renderTabs() {
  const tabs = [['play','🎮 اللعب'],['social','💬 اجتماعي'],['economy','💎 الاقتصاد'],['tournaments','🏆 البطولات'],['leaderboard','👑 التصنيف'],['profile','🪪 البروفايل'],['settings','⚙ الإعدادات'],['contact','📡 تواصل معنا']];
  $('#tabsRoot').innerHTML = `<div class="tabs-wrap">${tabs.map(([id,label]) => `<button class="tab-btn ${state.activeTab === id ? 'active' : ''}" data-action="switch-tab" data-tab="${id}">${label}</button>`).join('')}</div>`;
}


function renderGameCards() {
  return `<div class="games-grid">${Object.entries(GAME_META).map(([key,g]) => `
    <button class="game-card ${state.selectedGame === key ? 'active' : ''}" data-action="pick-game" data-game="${key}">
      <div class="game-icon">${g.icon}</div>
      <h4>${g.title}</h4>
      <p>${g.desc}</p>
      <div class="game-meta-row">
        <span>${g.max} لاعبين</span>
        <span>${key === 'warhex' || key === 'chess' ? 'تكتيكي' : 'سريع'}</span>
        <span>${key === state.selectedGame ? 'مختار' : 'جاهز'}</span>
      </div>
    </button>`).join('')}</div>`;
}


function renderModeCards() {
  const modes = [
    ['online','🌐 أونلاين','غرف مباشرة، جاهزية اللاعبين، صوت، دعوات، ومشاهدة.'],
    ['hotseat','📱 نفس الجهاز','تجربة محلية مرنة بعرض أوضح وساحة لعب أوسع.'],
    ['ai','🤖 ضد الذكاء الاصطناعي','تجربة سريعة للتدريب في Warhex و Connect4.'],
  ];
  return `<div class="mode-grid">${modes.map(([id,t,d]) => `<button class="mode-card ${state.playMode === id ? 'active' : ''}" data-action="pick-mode" data-mode="${id}"><b>${t}</b><p>${d}</p><span class="chip ${state.playMode === id ? 'gold' : ''}">${state.playMode === id ? 'مفعل الآن' : 'متاح'}</span></button>`).join('')}</div>`;
}


function renderRoomPanel() {
  if (state.localMatch) {
    return `<div class="panel-card"><div class="section-head"><h3>وضع محلي / تدريبي</h3><div class="chip-row"><span class="chip gold">${state.playMode === 'ai' ? 'AI Training' : 'Hotseat'}</span><span class="chip">${GAME_META[state.selectedGame].title}</span></div></div><div class="state-banner">المباراة تعمل محليًا مع واجهة محدثة وشعور أقرب لساحة لعب فاخرة.</div><div class="room-actions"><button class="btn btn-danger" data-action="stop-local">إنهاء الوضع المحلي</button></div></div>`;
  }
  const room = state.room;
  if (!room) {
    return `<div class="content-grid">
      <div class="panel-card">
        <div class="section-head"><h3>إنشاء غرفة فاخرة</h3><div class="chip-row"><span class="chip live">LIVE READY</span><span class="chip gold">GEMS ECONOMY</span></div></div>
        <div class="room-form">
          <input id="roomName" class="input" placeholder="اسم الغرفة">
          <select id="roomStakeCurrency" class="select"><option value="coins">ذهب</option><option value="gems">جواهر</option></select>
          <select id="roomStakeAmount" class="select"><option value="0">بدون رهان</option><option value="100">100</option><option value="200">200</option><option value="500">500</option></select>
          <select id="roomMaxPlayers" class="select">${[2,3,4].map(n => `<option value="${n}" ${n > GAME_META[state.selectedGame].max ? 'disabled' : ''}>${n} لاعبين</option>`).join('')}</select>
        </div>
        <div class="helper-row" style="margin:10px 0 14px"><label class="remember-box"><input id="allowSpectators" type="checkbox" checked> السماح بالمشاهدة المباشرة</label><span>دخول دعوات + متابعة مباشرة</span></div>
        <div class="room-actions"><button class="btn btn-primary" data-action="create-room">إنشاء غرفة</button><button class="btn btn-secondary" data-action="start-local">ابدأ وضع محلي</button></div>
        <div class="room-form compact" style="margin-top:14px"><input id="joinCode" class="input" placeholder="كود الغرفة أو رابط الدعوة"><button class="btn btn-ghost" data-action="join-room">انضمام</button><button class="btn btn-ghost" data-action="spectate-room">مشاهدة</button></div>
      </div>
      <div class="supporter-podium">
        <div class="supporter-card"><div class="avatar-dot">🎁</div><b>الهدايا</b><small class="muted">ادفع بالذهب أو الجواهر داخل الغرفة.</small></div>
        <div class="supporter-card"><div class="avatar-dot">🎙</div><b>الصوت</b><small class="muted">جاهز للتواصل الصوتي المباشر عبر WebRTC.</small></div>
        <div class="supporter-card"><div class="avatar-dot">🏆</div><b>التنافس</b><small class="muted">رهانات، ترتيب، وتجربة قريبة من منصات الألعاب الاجتماعية.</small></div>
      </div>
    </div>`;
  }
  const spectators = room.spectators || [];
  const topSupporters = room.players.slice(0, 3);
  return `<div class="live-room-shell panel-outline">
    <div class="live-room-header">
      <div class="live-room-host">
        <div class="host-frame">${room.players[0]?.avatar || '👑'}</div>
        <div>
          <div class="chip-row"><span class="chip live">LIVE</span><span class="chip">Room ${escapeHtml(room.code)}</span><span class="chip gold">${room.stake.amount || 0} ${currencyName(room.stake.currency)}</span></div>
          <h3 style="margin-top:8px">${escapeHtml(room.name)}</h3>
          <p class="muted">${escapeHtml(GAME_META[room.gameType].title)} • ${room.players.length} لاعبين • ${spectators.length} مشاهد</p>
        </div>
      </div>
      <div class="room-actions">
        <button class="btn btn-ghost small" data-action="copy-invite">نسخ الدعوة</button>
        <button class="btn btn-success small" data-action="toggle-ready">جاهز</button>
        <button class="btn btn-primary small" data-action="start-game">ابدأ</button>
        <button class="btn btn-ghost small" data-action="toggle-voice">${state.voiceActive ? 'إيقاف المايك' : 'تشغيل المايك'}</button>
        <button class="btn btn-danger small" data-action="leave-room">مغادرة</button>
      </div>
    </div>
    <div class="live-stage">
      <div class="chip-row"><span class="chip">Host: ${escapeHtml(room.players.find(p => p.socketId === room.hostId)?.username || room.players[0]?.username || '-')}</span><span class="chip">Viewers ${spectators.length}</span><span class="chip">Voice ${state.voiceActive ? 'ON' : 'OFF'}</span></div>
      <div class="stage-overlay">
        <div class="stage-pillars"><span class="chip gold">VIP Entrance</span><span class="chip">Gift Layer</span><span class="chip live">Realtime Chat</span></div>
        <div class="floating-reactions"><span>💖</span><span>🔥</span><span>⭐</span><span>👏</span></div>
      </div>
    </div>
    <div class="supporter-podium">${topSupporters.map((p, i) => `<div class="supporter-card"><div>${medalIcon(i)}</div><div class="avatar-dot">${p.avatar || '🛡️'}</div><b>${escapeHtml(p.username)}</b><small class="muted">Lv.${p.level || 1} • ${room.hostId === p.socketId ? 'Host' : 'Player'}</small></div>`).join('')}</div>
    <div class="room-info">
      <div class="room-box">
        <div class="section-head"><h3>المقاعد واللاعبون</h3><div class="chip-row"><span class="chip">${room.players.length}/${room.maxPlayers || GAME_META[room.gameType].max}</span></div></div>
        <div class="player-list">${room.players.map(p => `<div class="player-pill"><div class="player-meta"><div class="avatar-dot">${p.avatar || '🛡️'}</div><div><b>${escapeHtml(p.username)}</b><div class="muted">Lv.${p.level || 1} • ${p.public_id || '-'}</div></div></div><div class="inline-actions">${p.username !== me() ? `<button class="btn btn-ghost small" data-action="friend-player" data-username="${p.username}">إضافة</button>` : ''}<span class="chip">${room.hostId === p.socketId ? 'Host' : 'Seat'} ${p.ready ? '✓' : ''}</span></div></div>`).join('')}</div>
        ${spectators.length ? `<div class="spectator-list" style="margin-top:10px">${spectators.map(s => `<div class="spectator-pill"><span>${escapeHtml(s.username)}</span><span class="muted">مشاهد</span></div>`).join('')}</div>` : ''}
      </div>
      <div class="content-grid">
        <div class="gift-shelf">
          <div class="section-head"><h3>هدايا سريعة</h3><span class="chip gold">GEMS FIRST</span></div>
          <div class="quick-gifts">
            <div class="store-card"><b>🌹 Rose</b><p class="muted">هدية سريعة ودخول لطيف.</p><button class="gift-btn" data-action="gift" data-gift="rose">إرسال</button></div>
            <div class="store-card"><b>🦁 Lion</b><p class="muted">حضور أعلى وتأثير أوضح.</p><button class="gift-btn" data-action="gift" data-gift="lion">إرسال</button></div>
            <div class="store-card"><b>✈️ Plane</b><p class="muted">هدية كبيرة بتأثير صوتي مباشر.</p><button class="gift-btn" data-action="gift" data-gift="plane">إرسال</button></div>
          </div>
        </div>
        <div class="panel-card">
          <div class="section-head"><h3>الدردشة المباشرة</h3><span class="chip live">Realtime</span></div>
          <div class="chat-box" id="chatBox">${(room.chat || []).map(c => `<div class="chat-item ${c.kind === 'gift' ? 'gift' : ''}"><b>${escapeHtml(c.sender)}:</b> ${escapeHtml(c.text)}<small>${new Date(c.ts || Date.now()).toLocaleTimeString()}</small></div>`).join('')}</div>
          <div class="room-form compact" style="margin-top:12px"><input id="roomChatInput" class="input" placeholder="رسالة الغرفة"><button class="btn btn-secondary" data-action="send-room-chat">إرسال</button><div class="gift-bar"><button class="gift-btn" data-action="gift" data-gift="lion">🦁</button><button class="gift-btn" data-action="gift" data-gift="rose">🌹</button><button class="gift-btn" data-action="gift" data-gift="plane">✈️</button></div></div>
        </div>
      </div>
    </div>
  </div>`;
}


function renderPlay() {
  $('#contentRoot').innerHTML = `
    <div class="content-grid">
      <div class="premium-grid">
        <div class="premium-strip"><span class="kicker">HOME HUB</span><b>Featured Games</b><p class="muted">اختيار أسرع للعبة مع بطاقات أكبر وهوية بصرية أغنى.</p></div>
        <div class="premium-strip"><span class="kicker">LIVE ROOMS</span><b>Streaming Feel</b><p class="muted">حتى قبل بناء نظام فيديو كامل، تم تجهيز الغرف لتبدو كمساحة بث وتفاعل.</p></div>
        <div class="premium-strip"><span class="kicker">VOICE READY</span><b>Microphone Control</b><p class="muted">وضع المايك ظاهر بوضوح مع أزرار وصول مباشر من الغرفة.</p></div>
      </div>
      <div class="panel-card">
        <div class="section-head"><h3>اختيار اللعبة</h3><div class="chip-row"><span class="chip gold">Premium Cards</span><span class="chip live">Quick Match</span><span class="chip">Local + Online</span></div></div>
        ${renderGameCards()}
      </div>
      <div class="two-col">
        <div class="content-grid">
          <div class="panel-card"><div class="section-head"><h3>نظام اللعب</h3><span class="chip">Adaptive Modes</span></div>${renderModeCards()}</div>
          ${renderRoomPanel()}
        </div>
        <div class="game-stage panel-outline">
          <div class="section-head"><h3>ساحة اللعب</h3><div class="chip-row"><button class="btn btn-ghost small" data-action="open-history">سجل المباريات</button><button class="btn btn-ghost small" data-action="refresh-bootstrap">تحديث</button></div></div>
          <div id="gameMount"><div class="state-banner">${state.localMatch || state.room?.gameState ? 'المباراة جاهزة، الواجهة الجديدة تركز على المسرح والوضوح البصري.' : 'اختر لعبة ثم أنشئ غرفة أو ابدأ وضعًا محليًا.'}</div></div>
        </div>
      </div>
    </div>`;
  renderGameMount();
}


function renderSocial() {
  const social = state.bootstrap?.social || { friends: [], requests: [] };
  $('#contentRoot').innerHTML = `
    <div class="social-shell">
      <div class="content-grid">
        <div class="panel-card panel-outline">
          <div class="profile-highlight">
            <div class="profile-big-avatar">${formatAvatar(state.user)}</div>
            <div>
              <h3>${escapeHtml(state.user.username)} ${state.user.gender === 'female' ? '♀️' : '♂️'}</h3>
              <p class="muted">${escapeHtml(state.user.bio || 'لا يوجد بايو بعد')}</p>
              <div class="chip-row" style="margin-top:10px"><span class="chip">ID: ${escapeHtml(state.user.public_id)}</span><span class="chip gold">${escapeHtml(state.user.title)}</span><span class="chip">${escapeHtml(state.user.tier)}</span></div>
            </div>
          </div>
        </div>
        <div class="panel-card"><div class="section-head"><h3>طلبات الصداقة</h3><div class="chip">${social.requests.length}</div></div><div class="request-list">${social.requests.length ? social.requests.map(r => `<div class="friend-card"><header><b>${escapeHtml(r.username)}</b><span class="muted">${escapeHtml(r.public_id || '')}</span></header><p class="muted">إضافة إلى الدائرة الاجتماعية مع إمكانية بدء محادثة أو دعوة للعبة.</p><div class="room-actions"><button class="btn btn-success small" data-action="accept-friend" data-username="${r.username}">قبول</button><button class="btn btn-danger small" data-action="reject-friend" data-username="${r.username}">رفض</button></div></div>`).join('') : '<div class="line-card">لا توجد طلبات حالياً</div>'}</div></div>
        <div class="panel-card"><div class="section-head"><h3>إضافة صديق</h3></div><div class="room-form compact"><input id="friendTarget" class="input" placeholder="ID أو اسم المستخدم"><button class="btn btn-primary" data-action="send-friend-request">إرسال طلب</button><button class="btn btn-ghost" data-action="refresh-bootstrap">تحديث</button></div></div>
      </div>
      <div class="content-grid">
        <div class="panel-card"><div class="section-head"><h3>قائمة الأصدقاء</h3><div class="chip">${social.friends.length}</div></div><div class="social-list">${social.friends.length ? social.friends.map(f => `<div class="friend-card"><header><div class="friend-mini"><div class="avatar-dot">${f.avatar || '🛡️'}</div><div><b>${escapeHtml(f.username)}</b><div class="muted">${escapeHtml(f.public_id || '')} • Lv.${f.level || 1}</div></div></div><span class="friend-tag">${f.online ? 'Online' : 'Offline'}</span></header><p class="muted">نافذة اجتماعية جاهزة للدعوات، الرسائل، والعودة السريعة إلى اللعب.</p><div class="room-actions"><button class="btn btn-ghost small" data-action="open-dm" data-username="${f.username}">رسائل</button></div></div>`).join('') : '<div class="line-card">لا يوجد أصدقاء بعد</div>'}</div></div>
        <div class="panel-card"><div class="section-head"><h3>المحادثات الخاصة</h3><div class="chip">${state.selectedDM || 'اختر صديقًا'}</div></div><div class="messages-list">${state.conversation.length ? state.conversation.map(m => `<div class="message-bubble ${m.from === me() ? 'me' : 'them'}"><b>${escapeHtml(m.from)}</b><div style="margin-top:6px">${escapeHtml(m.text)}</div></div>`).join('') : '<div class="line-card">اختر صديقًا لعرض المحادثة</div>'}</div><div class="message-input-row"><input id="dmText" class="input" placeholder="اكتب رسالة خاصة"><button class="btn btn-secondary" data-action="send-dm">إرسال</button></div></div>
      </div>
    </div>`;
}


function renderEconomy() {
  const store = state.bootstrap?.store || { packages: [], vip: [], cosmetics: [], gifts: [] };
  const showcase = [...(store.cosmetics || []), ...(store.gifts || [])];
  $('#contentRoot').innerHTML = `
    <div class="content-grid">
      <div class="premium-grid">
        <div class="premium-strip"><span class="kicker">GEMS FIRST</span><b>اقتصاد بصري أوضح</b><p class="muted">الجواهر في الواجهة لتقوية الإحساس بقيمة الهدايا والعناصر المميزة.</p></div>
        <div class="premium-strip"><span class="kicker">RECHARGE</span><b>شحن أسرع</b><p class="muted">الباقات في بطاقات أكبر مع أسعار أوضح وأزرار شراء جاهزة.</p></div>
        <div class="premium-strip"><span class="kicker">VIP PATH</span><b>ترقية الهوية</b><p class="muted">تأكيد مرئي على أن VIP جزء من الواجهة وليس شاشة ثانوية.</p></div>
      </div>
      <div class="panel-card"><div class="section-head"><h3>الشحن والباقات</h3><button class="btn btn-success small" data-action="claim-daily">مطالبة الجائزة اليومية</button></div><div class="store-grid">${store.packages.map(p => `<div class="store-card"><header><b>${escapeHtml(p.title)}</b><span class="chip gold">${escapeHtml(p.priceLabel)}</span></header><p>ذهب: ${p.coins || 0} • جواهر: ${p.gems || 0}${p.vipDays ? ` • VIP ${p.vipDays}d` : ''}</p><div class="room-actions"><button class="btn btn-primary small" data-action="buy-package" data-type="package" data-id="${p.id}">شراء</button></div></div>`).join('')}</div></div>
      <div class="two-col">
        <div class="panel-card"><div class="section-head"><h3>عضوية VIP</h3></div><div class="store-grid">${store.vip.map(p => `<div class="store-card"><header><b>${escapeHtml(p.title)}</b><span class="chip">${escapeHtml(p.priceLabel)}</span></header><p>${p.vipDays} يوم VIP + ${p.gems || 0} جوهرة</p><button class="btn btn-secondary small" data-action="buy-package" data-type="vip" data-id="${p.id}">تفعيل</button></div>`).join('')}</div></div>
        <div class="panel-card"><div class="section-head"><h3>أكواد الشحن</h3></div><div class="message-input-row"><input id="redeemCode" class="input" placeholder="مثال: WELCOME100"><button class="btn btn-primary" data-action="redeem-code">تطبيق</button></div><p class="muted" style="margin-top:10px">أكواد تجريبية مفعلة داخل المشروع لتجربة النظام الاقتصادي.</p></div>
      </div>
      <div class="panel-card"><div class="section-head"><h3>المتجر التجميلي والهدايا</h3><span class="chip gold">Premium Showcase</span></div><div class="store-grid">${showcase.map(item => `<div class="store-card"><header><b>${escapeHtml(item.title || item.name)}</b><span class="chip">${item.price} ${item.currency === 'gems' ? 'جواهر' : 'ذهب'}</span></header><p>${item.type || 'gift'} ${item.icon || ''}</p><button class="btn btn-ghost small" data-action="buy-item" data-id="${item.id}">شراء</button></div>`).join('')}</div></div>
    </div>`;
}


function renderTournaments() {
  const items = state.bootstrap?.tournaments || [];
  $('#contentRoot').innerHTML = `<div class="content-grid"><div class="premium-strip"><span class="kicker">SEASONAL COMPETITION</span><b>بطولات ومواسم</b><p class="muted">تقديم أقرب لردهة رياضة إلكترونية مصغرة مع وضوح أكبر للجائزة ونمط اللعب.</p></div><div class="panel-card"><div class="section-head"><h3>البطولات النشطة</h3><div class="chip-row"><span class="chip">Reset موسمي</span><span class="chip gold">Top Rewards</span></div></div><div class="tour-grid">${items.map(t => `<div class="tour-card"><header><b>${t.badge} ${escapeHtml(t.title)}</b><span class="chip">${escapeHtml(t.kind)}</span></header><p>الوضع: ${escapeHtml(t.mode)}<br>اللاعبون: ${escapeHtml(t.players)}<br>الجائزة: ${escapeHtml(t.reward)}</p><div class="helper-row"><span>ينتهي: ${new Date(t.ends_at).toLocaleString()}</span><button class="btn btn-primary small" data-action="join-tournament" data-id="${t.id}">انضم</button></div></div>`).join('')}</div></div></div>`;
}


function renderLeaderboard() {
  const list = state.bootstrap?.leaderboards?.[state.lbScope || 'global'] || [];
  const podium = list.slice(0, 3);
  $('#contentRoot').innerHTML = `<div class="content-grid"><div class="section-head"><h3>التصنيف العالمي</h3><div class="lb-toolbar"><button class="btn btn-ghost small" data-action="lb-scope" data-scope="global">عالمي</button><button class="btn btn-ghost small" data-action="lb-scope" data-scope="local">محلي</button><button class="btn btn-ghost small" data-action="lb-scope" data-scope="friends">الأصدقاء</button></div></div><div class="supporter-podium">${podium.map((p, i) => `<div class="supporter-card"><div>${medalIcon(i)}</div><div class="avatar-dot">${p.avatar || '👑'}</div><b>${escapeHtml(p.username)}</b><small class="muted">${escapeHtml(p.title)} • ${escapeHtml(p.country || '')}</small><span class="chip gold">${escapeHtml(p.tier)}</span></div>`).join('')}</div><div class="panel-card"><div class="lb-list">${list.map((p, i) => `<div class="leader-row"><div class="rank-badge">#${i + 1}</div><div><b>${escapeHtml(p.username)}</b><div class="muted">${escapeHtml(p.title)} • ${escapeHtml(p.country || '')}</div></div><div><span class="tier-badge tier-${escapeHtml(p.tier)}">${escapeHtml(p.tier)}</span></div><div>🏆 ${p.season_points}</div><div>🎖 ${p.level}</div><div>✅ ${p.wins}</div></div>`).join('')}</div></div></div>`;
}


function renderProfile() {
  const totalMatches = (state.user.wins || 0) + (state.user.losses || 0);
  $('#contentRoot').innerHTML = `
    <div class="content-grid">
      <div class="panel-card panel-outline">
        <div class="profile-highlight">
          <div class="profile-big-avatar">${state.auth.profileAvatarUrl || state.user.avatar_url ? `<img src="${state.auth.profileAvatarUrl || state.user.avatar_url}" alt="avatar">` : escapeHtml(state.auth.profileAvatar || state.user.avatar || '🛡️')}</div>
          <div>
            <h3>${escapeHtml(state.user.username)}</h3>
            <p class="muted">ID: ${escapeHtml(state.user.public_id)} • ${escapeHtml(state.user.title)} • ${escapeHtml(state.user.tier)}</p>
            <div class="chip-row" style="margin-top:10px"><span class="chip gold">VIP Identity</span><span class="chip">${escapeHtml(state.user.country || 'DZ')}</span><span class="chip">Lv.${state.user.level}</span></div>
            <div class="progress"><span style="width:${percent(state.user.level || 1, 20)}%"></span></div>
          </div>
        </div>
      </div>
      <div class="premium-grid">
        <div class="hero-card"><b>${state.user.gems}</b><small>إجمالي الجواهر الحالية</small></div>
        <div class="hero-card"><b>${state.user.coins}</b><small>إجمالي الذهب الحالي</small></div>
        <div class="hero-card"><b>${totalMatches}</b><small>إجمالي المباريات</small></div>
      </div>
      <div class="two-col">
        <div class="panel-card"><div class="section-head"><h3>تحرير البروفايل</h3></div><div class="form-stack"><textarea id="profileBio" class="textarea" placeholder="البايو">${escapeHtml(state.user.bio || '')}</textarea><div class="form-row"><select id="profileGender" class="select"><option value="male" ${state.user.gender === 'male' ? 'selected' : ''}>♂️ ذكر</option><option value="female" ${state.user.gender === 'female' ? 'selected' : ''}>♀️ أنثى</option></select><input id="profileCountry" class="input" value="${escapeHtml(state.user.country || 'DZ')}" placeholder="الدولة"></div><div class="form-row"><input id="socialInstagram" class="input" value="${escapeHtml(state.user.social_links?.instagram || '')}" placeholder="Instagram"><input id="socialFacebook" class="input" value="${escapeHtml(state.user.social_links?.facebook || '')}" placeholder="Facebook"></div><div class="form-row"><input id="socialWhatsapp" class="input" value="${escapeHtml(state.user.social_links?.whatsapp || '')}" placeholder="WhatsApp"><input id="socialTiktok" class="input" value="${escapeHtml(state.user.social_links?.tiktok || '')}" placeholder="TikTok"></div><div class="avatar-picker">${AVATARS.map(a => `<button class="avatar-tile ${(state.auth.profileAvatar || state.user.avatar) === a && !(state.auth.profileAvatarUrl || state.user.avatar_url) ? 'active' : ''}" data-action="pick-profile-avatar" data-avatar="${a}">${a}</button>`).join('')}</div><label class="avatar-upload">رفع صورة جديدة<input id="profileAvatarUpload" type="file" accept="image/*" hidden></label><button class="btn btn-primary" data-action="save-profile">حفظ البروفايل</button></div></div>
        <div class="panel-card"><div class="section-head"><h3>هوية اللاعب</h3></div><div class="task-grid"><div class="line-card"><b>🎖 المستوى</b><p>يظهر بصريًا في الرأس والبطاقات.</p></div><div class="line-card"><b>👑 الرتبة</b><p>مخصصة لتأكيد التدرج وطبقات المكانة.</p></div><div class="line-card"><b>💎 الهوية المميزة</b><p>تم توسيع الإحساس البصري بالمقتنيات والنمط الفاخر.</p></div></div></div>
      </div>
    </div>`;
}


function renderSettings() {
  const s = state.user.settings || {};
  $('#contentRoot').innerHTML = `<div class="two-col"><div class="panel-card"><div class="section-head"><h3>الصوت والواجهة</h3></div><div class="form-stack"><label class="remember-box"><input id="settingMusic" type="checkbox" ${s.music ? 'checked' : ''}> موسيقى الخلفية الديناميكية</label><label class="remember-box"><input id="settingSfx" type="checkbox" ${s.sfx ? 'checked' : ''}> مؤثرات الفوز والخسارة والهدايا</label><label class="remember-box"><input id="settingNotifications" type="checkbox" ${s.notifications ? 'checked' : ''}> إشعارات المباريات والطلبات</label><select id="settingLanguage" class="select"><option value="ar" ${currentLang() === 'ar' ? 'selected' : ''}>العربية</option><option value="en" ${currentLang() === 'en' ? 'selected' : ''}>English</option></select><button class="btn btn-primary" data-action="save-settings">حفظ الإعدادات</button></div></div><div class="panel-card"><div class="section-head"><h3>إدارة الحساب</h3></div><div class="task-grid"><div class="line-card"><b>جلسة آمنة</b><p>يحفظ الدخول تلقائيًا من خلال التوكن المحلي.</p></div><div class="line-card"><b>الصوت والمايك</b><p>يدعم WebRTC مع تحكم مباشر من الغرفة.</p></div><div class="line-card"><b>واجهة جديدة</b><p>تم تحويل التطبيق إلى طابع premium gaming مع الحفاظ على المنطق البرمجي الحالي.</p></div></div><div class="room-actions" style="margin-top:14px"><button class="btn btn-danger" data-action="logout">تسجيل خروج</button></div></div></div>`;
}


function renderContact() {
  const c = state.bootstrap?.contact || {};
  $('#contentRoot').innerHTML = `<div class="content-grid"><div class="premium-strip"><span class="kicker">SUPPORT & COMMUNITY</span><b>قنوات التواصل</b><p class="muted">بطاقات دعم أوضح ومتسقة بصريًا مع النمط الجديد.</p></div><div class="contact-grid"><div class="contact-card"><b>WhatsApp</b><div class="contact-links"><a target="_blank" href="${c.whatsapp}">${c.whatsapp}</a></div></div><div class="contact-card"><b>Instagram</b><div class="contact-links"><a target="_blank" href="${c.instagram}">${c.instagram}</a></div></div><div class="contact-card"><b>Facebook</b><div class="contact-links"><a target="_blank" href="${c.facebook}">${c.facebook}</a></div></div><div class="contact-card"><b>Email</b><div class="contact-links"><a href="${c.email}">${String(c.email || '').replace('mailto:','')}</a></div></div></div></div>`;
}

function renderContent() {
  if (state.activeTab === 'play') return renderPlay();
  if (state.activeTab === 'social') return renderSocial();
  if (state.activeTab === 'economy') return renderEconomy();
  if (state.activeTab === 'tournaments') return renderTournaments();
  if (state.activeTab === 'leaderboard') return renderLeaderboard();
  if (state.activeTab === 'profile') return renderProfile();
  if (state.activeTab === 'settings') return renderSettings();
  return renderContact();
}
function renderAll() {
  applyLanguageShell();
  renderProfileMini();
  if (!state.user || !state.token) {
    $('#authRoot').classList.remove('hidden');
    $('#appSection').classList.add('hidden');
    renderAuth();
    return;
  }
  $('#authRoot').classList.add('hidden');
  $('#appSection').classList.remove('hidden');
  renderStats();
  renderTabs();
  renderContent();
  AudioFX.syncMode();
}
function currentOfflineActor(game) {
  if (!game) return '';
  if (game.turnIndex != null) return game.players?.[game.turnIndex]?.username || '';
  if (game.turn != null) {
    const byProp = game.players?.find(p => p.side === game.turn || p.color === game.turn || p.disc === game.turn);
    if (byProp) return byProp.username;
    if (game.playerColors) return Object.keys(game.playerColors).find(k => game.playerColors[k] === game.turn) || '';
  }
  return game.players?.[0]?.username || '';
}
function createGame(type, players) {
  if (type === 'chess') return ChessEngine.createChess(players);
  if (type === 'ludo') return LudoEngine.createLudo(players);
  if (type === 'jackaroo') return JackarooEngine.createJackaroo(players);
  if (type === 'warhex') return WarhexEngine.createWarhex(players);
  if (type === 'connect4') return Connect4Engine.createConnect4(players);
  return null;
}
function applyGameAction(game, action, actor) {
  if (game.type === 'chess') return ChessEngine.applyChessAction(game, action, actor);
  if (game.type === 'ludo') return LudoEngine.applyLudoAction(game, action, actor);
  if (game.type === 'jackaroo') return JackarooEngine.applyJackarooAction(game, action, actor);
  if (game.type === 'warhex') return WarhexEngine.applyWarhexAction(game, action, actor);
  if (game.type === 'connect4') return Connect4Engine.applyConnect4Action(game, action, actor);
  return null;
}
function renderGameMount() {
  const mount = $('#gameMount');
  if (!mount) return;
  const game = state.localMatch?.gameState || state.room?.gameState;
  if (!game) return;
  const actor = state.localMatch ? currentOfflineActor(game) : me();
  if (game.type === 'chess') ChessEngine.renderChess(game, actor, playAction);
  if (game.type === 'ludo') LudoEngine.renderLudo(game, actor, playAction);
  if (game.type === 'jackaroo') JackarooEngine.renderJackaroo(game, actor, playAction);
  if (game.type === 'warhex') WarhexEngine.renderWarhex(game, actor, playAction);
  if (game.type === 'connect4') Connect4Engine.renderConnect4(game, actor, playAction);
}
function localAIMove() {
  const game = state.localMatch?.gameState; if (!game || !state.localMatch?.aiName) return;
  const actor = currentOfflineActor(game); if (actor !== state.localMatch.aiName || game.winner) return;
  let action = null;
  if (game.type === 'connect4') {
    const legal = [...Array(7).keys()].filter(c => game.grid[0][c] === 0);
    action = legal.length ? { col: legal[Math.floor(Math.random() * legal.length)] } : null;
  }
  if (game.type === 'warhex') {
    const side = game.playerColors[actor];
    const moves = Object.keys(game.pieces).filter(id => game.pieces[id].side === side).flatMap(from => (WarhexEngine.warMoves(game, from) || []).map(to => ({ from, to })));
    action = moves[Math.floor(Math.random() * moves.length)] || null;
  }
  if (!action) return toast('الذكاء الاصطناعي متاح الآن في Connect4 وWarhex', 'info');
  setTimeout(() => { state.localMatch.gameState = applyGameAction(JSON.parse(JSON.stringify(game)), action, actor) || game; renderGameMount(); if (state.localMatch.gameState?.winner) AudioFX.play('lose'); }, 500);
}
function playAction(action) {
  if (state.localMatch?.gameState) {
    const game = JSON.parse(JSON.stringify(state.localMatch.gameState));
    const actor = currentOfflineActor(game);
    const next = applyGameAction(game, action, actor);
    if (next) {
      state.localMatch.gameState = next;
      renderGameMount();
      if (next.winner) AudioFX.play(next.winnerUsername === state.localMatch.aiName ? 'lose' : 'win');
      else if (state.localMatch.aiName) localAIMove();
    }
    return;
  }
  if (!state.room?.gameState) return;
  if (isHost()) {
    const clone = JSON.parse(JSON.stringify(state.room.gameState));
    const next = applyGameAction(clone, action, me());
    if (next) { state.room.gameState = next; state.socket.emit('game:state', next); renderGameMount(); }
  } else state.socket.emit('game:action', { type: 'game', action });
}
async function connectSocket() {
  if (!state.token) return;
  if (state.socket) state.socket.disconnect();
  state.socket = io();
  state.socket.on('connect', () => { state.socket.emit('session:auth', state.token); VoiceChat?.init?.(state.socket); });
  state.socket.on('session:auth:ok', payload => {
    if (location.pathname.startsWith('/join/')) {
      const code = location.pathname.split('/').pop();
      setTimeout(() => state.socket.emit('room:join', code), 300);
      history.replaceState({}, '', '/');
    }
  });
  state.socket.on('session:auth:error', () => logout());
  state.socket.on('room:update', room => { state.room = room; if (state.activeTab === 'play') renderPlay(); if (state.voiceActive) VoiceChat?.syncPeers?.([...(room.players || []), ...(room.spectators || [])].map(x => x.socketId)); });
  state.socket.on('room:error', msg => toast(msg, 'error'));
  state.socket.on('game:action', payload => {
    if (!state.room?.gameState || isHost()) return;
    const next = applyGameAction(JSON.parse(JSON.stringify(state.room.gameState)), payload.action, payload.sender);
    if (next) { state.room.gameState = next; renderGameMount(); }
  });
  state.socket.on('profile:refresh', data => { state.bootstrap = data; state.user = data.user; persistSession(); renderAll(); });
  state.socket.on('social:refresh', data => { state.bootstrap = data; state.user = data.user; persistSession(); renderAll(); });
  state.socket.on('dm:new', async payload => {
    if (state.selectedDM && (payload.from === state.selectedDM || payload.message?.from === state.selectedDM)) await loadConversation(state.selectedDM);
    else toast(`رسالة جديدة من ${payload.from}`, 'info');
  });
}
async function loadConversation(username) {
  state.selectedDM = username;
  const data = await api(`/api/messages/${encodeURIComponent(username)}`, null, 'GET');
  state.conversation = data.messages || [];
  renderSocial();
}
async function toggleVoice() {
  try {
    if (state.voiceActive) { VoiceChat?.stop?.(); state.voiceActive = false; }
    else { await VoiceChat?.start?.(); state.voiceActive = true; state.socket?.emit('rtc:join'); if (state.room) VoiceChat?.syncPeers?.((state.room.players || []).map(p => p.socketId)); }
    renderPlay();
  } catch (e) { toast('تعذر تشغيل المايك', 'error'); }
}
function startLocalGame() {
  const meta = GAME_META[state.selectedGame];
  if (state.playMode === 'ai' && !['connect4', 'warhex'].includes(state.selectedGame)) return toast('الذكاء الاصطناعي متاح حاليًا في Connect4 وWarhex', 'error');
  const count = state.playMode === 'ai' ? 2 : meta.max;
  const players = Array.from({ length: count }, (_, i) => ({ username: i === 0 ? (state.user?.username || 'You') : state.playMode === 'ai' && i === 1 ? 'AI Bot' : `Player ${i + 1}` }));
  state.localMatch = { aiName: state.playMode === 'ai' ? 'AI Bot' : '', gameState: createGame(state.selectedGame, players) };
  state.room = null;
  renderPlay();
}
async function handleAction(action, btn) {
  AudioFX.play('click');
  try {
    if (action === 'login') {
      const payload = await api('/api/login', { identifier: $('#loginIdentifier').value, password: $('#loginPassword').value });
      setSession(payload); toast('تم تسجيل الدخول', 'success'); return;
    }
    if (action === 'register') {
      const payload = await api('/api/register', {
        username: $('#registerUsername').value,
        password: $('#registerPassword').value,
        email: $('#registerEmail').value,
        phone: $('#registerPhone').value,
        gender: $('#registerGender').value,
        country: $('#registerCountry').value,
        bio: $('#registerBio').value,
        avatar: state.auth.registerAvatar,
        avatar_url: state.auth.registerAvatarUrl,
        locale: currentLang(),
      });
      setSession(payload); toast('تم إنشاء الحساب', 'success'); return;
    }
    if (action === 'pick-register-avatar') { state.auth.registerAvatar = btn.dataset.avatar; state.auth.registerAvatarUrl = ''; return renderAuth(); }
    if (action === 'pick-profile-avatar') { state.auth.profileAvatar = btn.dataset.avatar; state.auth.profileAvatarUrl = ''; return renderProfile(); }
    if (action === 'switch-tab') { state.activeTab = btn.dataset.tab; renderAll(); return; }
    if (action === 'pick-game') { state.selectedGame = btn.dataset.game; renderPlay(); return; }
    if (action === 'pick-mode') { state.playMode = btn.dataset.mode; renderPlay(); return; }
    if (action === 'create-room') {
      state.socket.emit('room:create', { gameType: state.selectedGame, name: $('#roomName').value || `${GAME_META[state.selectedGame].title} Room`, maxPlayers: $('#roomMaxPlayers').value, allowSpectators: $('#allowSpectators').checked, mode: 'online', stake: { currency: $('#roomStakeCurrency').value, amount: Number($('#roomStakeAmount').value || 0) } });
      return;
    }
    if (action === 'join-room') return state.socket.emit('room:join', $('#joinCode').value);
    if (action === 'spectate-room') return state.socket.emit('room:spectate', $('#joinCode').value);
    if (action === 'start-local') return startLocalGame();
    if (action === 'stop-local') { state.localMatch = null; return renderPlay(); }
    if (action === 'copy-invite') { await navigator.clipboard.writeText(location.origin + (state.room?.inviteLink || `/join/${state.room?.code}`)); return toast('تم نسخ رابط الدعوة', 'success'); }
    if (action === 'toggle-ready') return state.socket.emit('player:ready');
    if (action === 'start-game') {
      if (state.localMatch) return;
      if (isHost()) { const game = createGame(state.room.gameType, state.room.players); state.room.gameState = game; state.socket.emit('game:state', game); renderGameMount(); }
      return;
    }
    if (action === 'toggle-voice') return toggleVoice();
    if (action === 'leave-room') { state.socket.emit('room:leave'); state.room = null; state.voiceActive = false; VoiceChat?.stop?.(); return renderPlay(); }
    if (action === 'send-room-chat') { const v = $('#roomChatInput').value.trim(); if (v) { state.socket.emit('room:chat', v); $('#roomChatInput').value = ''; } return; }
    if (action === 'gift') { state.socket.emit('room:gift', btn.dataset.gift); if (btn.dataset.gift === 'lion') AudioFX.play('lion'); if (btn.dataset.gift === 'rose') AudioFX.play('rose'); if (btn.dataset.gift === 'plane') AudioFX.play('plane'); return; }
    if (action === 'open-history') {
      const hist = state.bootstrap?.history || [];
      return openModal('سجل المباريات', hist.length ? `<div class="history-list">${hist.map(m => `<div class="history-card"><b>${escapeHtml(GAME_META[m.game_type]?.title || m.game_type)}</b><p>الفائز: ${escapeHtml(m.winner || 'تعادل')}<br>المدة: ${m.duration_sec || 0} ثانية<br>${new Date(m.finished_at).toLocaleString()}</p></div>`).join('')}</div>` : '<p class="muted">لا توجد مباريات بعد</p>');
    }
    if (action === 'refresh-bootstrap') return refreshBootstrap();
    if (action === 'send-friend-request' || action === 'friend-player') { await api('/api/friends/request', { target: action === 'friend-player' ? btn.dataset.username : $('#friendTarget').value }); await refreshBootstrap(); return toast('تم إرسال الطلب', 'success'); }
    if (action === 'accept-friend' || action === 'reject-friend') { await api('/api/friends/respond', { from: btn.dataset.username, accept: action === 'accept-friend' }); await refreshBootstrap(); return; }
    if (action === 'open-dm') return loadConversation(btn.dataset.username);
    if (action === 'send-dm') { const text = $('#dmText').value.trim(); if (!text || !state.selectedDM) return; await api('/api/messages', { to: state.selectedDM, text }); $('#dmText').value = ''; return loadConversation(state.selectedDM); }
    if (action === 'buy-package') { await api('/api/store/purchase', { type: btn.dataset.type, id: btn.dataset.id }); await refreshBootstrap(); return toast('تمت العملية بنجاح', 'success'); }
    if (action === 'buy-item') { await api('/api/store/purchase', { type: 'item', id: btn.dataset.id }); await refreshBootstrap(); return toast('تم الشراء', 'success'); }
    if (action === 'redeem-code') { await api('/api/store/redeem', { code: $('#redeemCode').value }); await refreshBootstrap(); return toast('تم تفعيل الكود', 'success'); }
    if (action === 'claim-daily') { await api('/api/daily/claim', {}); await refreshBootstrap(); return toast('تم استلام الجائزة اليومية', 'success'); }
    if (action === 'join-tournament') { await api('/api/tournaments/join', { id: btn.dataset.id }); await refreshBootstrap(); return toast('تم الانضمام للبطولة', 'success'); }
    if (action === 'lb-scope') { state.lbScope = btn.dataset.scope; return renderLeaderboard(); }
    if (action === 'save-profile') {
      await api('/api/profile', {
        bio: $('#profileBio').value,
        gender: $('#profileGender').value,
        country: $('#profileCountry').value,
        avatar: state.auth.profileAvatar || state.user.avatar,
        avatar_url: state.auth.profileAvatarUrl || state.user.avatar_url,
        social_links: {
          instagram: $('#socialInstagram').value,
          facebook: $('#socialFacebook').value,
          whatsapp: $('#socialWhatsapp').value,
          tiktok: $('#socialTiktok').value,
        },
      }, 'PUT');
      await refreshBootstrap();
      return toast('تم حفظ البروفايل', 'success');
    }
    if (action === 'save-settings') {
      await api('/api/settings', { settings: { music: $('#settingMusic').checked, sfx: $('#settingSfx').checked, notifications: $('#settingNotifications').checked, language: $('#settingLanguage').value } });
      await refreshBootstrap();
      return toast('تم حفظ الإعدادات', 'success');
    }
    if (action === 'logout') return logout();
  } catch (e) { toast(e.message, 'error'); }
}
function readFileIntoState(file, kind) {
  const reader = new FileReader();
  reader.onload = () => {
    if (kind === 'register') state.auth.registerAvatarUrl = reader.result;
    if (kind === 'profile') state.auth.profileAvatarUrl = reader.result;
    renderAll();
  };
  reader.readAsDataURL(file);
}
document.addEventListener('click', e => {
  if (e.target.id === 'modalClose' || e.target.id === 'modal') return closeModal();
  const btn = e.target.closest('[data-action]');
  if (btn) handleAction(btn.dataset.action, btn);
});
document.addEventListener('change', e => {
  if (e.target.id === 'registerAvatarUpload' && e.target.files[0]) readFileIntoState(e.target.files[0], 'register');
  if (e.target.id === 'profileAvatarUpload' && e.target.files[0]) readFileIntoState(e.target.files[0], 'profile');
});
window.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeModal();
});
(async function init() {
  renderAll();
  if (state.token) {
    try { await refreshBootstrap(); connectSocket(); }
    catch { logout(); }
  }
})();

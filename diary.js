(function () {
  'use strict';

  const CFG = window.PREG_CONFIG || {};
  const LOCAL_KEY = 'pregnancyDiary';
  const INVITE_KEY = 'pregPendingInvite';
  const ACTIVE_KEY = 'pregActiveFamily';
  const RED_FLAGS = ['阴道出血', '腹痛', '规律宫缩', '破水（流水）', '胎动明显减少'];
  const WEEKS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  const $ = (id) => document.getElementById(id);
  const pad = (n) => String(n).padStart(2, '0');
  const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };

  let sb = null;
  const state = {
    uid: null,
    familyId: null,
    role: 'owner',
    inviteCode: '',
    monthData: {},
    dayEntry: null,
    comments: [],
    reactions: [],
    channel: null,
    booting: false,
  };

  let currentDate = fmt(new Date());
  let viewY = new Date().getFullYear();
  let viewM = new Date().getMonth();
  let selectedSymptoms = new Set();
  let selectedLevel = '';
  let selectedMood = '';
  let authMode = 'login';

  /* ---------- 通用 ---------- */
  function showToast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.remove('show'), 2600);
  }

  function loadLocalAll() {
    try { return JSON.parse(localStorage.getItem(LOCAL_KEY) || '{}'); } catch (e) { return {}; }
  }

  function timeText(iso) {
    const d = new Date(iso);
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  /* ---------- 日期条 ---------- */
  function renderDateBar() {
    const d = parse(currentDate);
    $('dateText').textContent = `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`;
    $('dateWeek').textContent = WEEKS[d.getDay()];
    $('socialFor').textContent = `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  }

  function shiftDay(n) {
    const d = parse(currentDate);
    d.setDate(d.getDate() + n);
    currentDate = fmt(d);
    renderDateBar();
    loadDay();
    renderCalendar();
  }

  /* ---------- 表单 ---------- */
  function loadToForm() {
    const rec = (state.dayEntry && state.dayEntry.data) || {};
    selectedSymptoms = new Set(rec.symptoms || []);
    selectedLevel = rec.level || '';
    selectedMood = rec.mood || '';
    $('weightInput').value = rec.weight || '';
    $('fetalInput').value = rec.fetal || '';
    $('noteInput').value = rec.note || '';
    $('saveState').textContent = '';
    syncFormUI();
  }

  function syncFormUI() {
    document.querySelectorAll('#symptomGroup .tag').forEach((t) =>
      t.classList.toggle('selected', selectedSymptoms.has(t.dataset.symptom)));
    document.querySelectorAll('#levelGroup .tag').forEach((t) =>
      t.classList.toggle('selected', selectedLevel === t.dataset.level));
    document.querySelectorAll('#moodGroup .tag').forEach((t) =>
      t.classList.toggle('selected', selectedMood === t.dataset.mood));
    const hasRed = [...selectedSymptoms].some((s) => RED_FLAGS.includes(s));
    $('flagBanner').hidden = !hasRed;
  }

  function collect() {
    const symptoms = [...selectedSymptoms];
    return {
      symptoms,
      level: symptoms.length ? selectedLevel : '',
      weight: $('weightInput').value.trim(),
      fetal: $('fetalInput').value.trim(),
      mood: selectedMood,
      note: $('noteInput').value.trim(),
    };
  }

  function isEmpty(rec) {
    return !rec.symptoms.length && !rec.level && !rec.weight && !rec.fetal && !rec.mood && !rec.note;
  }

  async function saveDay() {
    if (state.role !== 'owner') return;
    const rec = collect();
    const empty = isEmpty(rec);
    $('saveState').textContent = '保存中…';
    try {
      if (empty) {
        if (state.dayEntry) {
          const { error } = await sb.from('entries').delete().eq('id', state.dayEntry.id);
          if (error) throw error;
        }
      } else {
        const row = {
          family_id: state.familyId,
          author_id: state.uid,
          entry_date: currentDate,
          data: rec,
        };
        const { error } = await sb.from('entries').upsert(row, { onConflict: 'family_id,entry_date' });
        if (error) throw error;
      }

      // 先本地更新界面，云端刷新放到后台，避免等好几轮请求
      if (empty) {
        delete state.monthData[currentDate];
        state.dayEntry = null;
      } else {
        state.monthData[currentDate] = { id: state.dayEntry ? state.dayEntry.id : null, data: rec };
        state.dayEntry = { id: state.dayEntry ? state.dayEntry.id : null, data: rec };
      }
      renderCalendar();
      $('saveState').textContent = empty ? '无内容，已清除该天记录' : '已保存 ✓';
      scheduleRefresh(350);
    } catch (err) {
      $('saveState').textContent = '';
      showToast('保存失败：' + (err.message || err));
    }
    setTimeout(() => { $('saveState').textContent = ''; }, 2600);
  }

  /* ---------- 云端读写 ---------- */
  function monthRange() {
    const lastDay = new Date(viewY, viewM + 1, 0).getDate();
    return {
      first: `${viewY}-${pad(viewM + 1)}-01`,
      last: `${viewY}-${pad(viewM + 1)}-${pad(lastDay)}`,
    };
  }

  async function loadMonth() {
    if (!state.familyId) return;
    const { first, last } = monthRange();
    const { data, error } = await sb.from('entries')
      .select('id,entry_date,data')
      .eq('family_id', state.familyId)
      .gte('entry_date', first)
      .lte('entry_date', last);
    if (error) { showToast('读取记录失败：' + error.message); return; }
    state.monthData = {};
    (data || []).forEach((r) => { state.monthData[r.entry_date] = { id: r.id, data: r.data || {} }; });
  }

  async function loadDay() {
    if (!state.familyId) return;
    const { data, error } = await sb.from('entries')
      .select('id,entry_date,data')
      .eq('family_id', state.familyId)
      .eq('entry_date', currentDate)
      .maybeSingle();
    if (error) { showToast('读取记录失败：' + error.message); return; }
    state.dayEntry = data || null;
    loadToForm();
    loadSocial();
  }

  async function loadSocial() {
    if (!state.dayEntry) {
      state.comments = [];
      state.reactions = [];
      $('socialCard').hidden = true;
      return;
    }
    $('socialCard').hidden = false;
    const entryId = state.dayEntry.id;
    const [cs, rs] = await Promise.all([
      sb.from('comments').select('id,content,author_id,created_at').eq('entry_id', entryId).order('created_at'),
      sb.from('reactions').select('user_id').eq('entry_id', entryId),
    ]);
    state.comments = cs.data || [];
    state.reactions = rs.data || [];
    renderSocial();
  }

  async function refreshAll() {
    await Promise.all([loadMonth(), loadDay()]);
    renderCalendar();
  }

  let refreshTimer = null;
  function scheduleRefresh(delay) {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { refreshAll(); }, delay || 200);
  }

  /* ---------- 互动渲染 ---------- */
  function renderSocial() {
    const list = $('commentList');
    list.innerHTML = '';
    state.comments.forEach((c) => {
      const isMe = c.author_id === state.uid;
      const item = document.createElement('div');
      item.className = 'comment-item' + (isMe ? ' is-me' : '');
      const meta = document.createElement('div');
      meta.className = 'comment-meta';
      const who = document.createElement('span');
      who.textContent = isMe ? '我' : '伴侣';
      const time = document.createElement('time');
      time.textContent = timeText(c.created_at);
      meta.appendChild(who);
      meta.appendChild(time);
      const body = document.createElement('p');
      body.textContent = c.content;
      item.appendChild(meta);
      item.appendChild(body);
      list.appendChild(item);
    });
    const mine = state.reactions.some((r) => r.user_id === state.uid);
    $('flowerCount').textContent = state.reactions.length;
    $('flowerBtn').classList.toggle('is-on', mine);
    $('flowerBtn').title = mine ? '收回小花花' : '送一朵小花花';
  }

  async function sendComment() {
    if (!state.dayEntry || !state.dayEntry.id) return;
    const input = $('commentInput');
    const text = input.value.trim();
    if (!text) { input.focus(); return; }
    const { error } = await sb.from('comments').insert({
      entry_id: state.dayEntry.id,
      family_id: state.familyId,
      author_id: state.uid,
      content: text,
    });
    if (error) { showToast('发送失败：' + error.message); return; }
    input.value = '';
    loadSocial();
  }

  async function toggleFlower() {
    if (!state.dayEntry || !state.dayEntry.id) return;
    const entryId = state.dayEntry.id;
    const mine = state.reactions.some((r) => r.user_id === state.uid);
    const res = mine
      ? await sb.from('reactions').delete().eq('entry_id', entryId).eq('user_id', state.uid).eq('type', 'flower')
      : await sb.from('reactions').insert({ entry_id: entryId, family_id: state.familyId, user_id: state.uid, type: 'flower' });
    if (res.error) { showToast('操作失败：' + res.error.message); return; }
    loadSocial();
  }

  /* ---------- 日历 ---------- */
  function renderCalendar() {
    const all = state.monthData;
    const todayStr = fmt(new Date());
    $('calTitle').textContent = `${viewY} 年 ${viewM + 1} 月`;

    const first = new Date(viewY, viewM, 1);
    const daysInMonth = new Date(viewY, viewM + 1, 0).getDate();
    const startWeek = first.getDay();
    const grid = $('calGrid');
    grid.innerHTML = '';

    for (let i = 0; i < startWeek; i++) grid.appendChild(document.createElement('span'));

    let recordCount = 0;
    let flagCount = 0;

    for (let day = 1; day <= daysInMonth; day++) {
      const key = `${viewY}-${pad(viewM + 1)}-${pad(day)}`;
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'cal-cell';
      cell.textContent = day;

      if (all[key]) {
        recordCount++;
        cell.classList.add('has-record');
        if ((all[key].data.symptoms || []).some((s) => RED_FLAGS.includes(s))) {
          flagCount++;
          cell.classList.add('has-flag');
        }
      }
      if (key === todayStr) cell.classList.add('is-today');
      if (key === currentDate) cell.classList.add('is-selected');

      cell.addEventListener('click', () => {
        currentDate = key;
        renderDateBar();
        loadDay();
        renderCalendar();
      });
      grid.appendChild(cell);
    }

    $('calStats').textContent = recordCount
      ? `本月已记录 ${recordCount} 天${flagCount ? `，其中 ${flagCount} 天有红旗症状` : ''}`
      : '本月还没有记录';
  }

  /* ---------- 导出 ---------- */
  async function exportTxt() {
    if (!state.familyId) return;
    const { data, error } = await sb.from('entries')
      .select('entry_date,data')
      .eq('family_id', state.familyId)
      .order('entry_date', { ascending: false });
    if (error) { showToast('导出失败：' + error.message); return; }
    if (!data || !data.length) { showToast('还没有可导出的记录'); return; }

    const lines = ['【孕期每日记录导出】', `生成时间：${fmt(new Date())} ${new Date().toTimeString().slice(0, 5)}`, ''];
    data.forEach((row) => {
      const r = row.data || {};
      const d = parse(row.entry_date);
      lines.push(`— ${row.entry_date} ${WEEKS[d.getDay()]} —`);
      lines.push(r.symptoms && r.symptoms.length
        ? `症状：${r.symptoms.join('、')}${r.level ? `（${r.level}）` : ''}`
        : '症状：无');
      const metric = [];
      if (r.weight) metric.push(`体重 ${r.weight} kg`);
      if (r.fetal) metric.push(`胎动 ${r.fetal} 次/小时`);
      if (metric.length) lines.push(metric.join('｜'));
      if (r.mood) lines.push(`心情：${r.mood}`);
      if (r.note) lines.push(`备注：${r.note}`);
      lines.push('');
    });

    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `pregnancy-diary-${fmt(new Date())}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast('已导出 txt 文件');
  }

  /* ---------- 账号与家庭 ---------- */
  function showAuth(msg) {
    $('authWrap').hidden = false;
    $('diaryWrap').hidden = true;
    $('accountBar').hidden = true;
    if (msg) $('authMsg').textContent = msg;
  }

  function showApp() {
    $('authWrap').hidden = true;
    $('diaryWrap').hidden = false;
    $('accountBar').hidden = false;
  }

  function setAuthMode(mode) {
    authMode = mode;
    document.querySelectorAll('.auth-tab').forEach((t) =>
      t.classList.toggle('is-active', t.dataset.mode === mode));
    $('authBtn').textContent = mode === 'login' ? '登录' : '注册';
    $('authTitle').textContent = mode === 'login' ? '登录后开始记录' : '注册一个账号';
    $('authHint').textContent = mode === 'login'
      ? '登录后即可继续记录，伴侣也在这里登录查看。'
      : '注册后系统会自动生成邀请码，发给伴侣就能一起看。';
    $('authMsg').textContent = '';
  }

  async function handleAuth() {
    const email = $('authEmail').value.trim();
    const pwd = $('authPwd').value;
    if (!email || !pwd) { $('authMsg').textContent = '请填写邮箱和密码'; return; }
    if (pwd.length < 6) { $('authMsg').textContent = '密码至少 6 位'; return; }
    const invite = $('authInvite').value.trim();
    if (invite) localStorage.setItem(INVITE_KEY, invite);

    $('authBtn').disabled = true;
    $('authMsg').textContent = authMode === 'login' ? '登录中…' : '注册中…';
    try {
      const res = authMode === 'login'
        ? await sb.auth.signInWithPassword({ email, password: pwd })
        : await sb.auth.signUp({ email, password: pwd });
      if (res.error) throw res.error;
      if (authMode === 'signup' && !res.data.session) {
        $('authMsg').textContent = '注册成功！请到邮箱点击确认链接，然后回来登录。';
        return;
      }
      // 登录成功后由 onAuthStateChange 接管
      $('authMsg').textContent = '';
    } catch (err) {
      const raw = err.message || '';
      $('authMsg').textContent = /email not confirmed/i.test(raw)
        ? '邮箱还没确认：请到邮箱点击确认链接，或在 Supabase 后台确认该账号后再登录。'
        : (raw || '操作失败，请重试');
    } finally {
      $('authBtn').disabled = false;
    }
  }

  async function logout() {
    if (state.channel) { sb.removeChannel(state.channel); state.channel = null; }
    state.uid = null;
    state.familyId = null;
    await sb.auth.signOut();
    showAuth('已退出登录');
  }

  function inviteFromUrl() {
    const code = new URLSearchParams(location.search).get('invite');
    if (code) {
      localStorage.setItem(INVITE_KEY, code.trim().toUpperCase());
      history.replaceState(null, '', location.pathname);
    }
  }

  async function setupFamily(user) {
    const pending = localStorage.getItem(INVITE_KEY);

    if (pending) {
      const { error } = await sb.rpc('join_family', { p_code: pending });
      if (error) {
        showToast('邀请码无效：' + (error.message || ''));
      } else {
        localStorage.removeItem(INVITE_KEY);
        showToast('已加入伴侣的家庭');
      }
    }

    let { data: mems, error: memErr } = await sb.from('family_members')
      .select('family_id,role').eq('user_id', user.id);
    if (memErr) throw memErr;

    let membership = null;
    if (mems && mems.length) {
      const active = localStorage.getItem(ACTIVE_KEY);
      membership = mems.find((m) => m.family_id === active)
        || mems.find((m) => m.role === 'owner')
        || mems[0];
    }

    if (!membership) {
      const { data, error } = await sb.rpc('create_family');
      if (error) throw error;
      const row = Array.isArray(data) ? data[0] : data;
      membership = { family_id: row.family_id, role: 'owner' };
    }

    state.familyId = membership.family_id;
    state.role = membership.role;
    localStorage.setItem(ACTIVE_KEY, state.familyId);

    const { data: fam } = await sb.from('families')
      .select('id,invite_code').eq('id', state.familyId).maybeSingle();
    state.inviteCode = fam ? fam.invite_code : '';

    applyRoleUI();
    subscribeRealtime();
    await maybeMigrate();
    await refreshAll();
  }

  function applyRoleUI() {
    const viewer = state.role === 'viewer';
    document.body.classList.toggle('is-viewer', viewer);
    $('saveRow').hidden = viewer;
    $('inviteCard').hidden = viewer;
    $('viewerNote').hidden = !viewer;
    $('clearBtn').hidden = viewer;
    $('weightInput').disabled = viewer;
    $('fetalInput').disabled = viewer;
    $('noteInput').disabled = viewer;
    $('inviteCode').textContent = state.inviteCode || '—';
  }

  function subscribeRealtime() {
    if (state.channel) { sb.removeChannel(state.channel); state.channel = null; }
    const filter = `family_id=eq.${state.familyId}`;
    state.channel = sb.channel('family-' + state.familyId)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'entries', filter }, () => scheduleRefresh(250))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'comments', filter }, () => scheduleRefresh(250))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'reactions', filter }, () => scheduleRefresh(250))
      .subscribe();
  }

  async function maybeMigrate() {
    if (state.role !== 'owner') return;
    const local = loadLocalAll();
    const keys = Object.keys(local);
    if (!keys.length) return;
    const { count } = await sb.from('entries')
      .select('id', { count: 'exact', head: true })
      .eq('family_id', state.familyId);
    if (count && count > 0) return;
    if (!confirm(`检测到本机还有 ${keys.length} 天的本地记录，是否上传到云端？`)) return;
    const rows = keys.map((k) => ({
      family_id: state.familyId,
      author_id: state.uid,
      entry_date: k,
      data: local[k],
    }));
    const { error } = await sb.from('entries').upsert(rows, { onConflict: 'family_id,entry_date' });
    if (error) { showToast('迁移失败：' + error.message); return; }
    showToast(`已上传 ${rows.length} 天的历史记录`);
  }

  async function boot(session) {
    if (!session || !session.user) { showAuth(); return; }
    if (state.booting) return;
    state.booting = true;
    state.uid = session.user.id;
    showApp();
    $('accountMail').textContent = session.user.email || '';
    $('roleBadge').textContent = '';
    try {
      await setupFamily(session.user);
      $('roleBadge').textContent = state.role === 'owner' ? '我的记录' : '伴侣视角';
      renderDateBar();
      loadToForm();
      renderCalendar();
    } catch (err) {
      showToast('初始化失败：' + (err.message || err));
      showAuth('加载失败，请刷新重试：' + (err.message || ''));
    } finally {
      state.booting = false;
    }
  }

  /* ---------- 事件绑定 ---------- */
  function bindEvents() {
    $('symptomGroup').addEventListener('click', (e) => {
      const btn = e.target.closest('.tag');
      if (!btn || state.role !== 'owner') return;
      const s = btn.dataset.symptom;
      if (selectedSymptoms.has(s)) selectedSymptoms.delete(s);
      else selectedSymptoms.add(s);
      syncFormUI();
    });
    $('levelGroup').addEventListener('click', (e) => {
      const btn = e.target.closest('.tag');
      if (!btn || state.role !== 'owner') return;
      selectedLevel = selectedLevel === btn.dataset.level ? '' : btn.dataset.level;
      syncFormUI();
    });
    $('moodGroup').addEventListener('click', (e) => {
      const btn = e.target.closest('.tag');
      if (!btn || state.role !== 'owner') return;
      selectedMood = selectedMood === btn.dataset.mood ? '' : btn.dataset.mood;
      syncFormUI();
    });
    $('prevDay').addEventListener('click', () => shiftDay(-1));
    $('nextDay').addEventListener('click', () => shiftDay(1));
    $('goToday').addEventListener('click', () => {
      currentDate = fmt(new Date());
      renderDateBar();
      loadDay();
      renderCalendar();
    });
    $('saveBtn').addEventListener('click', saveDay);

    $('prevMonth').addEventListener('click', () => {
      viewM--;
      if (viewM < 0) { viewM = 11; viewY--; }
      loadMonth().then(renderCalendar);
    });
    $('nextMonth').addEventListener('click', () => {
      viewM++;
      if (viewM > 11) { viewM = 0; viewY++; }
      loadMonth().then(renderCalendar);
    });

    $('exportBtn').addEventListener('click', exportTxt);

    $('clearBtn').addEventListener('click', async () => {
      if (state.role !== 'owner') return;
      if (!state.familyId) return;
      if (!confirm('确定要清空全部记录吗？此操作不可恢复。')) return;
      const { error } = await sb.from('entries').delete().eq('family_id', state.familyId);
      if (error) { showToast('清空失败：' + error.message); return; }
      await refreshAll();
      showToast('已清空全部记录');
    });

    document.querySelectorAll('.auth-tab').forEach((t) =>
      t.addEventListener('click', () => setAuthMode(t.dataset.mode)));
    $('authBtn').addEventListener('click', handleAuth);
    $('authPwd').addEventListener('keydown', (e) => { if (e.key === 'Enter') handleAuth(); });
    $('logoutBtn').addEventListener('click', logout);

    $('commentBtn').addEventListener('click', sendComment);
    $('commentInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendComment(); });
    $('flowerBtn').addEventListener('click', toggleFlower);

    $('copyCode').addEventListener('click', () => {
      if (!state.inviteCode) return;
      navigator.clipboard.writeText(state.inviteCode)
        .then(() => showToast('邀请码已复制'))
        .catch(() => showToast('邀请码：' + state.inviteCode));
    });
    $('copyLink').addEventListener('click', () => {
      if (!state.inviteCode) return;
      const link = `${location.origin}${location.pathname}?invite=${encodeURIComponent(state.inviteCode)}`;
      navigator.clipboard.writeText(link)
        .then(() => showToast('邀请链接已复制'))
        .catch(() => showToast(link));
    });
  }

  /* ---------- 启动 ---------- */
  function ensureLib() {
    return new Promise((resolve) => {
      if (window.supabase) return resolve(window.supabase);
      const s = document.createElement('script');
      s.src = 'https://unpkg.com/@supabase/supabase-js@2';
      s.onload = () => resolve(window.supabase || null);
      s.onerror = () => resolve(null);
      document.head.appendChild(s);
    });
  }

  async function init() {
    bindEvents();
    setAuthMode('login');
    renderDateBar();
    inviteFromUrl();

    const lib = await ensureLib();
    if (!lib || !CFG.SUPABASE_URL || !CFG.SUPABASE_ANON_KEY) {
      showAuth('云端未配置，暂时无法使用。');
      $('authBtn').disabled = true;
      return;
    }
    sb = lib.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);
    // 供 AI 问答浮窗复用同一个客户端，避免重复实例
    window.__pregSupabase = sb;

    const { data } = await sb.auth.getSession();
    boot(data.session);

    sb.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') { showAuth(); return; }
      if (event === 'SIGNED_IN' && session && session.user.id !== state.uid) boot(session);
    });
  }

  init();
})();

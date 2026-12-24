(function () {
  'use strict';

  const CFG = window.PREG_CONFIG || {};
  if (!CFG.SUPABASE_URL || !CFG.SUPABASE_ANON_KEY) return;

  const ENDPOINT = CFG.SUPABASE_URL + '/functions/v1/ai-chat';

  const PAGE_NAME = location.pathname.indexOf('diary') >= 0 ? '每日记录'
    : location.pathname.indexOf('parenting') >= 0 ? '育儿指南'
    : '孕期分阶段指南';

  const messages = [];
  let busy = false;
  let chatClient = null;

  /* ---------- 登录态 ---------- */
  function loadLib() {
    return new Promise((resolve) => {
      if (window.supabase) return resolve(window.supabase);
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
      s.onload = () => resolve(window.supabase || null);
      s.onerror = () => {
        const f = document.createElement('script');
        f.src = 'https://unpkg.com/@supabase/supabase-js@2';
        f.onload = () => resolve(window.supabase || null);
        f.onerror = () => resolve(null);
        document.head.appendChild(f);
      };
      document.head.appendChild(s);
    });
  }

  async function getClient() {
    // 每日记录页已经有客户端，直接复用，避免重复实例
    if (window.__pregSupabase) return window.__pregSupabase;
    if (chatClient) return chatClient;
    const lib = await loadLib();
    if (!lib) return null;
    chatClient = lib.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);
    return chatClient;
  }

  // getSession 会在 token 过期时用 refresh token 自动续期
  async function getSession() {
    const client = await getClient();
    if (!client) return null;
    const { data } = await client.auth.getSession();
    return data && data.session ? data.session : null;
  }

  // 记录问答，失败不影响对话本身
  async function logChat(session, question, answer) {
    try {
      const client = await getClient();
      if (!client || !session.user) return;
      await client.from('chat_logs').insert({
        user_id: session.user.id,
        page: PAGE_NAME,
        question: question.slice(0, 1000),
        answer: answer.slice(0, 4000),
      });
    } catch (e) { /* 忽略记录失败 */ }
  }

  /* ---------- DOM ---------- */
  const fab = document.createElement('button');
  fab.type = 'button';
  fab.className = 'ask-fab';
  fab.innerHTML = '<span>💬</span><span>问问助手</span>';

  const panel = document.createElement('div');
  panel.className = 'ask-panel';
  panel.hidden = true;
  panel.innerHTML = [
    '<div class="ask-head"><b>新芽助手</b><button type="button" class="ask-close" aria-label="关闭">×</button></div>',
    '<div class="ask-body" id="askBody"></div>',
    '<p class="ask-tip">提问与回答会保存在你的账号下，仅你本人和管理员可见。回答依据站内内容整理，不能替代医生诊断；出现出血、持续腹痛、破水或胎动明显减少，请立即就医。</p>',
    '<div class="ask-foot"><input type="text" id="askInput" maxlength="300" placeholder="想问点什么…" /><button type="button" class="ask-send" id="askSend">发送</button></div>',
  ].join('');

  document.body.appendChild(fab);
  document.body.appendChild(panel);

  const body = panel.querySelector('#askBody');
  const input = panel.querySelector('#askInput');
  const sendBtn = panel.querySelector('#askSend');

  function scrollBottom() { body.scrollTop = body.scrollHeight; }

  function addMsg(role, text) {
    const el = document.createElement('div');
    el.className = 'ask-msg ' + role;
    el.textContent = text;
    body.appendChild(el);
    scrollBottom();
    return el;
  }

  function addError(html) {
    const el = document.createElement('div');
    el.className = 'ask-msg err';
    el.innerHTML = html;
    body.appendChild(el);
    scrollBottom();
  }

  function loginPrompt() {
    addError('还没登录。请先到 <a class="ask-link" href="diary.html">每日记录</a> 页登录一次，再回来提问。');
  }

  function greet() {
    if (body.childElementCount) return;
    addMsg('bot', '你好，我是新芽助手。孕期饮食运动、身体不适、孩子闹情绪、怎么说孩子才肯听，都可以问我。');
  }

  /* ---------- 发送 ---------- */
  async function send() {
    if (busy) return;
    const text = input.value.trim();
    if (!text) { input.focus(); return; }

    const session = await getSession();
    if (!session) { greet(); loginPrompt(); return; }

    input.value = '';
    addMsg('user', text);
    messages.push({ role: 'user', content: text });

    busy = true;
    sendBtn.disabled = true;
    const bubble = addMsg('bot', '');
    bubble.classList.add('ask-dots');

    let acc = '';
    try {
      const res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: CFG.SUPABASE_ANON_KEY,
          Authorization: 'Bearer ' + session.access_token,
        },
        body: JSON.stringify({ messages: messages.slice(-10), page: PAGE_NAME }),
      });

      if (!res.ok) {
        if (res.status === 401) throw new Error('登录状态已失效，请到「每日记录」页刷新一次再回来。');
        if (res.status === 404) throw new Error('问答服务还没部署，请先部署 ai-chat 云函数。');
        let msg = '请求失败，请稍后再试';
        try {
          const j = await res.json();
          if (j && j.error) msg = j.error;
        } catch (e) { /* 忽略解析错误 */ }
        throw new Error(msg);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop();
        lines.forEach((line) => {
          const s = line.trim();
          if (!s.startsWith('data:')) return;
          const payload = s.slice(5).trim();
          if (!payload || payload === '[DONE]') return;
          try {
            const obj = JSON.parse(payload);
            const delta = obj.choices && obj.choices[0] && obj.choices[0].delta
              ? obj.choices[0].delta.content : '';
            if (delta) {
              acc += delta;
              bubble.classList.remove('ask-dots');
              bubble.textContent = acc;
              scrollBottom();
            }
          } catch (e) { /* 半包，跳过 */ }
        });
      }

      bubble.classList.remove('ask-dots');
      if (!acc) {
        bubble.remove();
        addError('这次没有拿到回答，请再问一次。');
      } else {
        messages.push({ role: 'assistant', content: acc });
        logChat(session, text, acc);
      }
    } catch (err) {
      bubble.remove();
      addError(err.message || '网络异常，请稍后重试');
    } finally {
      busy = false;
      sendBtn.disabled = false;
    }
  }

  fab.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    if (!panel.hidden) {
      greet();
      setTimeout(() => input.focus(), 60);
    }
  });
  panel.querySelector('.ask-close').addEventListener('click', () => { panel.hidden = true; });
  sendBtn.addEventListener('click', send);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });
})();

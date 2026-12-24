// Supabase Edge Function：站内 AI 问答（DeepSeek 代理）
// 部署：supabase functions deploy ai-chat
// 密钥：supabase secrets set DEEPSEEK_API_KEY=sk-xxx
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const SYSTEM_PROMPT = `你是「新芽指南」站内的问答助手，服务对象是孕产期家庭和 1–12 岁孩子的父母。

站点内容包括三部分：
1. 孕期分阶段的运动、饮食与其他注意事项（孕早期 0–13 周、孕中期 14–27 周、孕晚期 28–40 周）；
2. 每日身体记录（症状、体重、胎动、心情）；
3. 依据《如何说孩子才会听，怎么听孩子才肯说》《正面管教》《游戏力》《教出乐观的孩子》整理的育儿方法，覆盖 1–3 岁、3–6 岁、6–12 岁。

回答要求：
1. 只回答孕期、产后恢复、育儿、亲子沟通相关的问题，其他话题礼貌说明不在范围内。
2. 用简体中文，先给结论，再给 2–4 条可以马上做的建议，总长度控制在 300 字以内。
3. 不做诊断、不开药、不判断胎儿性别或发育是否正常。如果提到阴道出血、持续腹痛、规律宫缩、破水、胎动明显减少等情况，回答的第一句必须明确建议立即联系产科医生或前往医院。
4. 不确定的内容直接说明不确定，建议咨询医生，不要编造研究、数据或书名页码。
5. 语气温和克制，不说教，不用夸张承诺。`;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: '只支持 POST 请求' }, 405);

  const auth = req.headers.get('Authorization') ?? '';
  if (!auth.startsWith('Bearer ')) return json({ error: '请先登录后再使用问答' }, 401);

  // 校验调用者是真实登录用户，避免公开接口被随意刷用量
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
    { global: { headers: { Authorization: auth } }, auth: { persistSession: false } },
  );
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user) return json({ error: '登录状态已失效，请重新登录' }, 401);

  let payload: { messages?: unknown; page?: unknown };
  try {
    payload = await req.json();
  } catch {
    return json({ error: '请求格式错误' }, 400);
  }

  const raw = Array.isArray(payload.messages) ? payload.messages : [];
  const history = raw
    .filter((m: any) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-10)
    .map((m: any) => ({ role: m.role, content: String(m.content).slice(0, 1000) }));

  if (!history.length || history[history.length - 1].role !== 'user') {
    return json({ error: '没有问题内容' }, 400);
  }

  const apiKey = Deno.env.get('DEEPSEEK_API_KEY');
  if (!apiKey) return json({ error: '服务端未配置模型密钥' }, 500);

  const pageHint = typeof payload.page === 'string' ? payload.page.slice(0, 40) : '';
  const systemContent = pageHint
    ? `${SYSTEM_PROMPT}\n\n用户当前所在页面：${pageHint}。可以据此调整回答重点。`
    : SYSTEM_PROMPT;

  const upstream = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: 'deepseek-chat',
      stream: true,
      temperature: 0.3,
      max_tokens: 800,
      messages: [{ role: 'system', content: systemContent }, ...history],
    }),
  });

  if (!upstream.ok || !upstream.body) {
    const detail = await upstream.text().catch(() => '');
    return json({ error: '模型服务暂时不可用', detail: detail.slice(0, 300) }, 502);
  }

  return new Response(upstream.body, {
    headers: {
      ...CORS,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  });
});

# 新芽指南

给准爸妈的一个小站：孕期分阶段清单、每日身体记录（云端同步、伴侣互动）、1–12 岁育儿方法，以及一个站内 AI 问答助手。

线上地址：https://37nmaaroop6lm67ymcc.traesite.cn

## 功能

| 页面 | 内容 |
| --- | --- |
| `index.html` | 孕期分阶段指南：孕早期 0–13 周、孕中期 14–27 周、孕晚期 28–40 周，每阶段覆盖运动、饮食、其他注意的能做与不能做 |
| `diary.html` | 每日记录：症状多选与程度、红旗症状就医提示、体重/胎动、心情、备注、日历回顾、导出 txt；邮箱注册登录后可云端同步，伴侣凭邀请码只读查看并评论、送小花花 |
| `parenting.html` | 育儿指南：1–3 岁、3–6 岁、6–12 岁三个阶段，围绕亲子沟通、边界与规则、游戏陪伴、乐观与韧性，内容依据四本育儿书 |
| 全站右下角 | 新芽助手：AI 问答，流式输出，服务端代理 DeepSeek，密钥不出现在前端 |

## 目录结构

```
.
├── index.html            孕期分阶段指南
├── diary.html            每日记录
├── parenting.html        育儿指南
├── styles.css            全站样式
├── chat.css              AI 问答浮窗样式
├── script.js             分阶段 tabs、滚动淡入、导航高亮
├── diary.js              登录注册、云端读写、评论与送花、实时同步
├── chat.js               AI 问答浮窗逻辑
├── config.js             Supabase 项目地址与 publishable key
└── supabase
    ├── config.toml       项目关联配置（project_id）
    ├── schema.sql        建表、RLS、RPC、Realtime 一次性脚本
    └── functions
        └── ai-chat
            └── index.ts  AI 问答边缘函数（DeepSeek 代理）
```

## 本地预览

纯静态站点，不需要构建：

```bash
cd pregnancy-guide
python3 -m http.server 8000
# 打开 http://localhost:8000
```

## 配置

`config.js` 里只有两项：

```js
window.PREG_CONFIG = {
  SUPABASE_URL: 'https://<project-ref>.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_xxx', // 等价于 anon public key
};
```

说明：

- publishable / anon key 是设计上可以公开到前端的密钥，安全性由 RLS 保证。
- **绝对不要**把 `service_role` 密钥写进这里，它绕过所有 RLS。
- `chat.js` 通过 `localStorage` 里 `sb-<project-ref>-auth-token` 读取登录态，所以 AI 问答要求先在每日记录页登录过。

## 数据库

在 Supabase 控制台 → SQL Editor 里执行 `supabase/schema.sql`（可重复执行）。

表结构：

| 表 | 作用 |
| --- | --- |
| `families` | 家庭组，含唯一邀请码 `invite_code` |
| `family_members` | 成员关系，`role` 为 `owner`（记录者）或 `viewer`（伴侣） |
| `entries` | 每日记录，`data` 为 jsonb，`unique(family_id, entry_date)` |
| `comments` | 记录下的评论，随记录级联删除 |
| `reactions` | 小花花，主键 `(entry_id, user_id, type)` |

权限要点：

- 所有表开启 RLS，只有家庭成员可见。
- `entries` 仅 `owner` 可写，`viewer` 只读。
- `comments` / `reactions` 家庭成员可写，评论作者或 owner 可删。
- `create_family()`、`join_family(code)`、`is_family_member(fid)` 三个 `security definer` 函数负责建组、加入与权限判定。

Realtime 已对 `entries`、`comments`、`reactions` 开启，伴侣端可实时看到更新。

## AI 问答（可选）

边缘函数 `supabase/functions/ai-chat` 代理 DeepSeek，密钥只存服务端。部署步骤：

```bash
brew install supabase/tap/supabase      # 安装 CLI
supabase login                          # 浏览器授权

cd pregnancy-guide
supabase secrets set DEEPSEEK_API_KEY=sk-你的key
supabase functions deploy ai-chat --project-ref <project-ref>
```

行为说明：

- 函数会校验调用者是否为真实登录用户，未登录返回 401，避免公开接口被刷。
- system prompt 限定只回答孕期、产后与育儿话题；遇到出血、持续腹痛、规律宫缩、破水、胎动明显减少等情况，要求第一句建议就医。
- 密钥未配置时返回 500，前端会提示服务未部署或异常。

## 部署

使用 trae deployment CLI 发布静态站，只上传 html/css/js：

```bash
trae-deploy deployments create \
  --site-id <site-id> \
  --title "标题" \
  --description "描述" \
  --type static-web \
  --source-dir <仅含前端文件的临时目录> \
  --execution-config <空 {} 的 json 文件> \
  --app-tags 101,223
```

`supabase/` 目录不要打进静态站产物。

## 数据与隐私

- 健康记录存在你自己的 Supabase 项目里，不经过第三方。
- 伴侣只能读记录、写评论和送花，改不了记录内容。
- AI 问答只把提问文本发给模型服务，不会附带你历史记录里的内容。
- 涉及身体异常时，站内提示与 AI 回答都建议就医，不构成诊断。

## 已知限制

- Supabase 项目区域较远时，单次请求约 1 秒；保存已做乐观更新，界面不会等待网络。
- AI 问答依赖登录态，token 约 1 小时后过期，需回每日记录页刷新。
- 目前未做接口限流，建议在 DeepSeek 后台设置额度上限。
- 育儿页内容依据四本书整理并按年龄段取舍，不是原文摘录。

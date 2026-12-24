-- ============================================================
-- 新芽指南 · Supabase 建表脚本
-- 使用方法：Supabase 控制台 → SQL Editor → New query → 全部粘贴 → Run
-- 说明：可重复执行（使用 if not exists / or replace）
-- ============================================================

create extension if not exists pgcrypto;

-- ---------- 1. 家庭组 ----------
create table if not exists public.families (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null default '孕期记录',
  invite_code text not null unique,
  created_at timestamptz not null default now()
);

-- ---------- 2. 家庭成员 ----------
create table if not exists public.family_members (
  family_id uuid not null references public.families(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'viewer' check (role in ('owner', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (family_id, user_id)
);

-- ---------- 3. 每日记录 ----------
create table if not exists public.entries (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  author_id uuid not null references auth.users(id) on delete cascade,
  entry_date date not null,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  unique (family_id, entry_date)
);

-- ---------- 4. 评论 ----------
create table if not exists public.comments (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null references public.entries(id) on delete cascade,
  family_id uuid not null references public.families(id) on delete cascade,
  author_id uuid not null references auth.users(id) on delete cascade,
  content text not null check (char_length(content) between 1 and 500),
  created_at timestamptz not null default now()
);

-- ---------- 5. 小花花等鼓励 ----------
create table if not exists public.reactions (
  entry_id uuid not null references public.entries(id) on delete cascade,
  family_id uuid not null references public.families(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  type text not null default 'flower',
  created_at timestamptz not null default now(),
  primary key (entry_id, user_id, type)
);

-- ---------- 5.1 AI 问答记录 ----------
create table if not exists public.chat_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  page text,
  question text not null,
  answer text,
  created_at timestamptz not null default now()
);

-- ---------- 6. 工具函数 ----------
-- 判断当前用户是否为某家庭成员（security definer 绕过 RLS，避免递归）
create or replace function public.is_family_member(fid uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1 from public.family_members m
    where m.family_id = fid and m.user_id = auth.uid()
  );
$$;

-- 自动更新 entries.updated_at
create or replace function public.touch_entry_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_entries_updated_at on public.entries;
create trigger trg_entries_updated_at
before update on public.entries
for each row execute function public.touch_entry_updated_at();

-- 创建家庭（首次调用自动生成，重复调用返回已有家庭）
create or replace function public.create_family()
returns table(family_id uuid, invite_code text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_code text;
begin
  select f.id, f.invite_code into v_id, v_code
  from public.families f
  where f.owner_id = auth.uid()
  limit 1;

  if v_id is not null then
    return query select v_id, v_code;
    return;
  end if;

  loop
    v_code := upper(substr(md5(random()::text), 1, 6));
    -- 注意：要给表加别名，否则 invite_code 会与返回列名冲突（ambiguous）
    exit when not exists (
      select 1 from public.families f where f.invite_code = v_code
    );
  end loop;

  insert into public.families (owner_id, invite_code)
  values (auth.uid(), v_code)
  returning id into v_id;

  insert into public.family_members (family_id, user_id, role)
  values (v_id, auth.uid(), 'owner');

  return query select v_id, v_code;
end;
$$;

-- 用邀请码加入家庭
create or replace function public.join_family(p_code text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  select f.id into v_id
  from public.families f
  where f.invite_code = upper(trim(p_code));

  if v_id is null then
    raise exception '邀请码无效';
  end if;

  insert into public.family_members (family_id, user_id, role)
  values (v_id, auth.uid(), 'viewer')
  on conflict (family_id, user_id) do nothing;

  return v_id;
end;
$$;

-- ---------- 7. 开启行级权限 ----------
alter table public.families enable row level security;
alter table public.family_members enable row level security;
alter table public.entries enable row level security;
alter table public.comments enable row level security;
alter table public.reactions enable row level security;
alter table public.chat_logs enable row level security;

-- families：成员可读，owner 可改
drop policy if exists "families_select_member" on public.families;
create policy "families_select_member" on public.families
for select to authenticated
using (public.is_family_member(id));

drop policy if exists "families_update_owner" on public.families;
create policy "families_update_owner" on public.families
for update to authenticated
using (owner_id = auth.uid())
with check (owner_id = auth.uid());

-- family_members：同家庭可读
drop policy if exists "members_select_family" on public.family_members;
create policy "members_select_family" on public.family_members
for select to authenticated
using (public.is_family_member(family_id));

-- entries：成员可读；仅 owner 可写
drop policy if exists "entries_select_member" on public.entries;
create policy "entries_select_member" on public.entries
for select to authenticated
using (public.is_family_member(family_id));

drop policy if exists "entries_insert_owner" on public.entries;
create policy "entries_insert_owner" on public.entries
for insert to authenticated
with check (
  author_id = auth.uid()
  and exists (
    select 1 from public.families f
    where f.id = family_id and f.owner_id = auth.uid()
  )
);

drop policy if exists "entries_update_owner" on public.entries;
create policy "entries_update_owner" on public.entries
for update to authenticated
using (
  exists (
    select 1 from public.families f
    where f.id = family_id and f.owner_id = auth.uid()
  )
)
with check (
  exists (
    select 1 from public.families f
    where f.id = family_id and f.owner_id = auth.uid()
  )
);

drop policy if exists "entries_delete_owner" on public.entries;
create policy "entries_delete_owner" on public.entries
for delete to authenticated
using (
  exists (
    select 1 from public.families f
    where f.id = family_id and f.owner_id = auth.uid()
  )
);

-- comments：成员可读可写，作者或 owner 可删
drop policy if exists "comments_select_member" on public.comments;
create policy "comments_select_member" on public.comments
for select to authenticated
using (public.is_family_member(family_id));

drop policy if exists "comments_insert_member" on public.comments;
create policy "comments_insert_member" on public.comments
for insert to authenticated
with check (
  author_id = auth.uid()
  and public.is_family_member(family_id)
);

drop policy if exists "comments_delete_own_or_owner" on public.comments;
create policy "comments_delete_own_or_owner" on public.comments
for delete to authenticated
using (
  author_id = auth.uid()
  or exists (
    select 1 from public.families f
    where f.id = family_id and f.owner_id = auth.uid()
  )
);

-- reactions：成员可读，仅本人可增删
drop policy if exists "reactions_select_member" on public.reactions;
create policy "reactions_select_member" on public.reactions
for select to authenticated
using (public.is_family_member(family_id));

drop policy if exists "reactions_insert_self" on public.reactions;
create policy "reactions_insert_self" on public.reactions
for insert to authenticated
with check (
  user_id = auth.uid()
  and public.is_family_member(family_id)
);

drop policy if exists "reactions_delete_self" on public.reactions;
create policy "reactions_delete_self" on public.reactions
for delete to authenticated
using (user_id = auth.uid());

-- chat_logs：只能写自己的，只能读自己的（管理员可在 SQL Editor 看全部）
drop policy if exists "chat_logs_insert_self" on public.chat_logs;
create policy "chat_logs_insert_self" on public.chat_logs
for insert to authenticated
with check (user_id = auth.uid());

drop policy if exists "chat_logs_select_self" on public.chat_logs;
create policy "chat_logs_select_self" on public.chat_logs
for select to authenticated
using (user_id = auth.uid());

-- ---------- 8. 授权 ----------
grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant execute on function public.is_family_member(uuid) to authenticated;
grant execute on function public.create_family() to authenticated;
grant execute on function public.join_family(text) to authenticated;

revoke execute on function public.create_family() from anon;
revoke execute on function public.join_family(text) from anon;

-- ---------- 9. 实时推送 ----------
do $$
begin
  alter publication supabase_realtime add table public.entries;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.comments;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.reactions;
exception when duplicate_object then null;
end $$;

-- ---------- 10. 索引 ----------
create index if not exists idx_entries_family_date on public.entries (family_id, entry_date desc);
create index if not exists idx_comments_entry on public.comments (entry_id, created_at);
create index if not exists idx_reactions_entry on public.reactions (entry_id);
create index if not exists idx_members_user on public.family_members (user_id);
create index if not exists idx_chat_logs_created on public.chat_logs (created_at desc);
create index if not exists idx_chat_logs_user on public.chat_logs (user_id, created_at desc);

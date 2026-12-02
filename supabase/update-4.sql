-- =====================================================================
--  Squad 75 — update 4: 4th member + daily weight tracking
--  Paste into Supabase → SQL Editor → Run. Safe to run more than once.
-- =====================================================================

-- Room for a 4th person
update public.app_config set max_members = 4 where id = 1;

-- Each person decides whether the squad can see their weight (private by default)
alter table public.members add column if not exists share_weight boolean not null default false;
grant update (share_weight) on public.members to authenticated;

create table if not exists public.weights (
  member_id  uuid not null references public.members(id) on delete cascade,
  day        date not null,
  kg         numeric(5,1) not null check (kg between 20 and 400),
  created_at timestamptz not null default now(),
  primary key (member_id, day)
);

alter table public.weights enable row level security;
revoke all on public.weights from anon;

drop policy if exists w_read   on public.weights;
drop policy if exists w_insert on public.weights;
drop policy if exists w_update on public.weights;
drop policy if exists w_delete on public.weights;

-- You always see your own; you see someone else's only if they turned sharing on
create policy w_read on public.weights for select to authenticated using (
  member_id = public.current_member()
  or (public.current_member() is not null
      and exists (select 1 from public.members m where m.id = weights.member_id and m.share_weight))
);
-- Only your own entries, only for today or yesterday
create policy w_insert on public.weights for insert to authenticated
  with check (member_id = public.current_member() and day between public.app_today() - 1 and public.app_today());
create policy w_update on public.weights for update to authenticated
  using      (member_id = public.current_member() and day between public.app_today() - 1 and public.app_today())
  with check (member_id = public.current_member() and day between public.app_today() - 1 and public.app_today());
create policy w_delete on public.weights for delete to authenticated
  using (member_id = public.current_member() and day between public.app_today() - 1 and public.app_today());

do $$
begin
  alter publication supabase_realtime add table public.weights;
exception when duplicate_object then null;
end $$;

select 'update-4 applied' as status, max_members, invite_code from public.app_config;

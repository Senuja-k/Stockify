-- App plan entitlements for Shopify App Pricing.
-- Shopify owns charge approval/invoicing; this app stores the confirmed plan
-- and enforces feature limits against local organization data.

create table if not exists public.app_plan_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  shop_domain text,
  plan_key text not null default 'free' check (plan_key in ('free', 'basic', 'grow', 'advanced')),
  status text not null default 'active',
  shopify_subscription_id text,
  trial_ends_at timestamptz,
  current_period_ends_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, shop_domain)
);

create index if not exists app_plan_subscriptions_user_idx
  on public.app_plan_subscriptions (user_id);

alter table public.app_plan_subscriptions enable row level security;

drop policy if exists "users_select_own_plan_subscription" on public.app_plan_subscriptions;
create policy "users_select_own_plan_subscription"
  on public.app_plan_subscriptions
  for select
  using (auth.uid() = user_id);

create or replace function public.plan_limit_value(p_plan_key text, p_limit_key text)
returns integer
language plpgsql
immutable
as $$
begin
  case coalesce(p_plan_key, 'free')
    when 'basic' then
      case p_limit_key
        when 'organizations' then return 1;
        when 'users_per_organization' then return 3;
        when 'stores_per_organization' then return 2;
        when 'custom_reports_per_organization' then return 25;
        when 'analytics_widgets_per_organization' then return 5;
        when 'custom_columns_per_organization' then return 0;
        else return 0;
      end case;
    when 'grow' then
      case p_limit_key
        when 'organizations' then return 3;
        when 'users_per_organization' then return 10;
        when 'stores_per_organization' then return 5;
        when 'custom_reports_per_organization' then return null;
        when 'analytics_widgets_per_organization' then return 25;
        when 'custom_columns_per_organization' then return 10;
        else return 0;
      end case;
    when 'advanced' then
      case p_limit_key
        when 'organizations' then return 10;
        when 'users_per_organization' then return 25;
        when 'stores_per_organization' then return null;
        when 'custom_reports_per_organization' then return null;
        when 'analytics_widgets_per_organization' then return null;
        when 'custom_columns_per_organization' then return null;
        else return 0;
      end case;
    else
      case p_limit_key
        when 'organizations' then return 1;
        when 'users_per_organization' then return 1;
        when 'stores_per_organization' then return 1;
        when 'custom_reports_per_organization' then return 5;
        when 'analytics_widgets_per_organization' then return 0;
        when 'custom_columns_per_organization' then return 0;
        else return 0;
      end case;
  end case;
end;
$$;

create or replace function public.get_user_plan_key(p_user_id uuid)
returns text
language sql
stable
security definer
as $$
  select coalesce(
    (
      select s.plan_key
      from public.app_plan_subscriptions s
      where s.user_id = p_user_id
        and s.status in ('active', 'trialing')
      order by s.updated_at desc
      limit 1
    ),
    'free'
  );
$$;

create or replace function public.get_organization_owner_id(p_organization_id uuid)
returns uuid
language sql
stable
security definer
as $$
  select o.created_by
  from public.organizations o
  where o.id = p_organization_id
  limit 1;
$$;

create or replace function public.get_effective_plan_key_for_org(p_organization_id uuid)
returns text
language sql
stable
security definer
as $$
  select public.get_user_plan_key(public.get_organization_owner_id(p_organization_id));
$$;

create or replace function public.ensure_plan_limit(
  p_plan_key text,
  p_limit_key text,
  p_current_count integer
)
returns void
language plpgsql
stable
as $$
declare
  limit_value integer;
begin
  limit_value := public.plan_limit_value(p_plan_key, p_limit_key);
  if limit_value is not null and p_current_count >= limit_value then
    raise exception '% plan limit reached for %: maximum is %', initcap(coalesce(p_plan_key, 'free')), p_limit_key, limit_value
      using errcode = 'P0001';
  end if;
end;
$$;

create or replace function public.plan_allows_all_stores_reports(p_plan_key text)
returns boolean
language sql
immutable
as $$
  select coalesce(p_plan_key, 'free') in ('grow', 'advanced');
$$;

create or replace function public.enforce_organization_plan_limit()
returns trigger
language plpgsql
security definer
as $$
declare
  plan_key text;
  existing_count integer;
begin
  plan_key := public.get_user_plan_key(new.created_by);
  select count(*) into existing_count
  from public.organizations o
  where o.created_by = new.created_by;

  perform public.ensure_plan_limit(plan_key, 'organizations', existing_count);
  return new;
end;
$$;

drop trigger if exists enforce_organization_plan_limit on public.organizations;
create trigger enforce_organization_plan_limit
  before insert on public.organizations
  for each row execute function public.enforce_organization_plan_limit();

create or replace function public.enforce_organization_member_plan_limit()
returns trigger
language plpgsql
security definer
as $$
declare
  plan_key text;
  existing_count integer;
begin
  plan_key := public.get_effective_plan_key_for_org(new.organization_id);
  select count(*) into existing_count
  from public.organization_members m
  where m.organization_id = new.organization_id;

  perform public.ensure_plan_limit(plan_key, 'users_per_organization', existing_count);
  return new;
end;
$$;

drop trigger if exists enforce_organization_member_plan_limit on public.organization_members;
create trigger enforce_organization_member_plan_limit
  before insert on public.organization_members
  for each row execute function public.enforce_organization_member_plan_limit();

create or replace function public.enforce_store_plan_limit()
returns trigger
language plpgsql
security definer
as $$
declare
  plan_key text;
  existing_count integer;
begin
  plan_key := public.get_effective_plan_key_for_org(new.organization_id);
  select count(*) into existing_count
  from public.stores s
  where s.organization_id = new.organization_id;

  perform public.ensure_plan_limit(plan_key, 'stores_per_organization', existing_count);
  return new;
end;
$$;

drop trigger if exists enforce_store_plan_limit on public.stores;
create trigger enforce_store_plan_limit
  before insert on public.stores
  for each row execute function public.enforce_store_plan_limit();

create or replace function public.enforce_report_plan_limit()
returns trigger
language plpgsql
security definer
as $$
declare
  plan_key text;
  existing_count integer;
begin
  plan_key := public.get_effective_plan_key_for_org(new.organization_id);
  if new.store_id = 'all-stores' and not public.plan_allows_all_stores_reports(plan_key) then
    raise exception '% plan does not include All Stores reports', initcap(coalesce(plan_key, 'free'))
      using errcode = 'P0001';
  end if;

  select count(*) into existing_count
  from public.reports r
  where r.organization_id = new.organization_id;

  perform public.ensure_plan_limit(plan_key, 'custom_reports_per_organization', existing_count);
  return new;
end;
$$;

drop trigger if exists enforce_report_plan_limit on public.reports;
create trigger enforce_report_plan_limit
  before insert on public.reports
  for each row execute function public.enforce_report_plan_limit();

create or replace function public.enforce_analytics_widget_plan_limit()
returns trigger
language plpgsql
security definer
as $$
declare
  plan_key text;
  existing_count integer;
begin
  plan_key := public.get_effective_plan_key_for_org(new.organization_id);
  select count(*) into existing_count
  from public.analytics_widgets w
  where w.organization_id = new.organization_id;

  perform public.ensure_plan_limit(plan_key, 'analytics_widgets_per_organization', existing_count);
  return new;
end;
$$;

drop trigger if exists enforce_analytics_widget_plan_limit on public.analytics_widgets;
create trigger enforce_analytics_widget_plan_limit
  before insert on public.analytics_widgets
  for each row execute function public.enforce_analytics_widget_plan_limit();

create or replace function public.enforce_custom_column_plan_limit()
returns trigger
language plpgsql
security definer
as $$
declare
  plan_key text;
  existing_count integer;
begin
  plan_key := public.get_effective_plan_key_for_org(new.organization_id);
  select count(*) into existing_count
  from public.custom_columns c
  where c.organization_id = new.organization_id;

  perform public.ensure_plan_limit(plan_key, 'custom_columns_per_organization', existing_count);
  return new;
end;
$$;

drop trigger if exists enforce_custom_column_plan_limit on public.custom_columns;
create trigger enforce_custom_column_plan_limit
  before insert on public.custom_columns
  for each row execute function public.enforce_custom_column_plan_limit();

-- Move local plan entitlement ownership from user-first to organization-first.
-- Shopify billing is still the source of truth; this table is the app's local
-- entitlement cache for the organization controlled by one billing store.

alter table public.app_plan_subscriptions
  add column if not exists organization_id uuid references public.organizations(id) on delete cascade,
  add column if not exists billing_store_id uuid references public.stores(id) on delete set null,
  add column if not exists last_verified_at timestamptz;

alter table public.app_plan_subscriptions
  alter column user_id drop not null;

update public.app_plan_subscriptions s
set organization_id = picked.organization_id
from (
  select distinct on (s.id)
    s.id as subscription_id,
    o.id as organization_id
  from public.app_plan_subscriptions s
  join public.organizations o on o.created_by = s.user_id
  where s.organization_id is null
  order by s.id, o.created_at asc
) picked
where s.id = picked.subscription_id
  and s.organization_id is null;

create unique index if not exists app_plan_subscriptions_organization_idx
  on public.app_plan_subscriptions (organization_id)
  where organization_id is not null;

create index if not exists app_plan_subscriptions_billing_store_idx
  on public.app_plan_subscriptions (billing_store_id);

drop policy if exists "users_select_own_plan_subscription" on public.app_plan_subscriptions;
drop policy if exists "org_members_select_plan_subscription" on public.app_plan_subscriptions;
create policy "org_members_select_plan_subscription"
  on public.app_plan_subscriptions
  for select
  using (
    organization_id is not null
    and public.is_org_member(organization_id)
  );

create or replace function public.get_effective_plan_key_for_org(p_organization_id uuid)
returns text
language sql
stable
security definer
as $$
  select coalesce(
    (
      select s.plan_key
      from public.app_plan_subscriptions s
      where s.organization_id = p_organization_id
        and s.status in ('active', 'trialing')
      order by s.updated_at desc
      limit 1
    ),
    'free'
  );
$$;

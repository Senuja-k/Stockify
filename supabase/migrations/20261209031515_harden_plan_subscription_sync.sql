-- Billing writes must be made by the Edge Function's service-role client.
-- The original function omitted the required user_id on first insert.
create or replace function public.sync_org_plan_subscription(
  p_organization_id uuid,
  p_billing_store_id uuid,
  p_shop_domain text,
  p_plan_key text,
  p_status text,
  p_shopify_subscription_id text,
  p_current_period_ends_at timestamptz
)
returns table (
  plan_key text,
  status text,
  last_verified_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  existing_billing_store_id uuid;
  organization_owner_id uuid;
  verified_at timestamptz := now();
begin
  if p_plan_key not in ('free', 'starter', 'basic', 'grow', 'advanced') then
    raise exception 'Unknown plan key: %', p_plan_key using errcode = 'P0001';
  end if;

  select o.created_by into organization_owner_id
  from public.organizations o
  where o.id = p_organization_id;

  if organization_owner_id is null or not exists (
    select 1 from public.stores store
    where store.id = p_billing_store_id
      and store.organization_id = p_organization_id
      and lower(store.domain) = lower(p_shop_domain)
  ) then
    raise exception 'billing_store_mismatch' using errcode = 'P0001';
  end if;

  select s.billing_store_id into existing_billing_store_id
  from public.app_plan_subscriptions s
  where s.organization_id = p_organization_id
  for update;

  if existing_billing_store_id is not null and existing_billing_store_id <> p_billing_store_id then
    raise exception 'billing_store_changed' using errcode = 'P0001';
  end if;

  insert into public.app_plan_subscriptions (
    user_id,
    organization_id,
    billing_store_id,
    shop_domain,
    plan_key,
    status,
    shopify_subscription_id,
    current_period_ends_at,
    last_verified_at,
    updated_at
  ) values (
    organization_owner_id,
    p_organization_id,
    p_billing_store_id,
    p_shop_domain,
    p_plan_key,
    p_status,
    p_shopify_subscription_id,
    p_current_period_ends_at,
    verified_at,
    verified_at
  )
  on conflict (organization_id)
  do update set
    billing_store_id = excluded.billing_store_id,
    shop_domain = excluded.shop_domain,
    plan_key = excluded.plan_key,
    status = excluded.status,
    shopify_subscription_id = excluded.shopify_subscription_id,
    current_period_ends_at = excluded.current_period_ends_at,
    last_verified_at = excluded.last_verified_at,
    updated_at = excluded.updated_at
  where public.app_plan_subscriptions.billing_store_id is null
     or public.app_plan_subscriptions.billing_store_id = excluded.billing_store_id;

  if not found then
    raise exception 'billing_store_changed' using errcode = 'P0001';
  end if;

  return query
  select s.plan_key, s.status, s.last_verified_at
  from public.app_plan_subscriptions s
  where s.organization_id = p_organization_id;
end;
$$;

revoke all on function public.sync_org_plan_subscription(uuid, uuid, text, text, text, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.sync_org_plan_subscription(uuid, uuid, text, text, text, text, timestamptz)
  to service_role;

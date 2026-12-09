-- Keep free as the internal no-subscription state. Starter receives the old
-- Free limits only after Shopify verifies its paid subscription.
alter table public.app_plan_subscriptions
  drop constraint if exists app_plan_subscriptions_plan_key_check;

alter table public.app_plan_subscriptions
  add constraint app_plan_subscriptions_plan_key_check
  check (plan_key in ('free', 'starter', 'basic', 'grow', 'advanced'));

create or replace function public.plan_limit_value(p_plan_key text, p_limit_key text)
returns integer
language plpgsql
immutable
as $$
begin
  case coalesce(p_plan_key, 'free')
    when 'starter' then
      case p_limit_key
        when 'organizations' then return 1;
        when 'users_per_organization' then return 1;
        when 'stores_per_organization' then return 1;
        when 'custom_reports_per_organization' then return 5;
        when 'analytics_widgets_per_organization' then return 0;
        when 'custom_columns_per_organization' then return 0;
        else return 0;
      end case;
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
        when 'custom_reports_per_organization' then return 0;
        when 'analytics_widgets_per_organization' then return 0;
        when 'custom_columns_per_organization' then return 0;
        else return 0;
      end case;
  end case;
end;
$$;
-- Atomic entitlement write used by sync-shopify-subscription.
-- The update/insert is rejected if the organization's billing store changed
-- after Shopify verification started.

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
as $$
declare
  existing_billing_store_id uuid;
  verified_at timestamptz := now();
begin
  if p_plan_key not in ('free', 'starter', 'basic', 'grow', 'advanced') then
    raise exception 'Unknown plan key: %', p_plan_key using errcode = 'P0001';
  end if;

  select s.billing_store_id
    into existing_billing_store_id
  from public.app_plan_subscriptions s
  where s.organization_id = p_organization_id
  for update;

  if existing_billing_store_id is not null and existing_billing_store_id <> p_billing_store_id then
    raise exception 'billing_store_changed' using errcode = 'P0001';
  end if;

  insert into public.app_plan_subscriptions (
    organization_id,
    billing_store_id,
    shop_domain,
    plan_key,
    status,
    shopify_subscription_id,
    current_period_ends_at,
    last_verified_at,
    updated_at
  )
  values (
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
  select
    s.plan_key,
    s.status,
    s.last_verified_at
  from public.app_plan_subscriptions s
  where s.organization_id = p_organization_id;
end;
$$;

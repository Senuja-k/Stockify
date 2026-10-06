-- Required for Supabase upsert(..., { onConflict: 'organization_id' }).
-- Organization-owned billing keeps exactly one local entitlement row per org.

alter table public.app_plan_subscriptions
  add constraint app_plan_subscriptions_organization_id_key unique (organization_id);

-- Server-side token metadata for Shopify's expiring offline access tokens.
-- Existing non-expiring tokens remain valid until individually exchanged.
create table if not exists public.shopify_offline_credentials (
  shop_domain text primary key,
  access_token text not null,
  refresh_token text,
  access_expires_at timestamptz,
  refresh_expires_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.shopify_offline_credentials enable row level security;
revoke all on public.shopify_offline_credentials from anon, authenticated;

create index if not exists shopify_offline_credentials_access_expiry_idx
  on public.shopify_offline_credentials (access_expires_at);

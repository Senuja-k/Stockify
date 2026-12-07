type AdminClient = any;

function shopDomain(value: string) {
  const domain = value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/$/, "");
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain)) throw new Error("Invalid Shopify domain");
  return domain;
}

async function requestToken(domain: string, params: Record<string, string>) {
  const response = await fetch(`https://${domain}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  if (!response.ok) throw new Error(`Shopify token exchange failed (${response.status})`);
  const pair = await response.json();
  if (!pair.access_token || !pair.refresh_token || !pair.expires_in || !pair.refresh_token_expires_in) {
    throw new Error("Shopify did not return an expiring offline token pair");
  }
  return pair;
}

async function savePair(client: AdminClient, domain: string, pair: any) {
  const now = Date.now();
  const { error } = await client.from("shopify_offline_credentials").upsert({
    shop_domain: domain,
    access_token: pair.access_token,
    refresh_token: pair.refresh_token,
    access_expires_at: new Date(now + pair.expires_in * 1000).toISOString(),
    refresh_expires_at: new Date(now + pair.refresh_token_expires_in * 1000).toISOString(),
    updated_at: new Date(now).toISOString(),
  }, { onConflict: "shop_domain" });
  if (error) throw error;
  return pair.access_token as string;
}

function appCredentials() {
  const client_id = Deno.env.get("SHOPIFY_CLIENT_ID");
  const client_secret = Deno.env.get("SHOPIFY_CLIENT_SECRET");
  if (!client_id || !client_secret) throw new Error("Shopify app credentials missing");
  return { client_id, client_secret };
}

export async function storeAuthorizationCode(client: AdminClient, shop: string, code: string) {
  const domain = shopDomain(shop);
  const pair = await requestToken(domain, { ...appCredentials(), code, expiring: "1" });
  return savePair(client, domain, pair);
}

export async function currentShopifyToken(client: AdminClient, shop: string, legacyToken?: string | null) {
  const domain = shopDomain(shop);
  const { data, error } = await client.from("shopify_offline_credentials")
    .select("access_token,refresh_token,access_expires_at")
    .eq("shop_domain", domain).maybeSingle();
  if (error) throw error;
  if (!data && !legacyToken) throw new Error("No Shopify token for store");

  if (!data) {
    const pair = await requestToken(domain, {
      ...appCredentials(),
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: legacyToken!,
      subject_token_type: "urn:shopify:params:oauth:token-type:offline-access-token",
      requested_token_type: "urn:shopify:params:oauth:token-type:offline-access-token",
      expiring: "1",
    });
    return savePair(client, domain, pair);
  }

  if (new Date(data.access_expires_at).getTime() > Date.now() + 120_000) return data.access_token as string;
  const pair = await requestToken(domain, {
    ...appCredentials(), grant_type: "refresh_token", refresh_token: data.refresh_token,
  });
  return savePair(client, domain, pair);
}

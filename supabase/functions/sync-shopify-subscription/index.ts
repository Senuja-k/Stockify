import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { currentShopifyToken } from "../_shared/shopify-offline-token.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey, x-client-info",
};

const API_VERSION = "2026-10";

const SHOPIFY_PLAN_TO_LOCAL_PLAN = {
  free: "free",
  starter: "starter",
  basic: "basic",
  grow: "grow",
  advanced: "advanced",
} as const;

type LocalPlanKey = "free" | "starter" | "basic" | "grow" | "advanced";

const supabaseUrl = Deno.env.get("SUPABASE_URL");
const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const partnerId = Deno.env.get("SHOPIFY_PARTNER_ID");
const partnerToken = Deno.env.get("SHOPIFY_PARTNER_API_TOKEN");
const shopifyClientId = Deno.env.get("SHOPIFY_CLIENT_ID");

const adminClient =
  supabaseUrl && serviceRoleKey
    ? createClient(supabaseUrl, serviceRoleKey)
    : null;

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function normalizeDomain(domain: unknown) {
  if (!domain) return "";
  return String(domain).trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/$/, "");
}

async function getAuthenticatedUser(req: Request) {
  if (!supabaseUrl || !anonKey) {
    throw new Error("Missing Supabase anon configuration");
  }

  const authHeader = req.headers.get("Authorization") || "";
  if (!authHeader) return null;

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });

  const { data, error } = await userClient.auth.getUser();
  if (error) {
    console.warn("[sync-shopify-subscription] Auth lookup failed:", error.message);
    return null;
  }

  return data.user || null;
}

async function requireOrgMember(organizationId: string, userId: string) {
  const { data, error } = await adminClient!
    .from("organization_members")
    .select("role")
    .eq("organization_id", organizationId)
    .eq("user_id", userId)
    .maybeSingle();

  if (error) throw error;
  return data?.role === "admin" || data?.role === "member";
}

async function getOrganizationBillingStore(organizationId: string) {
  const { data: subscription, error: subError } = await adminClient!
    .from("app_plan_subscriptions")
    .select("billing_store_id")
    .eq("organization_id", organizationId)
    .maybeSingle();

  if (subError) throw subError;

  let query = adminClient!
    .from("stores")
    .select("id, organization_id, domain, admin_token")
    .eq("organization_id", organizationId)
    .not("admin_token", "is", null);

  if (subscription?.billing_store_id) {
    query = query.eq("id", subscription.billing_store_id);
  } else {
    query = query.order("created_at", { ascending: true }).limit(1);
  }

  const { data: stores, error: storeError } = await query;
  if (storeError) throw storeError;

  const store = Array.isArray(stores) ? stores[0] : stores;
  if (!store) {
    return { error: "no_billing_store" as const };
  }

  const domain = normalizeDomain(store.domain);
  if (!domain || !store.admin_token) {
    return { error: "billing_store_missing_token" as const };
  }

  return {
    store: {
      id: store.id as string,
      organizationId: store.organization_id as string,
      domain,
      adminToken: store.admin_token as string,
    },
  };
}

async function fetchShopifyIds(shopDomain: string, adminToken: string) {
  const query = "query BillingIdentity { shop { id myshopifyDomain } currentAppInstallation { app { id apiKey } } }";
  const response = await fetch(`https://${shopDomain}/admin/api/${API_VERSION}/graphql.json`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Shopify-Access-Token": adminToken,
    },
    body: JSON.stringify({ query }),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Shopify HTTP ${response.status}: ${text.substring(0, 200)}`);
  }

  const json = await response.json();
  if (json.errors?.length) {
    throw new Error(`Shopify GraphQL errors: ${JSON.stringify(json.errors).substring(0, 500)}`);
  }

  const shop = json.data?.shop;
  const app = json.data?.currentAppInstallation?.app;
  if (!shop?.id || !app?.id || !app?.apiKey ||
      normalizeDomain(shop.myshopifyDomain) !== shopDomain ||
      app.apiKey !== shopifyClientId) {
    throw new Error("Shopify billing identity could not be verified");
  }
  return { shopId: shop.id as string, appId: app.id as string };
}

async function fetchPartnerSubscription(appId: string, shopId: string) {
  const query = `query ActiveSubscription($appId: ID!, $shopId: ID!) {
    activeSubscription(appId: $appId, shopId: $shopId) {
      app { id } shop { id myshopifyDomain }
      legacySubscriptionId billingPeriod cancelAtEndOfCycle
      currentBillingCycle { endTime }
      items { handle price { __typename active } }
    }
  }`;
  const response = await fetch(`https://partners.shopify.com/${encodeURIComponent(partnerId!)}/api/${API_VERSION}/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": partnerToken! },
    body: JSON.stringify({ query, variables: { appId, shopId } }),
  });
  if (!response.ok) throw new Error(`Shopify Partner API HTTP ${response.status}`);
  const json = await response.json();
  if (json.errors?.length) throw new Error(`Shopify Partner API error: ${JSON.stringify(json.errors).substring(0, 500)}`);
  if (!json.data || !("activeSubscription" in json.data)) {
    throw new Error("Shopify Partner API response missing activeSubscription");
  }
  return json.data.activeSubscription;
}

async function upsertSubscription({
  organizationId,
  storeId,
  shopDomain,
  planKey,
  status,
  shopifySubscriptionId,
  currentPeriodEnd,
}: {
  organizationId: string;
  storeId: string;
  shopDomain: string;
  planKey: LocalPlanKey;
  status: string;
  shopifySubscriptionId: string | null;
  currentPeriodEnd: string | null;
}) {
  const { data, error } = await adminClient!
    .rpc("sync_org_plan_subscription", {
      p_organization_id: organizationId,
      p_billing_store_id: storeId,
      p_shop_domain: shopDomain,
      p_plan_key: planKey,
      p_status: status,
      p_shopify_subscription_id: shopifySubscriptionId,
      p_current_period_ends_at: currentPeriodEnd,
    });

  if (error) throw error;
  return Array.isArray(data) ? data[0] : data;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  if (!adminClient || !partnerId || !partnerToken || !shopifyClientId) {
    return jsonResponse({ error: "Server configuration error" }, 500);
  }

  try {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }

    const body = await req.json().catch(() => null);
    const organizationId = body?.organizationId;
    if (!organizationId || typeof organizationId !== "string") {
      return jsonResponse({ error: "organizationId is required" }, 400);
    }

    const isMember = await requireOrgMember(organizationId, user.id);
    if (!isMember) {
      return jsonResponse({ error: "Only organization members can sync billing" }, 403);
    }

    const billingStoreResult = await getOrganizationBillingStore(organizationId);
    if ("error" in billingStoreResult) {
      return jsonResponse({ error: billingStoreResult.error }, 400);
    }

    const { store } = billingStoreResult;
    const adminToken = await currentShopifyToken(adminClient, store.domain, store.adminToken);
    const { appId, shopId } = await fetchShopifyIds(store.domain, adminToken);
    const subscription = await fetchPartnerSubscription(appId, shopId);

    if (!subscription) {
      const synced = await upsertSubscription({
        organizationId,
        storeId: store.id,
        shopDomain: store.domain,
        planKey: "free",
        status: "inactive",
        shopifySubscriptionId: null,
        currentPeriodEnd: null,
      });

      return jsonResponse({
        planKey: "free",
        status: "inactive",
        lastVerifiedAt: synced?.last_verified_at || new Date().toISOString(),
      });
    }

    if (subscription.app?.id !== appId || subscription.shop?.id !== shopId ||
        normalizeDomain(subscription.shop?.myshopifyDomain) !== store.domain ||
        !Array.isArray(subscription.items)) {
      throw new Error("Shopify Partner API subscription identity is invalid");
    }
    const planItems = subscription.items.filter((item: { handle?: string }) =>
      item?.handle && item.handle in SHOPIFY_PLAN_TO_LOCAL_PLAN
    );
    if (planItems.length !== 1) {
      return jsonResponse({ error: "unknown_shopify_plan" }, 422);
    }
    const planKey = SHOPIFY_PLAN_TO_LOCAL_PLAN[planItems[0].handle as keyof typeof SHOPIFY_PLAN_TO_LOCAL_PLAN];

    const synced = await upsertSubscription({
      organizationId,
      storeId: store.id,
      shopDomain: store.domain,
      planKey,
      status: "active",
      shopifySubscriptionId: subscription.legacySubscriptionId || null,
      currentPeriodEnd: subscription.currentBillingCycle?.endTime || null,
    });

    return jsonResponse({
      planKey,
      status: "active",
      lastVerifiedAt: synced?.last_verified_at || new Date().toISOString(),
    });
  } catch (error) {
    console.error(
      "[sync-shopify-subscription] Verification failed:",
      error instanceof Error ? error.message : String(error),
    );

    return jsonResponse(
      {
        error: "shopify_verification_failed",
        message: error instanceof Error ? error.message : "Subscription verification failed",
      },
      502,
    );
  }
});

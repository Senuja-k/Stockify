import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { currentShopifyToken } from "../_shared/shopify-offline-token.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey, x-client-info",
};

const supabaseUrl = Deno.env.get("SUPABASE_URL");
const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const shopifyClientId = Deno.env.get("SHOPIFY_CLIENT_ID");
const API_VERSION = "2026-10";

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

function getStoreHandle(shopDomain: string) {
  return shopDomain.replace(".myshopify.com", "").split(".")[0];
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
    console.warn("[start-shopify-subscription] Auth lookup failed:", error.message);
    return null;
  }

  return data.user || null;
}

async function requireOrgAdmin(organizationId: string, userId: string) {
  const { data, error } = await adminClient!
    .from("organization_members")
    .select("role")
    .eq("organization_id", organizationId)
    .eq("user_id", userId)
    .maybeSingle();

  if (error) throw error;
  return data?.role === "admin";
}

async function getBillingStore(organizationId: string) {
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
  if (!store) return null;

  return {
    id: store.id as string,
    domain: normalizeDomain(store.domain),
    adminToken: store.admin_token as string,
  };
}

async function getShopifyAppHandle(shopDomain: string, storedToken: string) {
  const adminToken = await currentShopifyToken(adminClient!, shopDomain, storedToken);
  const response = await fetch(`https://${shopDomain}/admin/api/${API_VERSION}/graphql.json`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Shopify-Access-Token": adminToken,
    },
    body: JSON.stringify({
      query: "query BillingAppIdentity { shop { myshopifyDomain } currentAppInstallation { app { apiKey handle } } }",
    }),
  });
  if (!response.ok) throw new Error(`Shopify Admin API HTTP ${response.status}`);
  const json = await response.json();
  if (json.errors?.length) throw new Error("Shopify could not verify the app billing handle");
  const app = json.data?.currentAppInstallation?.app;
  if (normalizeDomain(json.data?.shop?.myshopifyDomain) !== shopDomain ||
      app?.apiKey !== shopifyClientId || !app?.handle) {
    throw new Error("Shopify app or billing store identity did not match");
  }
  return app.handle as string;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  if (!adminClient || !shopifyClientId) {
    return jsonResponse({ error: "Server billing configuration is missing" }, 500);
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

    const isAdmin = await requireOrgAdmin(organizationId, user.id);
    if (!isAdmin) {
      return jsonResponse({ error: "Only organization admins can manage billing" }, 403);
    }

    const billingStore = await getBillingStore(organizationId);
    if (!billingStore?.domain || !billingStore.adminToken) {
      return jsonResponse({ error: "No billing store with Shopify Admin access was found" }, 400);
    }

    const storeHandle = getStoreHandle(billingStore.domain);
    if (!storeHandle) {
      return jsonResponse({ error: "Could not resolve Shopify store handle" }, 400);
    }

    const appHandle = await getShopifyAppHandle(billingStore.domain, billingStore.adminToken);
    const pricingUrl = `https://admin.shopify.com/store/${encodeURIComponent(storeHandle)}/charges/${encodeURIComponent(appHandle)}/pricing_plans`;

    return jsonResponse({
      pricingUrl,
      billingStoreId: billingStore.id,
      shopDomain: billingStore.domain,
    });
  } catch (error) {
    console.error(
      "[start-shopify-subscription] Failed:",
      error instanceof Error ? error.message : String(error),
    );

    return jsonResponse(
      {
        error: "billing_redirect_failed",
        message: error instanceof Error ? error.message : "Failed to start billing",
      },
      500,
    );
  }
});

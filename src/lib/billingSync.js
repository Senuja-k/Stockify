import { supabase } from './supabase';

const inFlight = new Map();

export async function refreshShopifyPlan(organizationId, userId) {
  if (!organizationId || !userId) throw new Error('An organization and signed-in user are required.');
  const key = `${userId}:${organizationId}`;
  if (inFlight.has(key)) return inFlight.get(key);

  const request = (async () => {
    const { data, error } = await supabase.functions.invoke('sync-shopify-subscription', {
      body: { organizationId },
    });
    if (error) throw error;
    if (data?.error) throw new Error(data.message || data.error);
    if (!data?.planKey || !data?.lastVerifiedAt) throw new Error('Shopify verification was incomplete.');
    return data;
  })();

  inFlight.set(key, request);
  try {
    return await request;
  } finally {
    inFlight.delete(key);
  }
}

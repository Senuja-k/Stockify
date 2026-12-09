export const PLAN_LIMITS = {
  free: {
    name: 'No plan',
    priceLabel: 'Select a plan',
    maxOrganizations: 1,
    maxUsersPerOrganization: 1,
    maxStoresPerOrganization: 1,
    maxCustomReportsPerOrganization: 0,
    maxAnalyticsWidgetsPerOrganization: 0,
    maxCustomColumnsPerOrganization: 0,
    allStoresReports: false,
  },
  starter: {
    name: 'Starter',
    priceLabel: '$4 / month',
    maxOrganizations: 1,
    maxUsersPerOrganization: 1,
    maxStoresPerOrganization: 1,
    maxCustomReportsPerOrganization: 5,
    maxAnalyticsWidgetsPerOrganization: 0,
    maxCustomColumnsPerOrganization: 0,
    allStoresReports: false,
  },
  basic: {
    name: 'Basic',
    priceLabel: '$9 / month',
    maxOrganizations: 1,
    maxUsersPerOrganization: 3,
    maxStoresPerOrganization: 2,
    maxCustomReportsPerOrganization: 25,
    maxAnalyticsWidgetsPerOrganization: 5,
    maxCustomColumnsPerOrganization: 0,
    allStoresReports: false,
  },
  grow: {
    name: 'Grow',
    priceLabel: '$19 / month',
    maxOrganizations: 3,
    maxUsersPerOrganization: 10,
    maxStoresPerOrganization: 5,
    maxCustomReportsPerOrganization: null,
    maxAnalyticsWidgetsPerOrganization: 25,
    maxCustomColumnsPerOrganization: 10,
    allStoresReports: true,
  },
  advanced: {
    name: 'Advanced',
    priceLabel: '$35 / month',
    maxOrganizations: 10,
    maxUsersPerOrganization: 25,
    maxStoresPerOrganization: null,
    maxCustomReportsPerOrganization: null,
    maxAnalyticsWidgetsPerOrganization: null,
    maxCustomColumnsPerOrganization: null,
    allStoresReports: true,
  },
};

export const DEFAULT_PLAN_KEY = 'free';

export function normalizePlanKey(planKey) {
  return PLAN_LIMITS[planKey] ? planKey : DEFAULT_PLAN_KEY;
}

export function getPlanLimits(planKey) {
  return PLAN_LIMITS[normalizePlanKey(planKey)];
}

export function formatLimit(limit) {
  return limit === null ? 'unlimited' : String(limit);
}

export function getLimitReachedMessage(planKey, limitName, limitValue) {
  const plan = getPlanLimits(planKey);
  return `${plan.name} plan limit reached: ${limitName} is limited to ${formatLimit(limitValue)}. Upgrade your plan to add more.`;
}

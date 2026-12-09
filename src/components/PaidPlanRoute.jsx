import { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '@/stores/authStore.jsx';
import { useOrganization } from '@/stores/organizationStore';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';

const PAID_PLANS = new Set(['starter', 'basic', 'grow', 'advanced']);

export function PaidPlanRoute({ children }) {
  const userId = useAuth((state) => state.user?.id);
  const loadOrganizations = useOrganization((state) => state.loadOrganizations);
  const [result, setResult] = useState('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setResult('loading');

    async function checkPlan() {
      try {
        if (!userId) return;
        await loadOrganizations({ force: true });
        const organizationId = useOrganization.getState().activeOrganizationId;
        if (!organizationId) {
          if (!cancelled) setResult('no-plan');
          return;
        }
        const { data, error } = await supabase
          .from('app_plan_subscriptions')
          .select('plan_key, status')
          .eq('organization_id', organizationId)
          .maybeSingle();
        if (error) throw error;
        if (!cancelled) {
          setResult(data?.status === 'active' && PAID_PLANS.has(data.plan_key) ? 'paid' : 'no-plan');
        }
      } catch (error) {
        console.error('[PaidPlanRoute] Could not check plan:', error);
        if (!cancelled) setResult('error');
      }
    }

    checkPlan();
    return () => { cancelled = true; };
  }, [userId, loadOrganizations, attempt]);

  if (result === 'no-plan') return <Navigate to="/organizations" replace />;
  if (result === 'error') {
    return <div className="p-8 text-center space-y-4">
      <p>Could not check your plan. Your access has not changed.</p>
      <Button onClick={() => setAttempt((value) => value + 1)}>Try again</Button>
    </div>;
  }
  if (result !== 'paid') return <div className="p-8 text-center">Checking your plan...</div>;
  return <>{children}</>;
}

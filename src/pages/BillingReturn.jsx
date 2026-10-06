import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CheckCircle2, Loader2, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { SimpleHeader } from '@/components/dashboard/SimpleHeader';
import { supabase } from '@/lib/supabase';
import { useOrganization } from '@/stores/organizationStore';

export function BillingReturn() {
  const navigate = useNavigate();
  const activeOrganizationId = useOrganization((state) => state.activeOrganizationId);
  const loadOrganizations = useOrganization((state) => state.loadOrganizations);
  const [status, setStatus] = useState('syncing');
  const [message, setMessage] = useState('Verifying your Shopify subscription...');
  const [planKey, setPlanKey] = useState(null);

  useEffect(() => {
    let cancelled = false;

    const syncBilling = async () => {
      try {
        let organizationId = activeOrganizationId;

        if (!organizationId) {
          await loadOrganizations({ force: true });
          organizationId = useOrganization.getState().activeOrganizationId;
        }

        if (!organizationId) {
          throw new Error('No active organization found. Please select or create an organization first.');
        }

        const { data, error } = await supabase.functions.invoke('sync-shopify-subscription', {
          body: { organizationId },
        });

        if (error) {
          throw new Error(error.message || 'Failed to verify Shopify subscription.');
        }

        if (data?.error) {
          throw new Error(data.message || data.error);
        }

        if (cancelled) return;

        setPlanKey(data?.planKey || 'free');
        setStatus('success');
        await loadOrganizations({ force: true });
        setMessage(
          data?.planKey && data.planKey !== 'free'
            ? `Your ${data.planKey} plan is active.`
            : 'No active paid subscription was found. Your organization is on the Free plan.'
        );
      } catch (error) {
        if (cancelled) return;
        setStatus('error');
        setMessage(error instanceof Error ? error.message : 'Failed to verify Shopify subscription.');
      }
    };

    syncBilling();

    return () => {
      cancelled = true;
    };
  }, [activeOrganizationId, loadOrganizations]);

  const isSyncing = status === 'syncing';
  const isSuccess = status === 'success';

  return (
    <div className="min-h-screen bg-background">
      <SimpleHeader
        title="Billing"
        subtitle="Shopify subscription verification"
        showHomeButton={true}
        showWelcome={false}
      />

      <main className="container mx-auto max-w-xl px-4 py-10">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg">
              {isSyncing && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}
              {isSuccess && <CheckCircle2 className="h-5 w-5 text-green-600" />}
              {status === 'error' && <AlertTriangle className="h-5 w-5 text-destructive" />}
              {isSyncing ? 'Verifying subscription' : isSuccess ? 'Subscription verified' : 'Verification failed'}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">{message}</p>
            {planKey && (
              <div className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
                Current plan: <span className="font-medium capitalize">{planKey}</span>
              </div>
            )}
            <div className="flex gap-2">
              <Button onClick={() => navigate('/')} disabled={isSyncing}>
                Go to Dashboard
              </Button>
              {status === 'error' && (
                <Button variant="outline" onClick={() => window.location.reload()}>
                  Try Again
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
      </main>
    </div>
  );
}

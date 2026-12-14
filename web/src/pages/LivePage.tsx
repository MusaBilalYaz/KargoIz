import { useQuery } from '@tanstack/react-query';
import { Navigate, useParams } from 'react-router';
import { LiveTracker } from '../components/LiveTracker';
import { Spinner } from '../components/ui';
import { api, ApiError } from '../lib/api';
import type { LiveView } from '../lib/types';

/**
 * Eski biçimdeki canlı izleme bağlantısı (/izle/<anahtar>). Canlı izleme artık gönderi takip sayfasının parçasıdır;
 * daha önce gönderilmiş bağlantılar çalışmaya devam etsin diye takip sayfasına yönlendirilir. Anahtar geçersizse
 * açıklama burada gösterilir.
 */
export function LivePage() {
  const { token = '' } = useParams();
  const view = useQuery({
    queryKey: ['live-redirect', token],
    queryFn: () => api.get<LiveView>(`/live/links/${encodeURIComponent(token)}`, { auth: false }),
    retry: false,
  });

  if (view.isPending) return <Spinner label="Bağlantı açılıyor" />;
  if (view.data) return <Navigate to={`/takip/${view.data.trackingNumber}?k=${encodeURIComponent(token)}`} replace />;
  const closedFor = view.error instanceof ApiError && view.error.status === 410 ? (view.error.details?.trackingNumber as string | undefined) : undefined;
  if (closedFor) return <Navigate to={`/takip/${closedFor}`} replace />;
  return <LiveTracker source={{ kind: 'link', token }} />;
}

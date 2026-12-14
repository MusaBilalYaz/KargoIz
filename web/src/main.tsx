import '@fontsource-variable/archivo/wdth.css';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import './styles/app.css';
import './styles/design.css';
import './styles/dark.css';
import './styles/live.css';
import './styles/stats.css';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Route, Routes } from 'react-router';
import { Layout, RequireAuth } from './components/Layout';
import { ApiError } from './lib/api';
import { AuthProvider } from './lib/auth';
import { applyTheme, currentTheme } from './lib/theme';
import { AdminLivePage } from './pages/AdminLivePage';
import { AdminNotificationsPage } from './pages/AdminNotificationsPage';
import { AdminPage } from './pages/AdminPage';
import { AdminStatsPage } from './pages/AdminStatsPage';
import { LoginPage, RegisterPage } from './pages/AuthPages';
import { CourierPage } from './pages/CourierPage';
import { HomePage } from './pages/HomePage';
import { LivePage } from './pages/LivePage';
import { NewShipmentPage } from './pages/NewShipmentPage';
import { ShipmentDetailPage } from './pages/ShipmentDetailPage';
import { ShipmentsPage } from './pages/ShipmentsPage';
import { StaffPage } from './pages/StaffPage';
import { TrackingPage } from './pages/TrackingPage';

applyTheme(currentTheme());

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // İstemci hatalarında (4xx) tekrar denemek sonucu değiştirmez
      retry: (count, error) => !(error instanceof ApiError && error.status >= 400 && error.status < 500) && count < 2,
      refetchOnWindowFocus: true,
    },
  },
});

function NotFound() {
  return (
    <div className="empty">
      <h1 style={{ fontSize: 'var(--step-4)' }}>Sayfa bulunamadı</h1>
      <p className="muted">Aradığın adres taşınmış ya da hiç var olmamış olabilir.</p>
      <Link className="btn" to="/">
        Ana sayfaya dön
      </Link>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <BrowserRouter>
          <Routes>
            <Route element={<Layout />}>
              <Route index element={<HomePage />} />
              <Route path="giris" element={<LoginPage />} />
              <Route path="kayit" element={<RegisterPage />} />
              <Route path="gonderiler" element={<RequireAuth roles={['customer']}><ShipmentsPage /></RequireAuth>} />
              <Route path="gonderiler/yeni" element={<RequireAuth roles={['customer']}><NewShipmentPage /></RequireAuth>} />
              <Route path="gonderiler/:id" element={<RequireAuth roles={['customer']}><ShipmentDetailPage /></RequireAuth>} />
              <Route path="takip" element={<TrackingPage />} />
              <Route path="takip/:number" element={<TrackingPage />} />
              <Route path="sube" element={<RequireAuth roles={['staff']}><StaffPage /></RequireAuth>} />
              <Route path="kurye" element={<RequireAuth roles={['courier']}><CourierPage /></RequireAuth>} />
              <Route path="izle/:token" element={<LivePage />} />
              <Route path="yonetim" element={<RequireAuth roles={['admin']}><AdminPage /></RequireAuth>} />
              <Route path="yonetim/istatistik" element={<RequireAuth roles={['admin']}><AdminStatsPage /></RequireAuth>} />
              <Route path="yonetim/harita" element={<RequireAuth roles={['admin']}><AdminLivePage /></RequireAuth>} />
              <Route path="yonetim/bildirimler" element={<RequireAuth roles={['admin']}><AdminNotificationsPage /></RequireAuth>} />
              <Route path="*" element={<NotFound />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </QueryClientProvider>
  </StrictMode>,
);

import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, connectAuth } from './api';
import type { AuthResult, User } from './types';

const REFRESH_KEY = 'kargo.refreshToken';

interface AuthState {
  user: User | null;
  /** Sayfa açılışında kayıtlı oturum geri yüklenirken true. */
  restoring: boolean;
  login: (email: string, password: string) => Promise<User>;
  register: (input: { email: string; password: string; fullName: string; phone?: string }) => Promise<User>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

/**
 * Erişim belirteci yalnızca bellekte tutulur. Yenileme belirteci tarayıcı kapanıp açıldığında
 * oturumun sürmesi için localStorage'da saklanır; her kullanımda sunucu onu yenisiyle değiştirir.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [restoring, setRestoring] = useState(true);
  const accessToken = useRef<string | null>(null);
  const refreshing = useRef<Promise<boolean> | null>(null);
  const renewTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const refreshRef = useRef<() => Promise<boolean>>(async () => false);

  const clear = useCallback(() => {
    clearTimeout(renewTimer.current);
    accessToken.current = null;
    localStorage.removeItem(REFRESH_KEY);
    setUser(null);
  }, []);

  const accept = useCallback((result: AuthResult) => {
    accessToken.current = result.accessToken;
    localStorage.setItem(REFRESH_KEY, result.refreshToken);
    setUser(result.user);
    // Erişim belirteci dolmadan bir dakika önce arka planda yenilenir; kullanıcı fark etmez
    clearTimeout(renewTimer.current);
    renewTimer.current = setTimeout(() => void refreshRef.current(), Math.max(10, result.expiresIn - 60) * 1000);
    return result.user;
  }, []);

  const refresh = useCallback((): Promise<boolean> => {
    // Aynı anda gelen 401'ler tek bir yenileme isteğini paylaşır (yenileme belirteci tek kullanımlık).
    if (refreshing.current) return refreshing.current;
    const refreshToken = localStorage.getItem(REFRESH_KEY);
    if (!refreshToken) {
      clear();
      return Promise.resolve(false);
    }
    const pending = (async () => {
      try {
        accept(await api.post<AuthResult>('/auth/refresh', { refreshToken }, { auth: false }));
        return true;
      } catch (error) {
        // Yalnızca sunucu belirteci geçersiz saydıysa oturum kapatılır; ağ kesintisinde oturum korunur
        if (error instanceof ApiError && error.status !== 0 && error.status < 500) clear();
        return false;
      } finally {
        refreshing.current = null;
      }
    })();
    refreshing.current = pending;
    return pending;
  }, [accept, clear]);

  useEffect(() => {
    refreshRef.current = refresh;
    connectAuth({ accessToken: () => accessToken.current, refresh });
    void refresh().finally(() => setRestoring(false));
    // Başka sekmede çıkış yapıldıysa (ya da belirteç yenilendiyse) bu sekme de aynı durumu alır
    const onStorage = (event: StorageEvent) => {
      if (event.key === REFRESH_KEY && event.newValue === null) clear();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [refresh, clear]);

  const value = useMemo<AuthState>(
    () => ({
      user,
      restoring,
      login: async (email, password) => accept(await api.post<AuthResult>('/auth/login', { email, password }, { auth: false })),
      register: async (input) => accept(await api.post<AuthResult>('/auth/register', input, { auth: false })),
      logout: async () => {
        const refreshToken = localStorage.getItem(REFRESH_KEY);
        if (refreshToken) await api.post('/auth/logout', { refreshToken }).catch(() => undefined);
        clear();
      },
    }),
    [user, restoring, accept, clear],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth, AuthProvider içinde kullanılmalı');
  return context;
}

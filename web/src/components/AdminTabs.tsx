import { NavLink } from 'react-router';

/** Yönetim bölümünün alt sayfaları. */
export function AdminTabs() {
  return (
    <nav className="subnav" aria-label="Yönetim bölümleri">
      <NavLink to="/yonetim" end>
        Şubeler ve hesaplar
      </NavLink>
      <NavLink to="/yonetim/istatistik">İstatistikler</NavLink>
      <NavLink to="/yonetim/harita">Canlı harita</NavLink>
      <NavLink to="/yonetim/bildirimler">Bildirimler</NavLink>
    </nav>
  );
}

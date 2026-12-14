/** Sayfa başına sabit kayıt sayısıyla gezinme: "21–40 / 135" bilgisi ve önceki/sonraki düğmeleri. */
export function Pager({ page, pageSize, total, onPage, label }: { page: number; pageSize: number; total: number; onPage: (page: number) => void; label: string }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return null;
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  return (
    <nav className="pager" aria-label={label}>
      <p className="muted" role="status">
        {from}–{to} / {total}
      </p>
      <div className="pager__buttons">
        <button type="button" className="btn btn--ghost" onClick={() => onPage(page - 1)} disabled={page <= 1}>
          Önceki
        </button>
        <span className="pager__page">
          {page} / {pages}
        </span>
        <button type="button" className="btn btn--ghost" onClick={() => onPage(page + 1)} disabled={page >= pages}>
          Sonraki
        </button>
      </div>
    </nav>
  );
}

import { formatDateTime } from '../lib/format';
import type { TrackingView } from '../lib/types';

/** Paketin yolculuğu (en yeni olay üstte). Herkese açık takip sayfası ve gönderici ayrıntı sayfası aynı bileşeni kullanır. */
export function TrackingTimeline({ events, title = 'Paketin yolculuğu' }: { events: TrackingView['events']; title?: string }) {
  const ordered = [...events].reverse();
  return (
    <section className="panel">
      <h3>{title}</h3>
      <ol className="timeline">
        {ordered.map((event) => (
          <li key={`${event.occurredAt}-${event.title}`}>
            <div className="timeline__title">{event.title}</div>
            <div className="timeline__meta">
              {formatDateTime(event.occurredAt)}
              {event.location ? `, ${event.location}` : null}
            </div>
            {event.description ? <div className="timeline__note">{event.description}</div> : null}
          </li>
        ))}
      </ol>
    </section>
  );
}

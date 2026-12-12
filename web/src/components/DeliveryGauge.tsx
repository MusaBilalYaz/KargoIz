import { useEffect, useState } from 'react';
import type { ShipmentStatus } from '../lib/types';

/** Müşterinin gördüğü beş aşama. Her gönderi durumu bir aşamaya karşılık gelir. */
const STAGES = [
  { key: 'branch', label: 'Şubede' },
  { key: 'transit', label: 'Transferde' },
  { key: 'arrival', label: 'Varış şubesinde' },
  { key: 'delivery', label: 'Dağıtımda' },
  { key: 'delivered', label: 'Teslim edildi' },
] as const;

/** İade ve iptal ileriye doğru bir yolculuk olmadığı için göstergede yer almaz. */
const STAGE_BY_STATUS: Partial<Record<ShipmentStatus, number>> = {
  CREATED: 0,
  ACCEPTED_AT_BRANCH: 0,
  IN_TRANSIT: 1,
  AT_HUB: 1,
  AT_DESTINATION_BRANCH: 2,
  DELIVERY_FAILED: 2,
  OUT_FOR_DELIVERY: 3,
  DELIVERED: 4,
};

/** Gösterge bu durumu bir aşama olarak çizebilir mi? (İade, iptal ve ödeme bekleyen gönderiler çizemez.) */
export const hasGaugeStage = (status: ShipmentStatus): boolean => STAGE_BY_STATUS[status] !== undefined;

const CX = 200;
const CY = 190;
const R_OUT = 180;
const R_IN = 116;
const R_MID = (R_OUT + R_IN) / 2;
const STEP = 180 / STAGES.length;
const GAP = 1.6; // dilimler arası boşluk (derece)

const point = (radius: number, degrees: number) => {
  const rad = (degrees * Math.PI) / 180;
  return { x: CX + radius * Math.cos(rad), y: CY - radius * Math.sin(rad) };
};

/** Soldan sağa üstten geçen yay diliminin yolu; 180° sol uç, 0° sağ uçtur. */
function segmentPath(index: number) {
  const from = 180 - index * STEP - GAP;
  const to = 180 - (index + 1) * STEP + GAP;
  const a = point(R_OUT, from);
  const b = point(R_OUT, to);
  const c = point(R_IN, to);
  const d = point(R_IN, from);
  return `M${a.x} ${a.y} A${R_OUT} ${R_OUT} 0 0 1 ${b.x} ${b.y} L${c.x} ${c.y} A${R_IN} ${R_IN} 0 0 0 ${d.x} ${d.y}Z`;
}

/** 24x24 ızgarada çizilmiş çizgi simgeleri. */
function StageIcon({ name }: { name: (typeof STAGES)[number]['key'] }) {
  switch (name) {
    case 'branch':
      return <path d="M4 21V9l8-5 8 5v12M9 21v-6h6v6M2 21h20" />;
    case 'transit':
      return (
        <>
          <path d="M2 6h11v10H2zM13 9.5h4l3.5 3.5V16H13" />
          <circle cx="6.5" cy="17.5" r="1.8" />
          <circle cx="17" cy="17.5" r="1.8" />
        </>
      );
    case 'arrival':
      return <path d="M3 7.5 12 3l9 4.5v9L12 21l-9-4.5zM3 7.5l9 4.5 9-4.5M12 12v9" />;
    case 'delivery':
      return (
        <>
          <path d="M12 21s-6-5.6-6-10a6 6 0 0 1 12 0c0 4.4-6 10-6 10z" />
          <circle cx="12" cy="11" r="2.2" />
        </>
      );
    case 'delivered':
      return <path d="M5 12.5l4.5 4.5L19 7.5" />;
  }
}

/**
 * Gönderinin yolculuğunu yarım daire üzerinde gösterir: tamamlanan aşamalar dolu, bulunulan aşama
 * vurgulu, ibre bulunulan aşamayı işaret eder. Renkler yalnızca tema değişkenlerinden gelir; açık
 * ve koyu temada yerleşim aynıdır.
 */
export function DeliveryGauge({ status }: { status: ShipmentStatus }) {
  const current = STAGE_BY_STATUS[status];
  const [shown, setShown] = useState(false);
  // İbre ilk çizimde başlangıçta durur, ardından bulunduğu aşamaya döner (kullanıcı eylemi değil, tek seferlik açılış).
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(id);
  }, []);
  if (current === undefined) return null;

  const delivered = current === STAGES.length - 1;
  const needleAngle = shown ? (current + 0.5) * STEP : 0;
  const stageState = (index: number) => (index < current || (delivered && index === current) ? 'done' : index === current ? 'active' : 'pending');

  return (
    <figure className="gauge">
      <svg viewBox="0 0 400 214" role="img" aria-label={`Aşama ${current + 1} / ${STAGES.length}: ${STAGES[current].label}`} className="gauge__svg">
        {STAGES.map((stage, index) => (
          <path key={stage.key} d={segmentPath(index)} className={`gauge__seg gauge__seg--${stageState(index)}`} />
        ))}
        {STAGES.map((stage, index) => {
          const center = point(R_MID, 180 - (index + 0.5) * STEP);
          return (
            <g key={stage.key} className={`gauge__badge gauge__badge--${stageState(index)}`} transform={`translate(${center.x} ${center.y})`}>
              <circle r="25" />
              <g transform="translate(-14 -14) scale(1.1667)" fill="none" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <StageIcon name={stage.key} />
              </g>
            </g>
          );
        })}
        <g className="gauge__needle" style={{ transform: `rotate(${needleAngle}deg)` }}>
          <line x1={CX} y1={CY} x2={CX - 98} y2={CY} />
        </g>
        <circle cx={CX} cy={CY} r="13" className="gauge__hub" />
        <circle cx={CX} cy={CY} r="4.5" className="gauge__hub-dot" />
      </svg>
      <ol className="gauge__legend">
        {STAGES.map((stage, index) => (
          <li key={stage.key} className={`gauge__step gauge__step--${stageState(index)}`} aria-current={index === current ? 'step' : undefined}>
            <span className="gauge__mark" aria-hidden="true" />
            {stage.label}
          </li>
        ))}
      </ol>
    </figure>
  );
}

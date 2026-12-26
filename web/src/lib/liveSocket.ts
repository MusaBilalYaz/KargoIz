import { useEffect, useRef, useState } from 'react';
import { currentAccessToken } from './api';
import type { LinkStatus, LiveLocation } from './types';

export type SocketState = 'connecting' | 'live' | 'reconnecting' | 'closed';

export type SubscribeRequest = { link: string } | { shipmentId: string } | { scope: 'all' };

/** Sunucudan gelen iletiler (rapor 4.4: WebSocket /api/live/ws). */
export type LiveMessage =
  | { type: 'snapshot'; [key: string]: unknown }
  | ({ type: 'location'; courierId?: string } & LiveLocation)
  | { type: 'closed'; status: LinkStatus }
  | { type: 'link-closed'; shipmentId: string; courierId: string; status: LinkStatus }
  | { type: 'error'; code: string; message: string };

const MAX_DELAY_MS = 15_000;

/**
 * Canlı konum WebSocket'ine abone olur. Bağlantı koparsa üstel beklemeyle yeniden bağlanır; her bağlantıda
 * güncel anlık görüntü gelir. Sunucu "closed" veya kalıcı hata (yetki, geçersiz bağlantı) bildirirse yeniden denemez.
 * Kimlik, tarayıcı WebSocket'i başlık gönderemediği için ilk iletide taşınır.
 */
export function useLiveSocket(request: SubscribeRequest | null, onMessage: (message: LiveMessage) => void): SocketState {
  const [state, setState] = useState<SocketState>('connecting');
  const handler = useRef(onMessage);
  handler.current = onMessage;
  const requestKey = request ? JSON.stringify(request) : null;

  useEffect(() => {
    if (!requestKey) return undefined;
    const subscribe = JSON.parse(requestKey) as SubscribeRequest;
    let socket: WebSocket | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let finished = false;

    const open = () => {
      const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
      socket = new WebSocket(`${scheme}://${window.location.host}/api/live/ws`);
      socket.onopen = () => {
        const hello = 'link' in subscribe ? { type: 'subscribe', link: subscribe.link } : { type: 'subscribe', accessToken: currentAccessToken(), ...subscribe };
        socket?.send(JSON.stringify(hello));
      };
      socket.onmessage = (event) => {
        let message: LiveMessage;
        try {
          message = JSON.parse(String(event.data)) as LiveMessage;
        } catch {
          return;
        }
        if (message.type === 'snapshot') {
          attempt = 0;
          setState('live');
        }
        if (message.type === 'closed' || message.type === 'error') {
          finished = true;
          setState('closed');
        }
        handler.current(message);
      };
      socket.onclose = () => {
        if (finished) return;
        setState('reconnecting');
        attempt += 1;
        timer = setTimeout(open, Math.min(1000 * 2 ** (attempt - 1), MAX_DELAY_MS));
      };
    };

    setState('connecting');
    open();
    return () => {
      finished = true;
      clearTimeout(timer);
      socket?.close();
    };
  }, [requestKey]);

  return state;
}

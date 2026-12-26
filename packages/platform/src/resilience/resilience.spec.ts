import { CircuitBreaker, CircuitOpenError, CircuitState } from './circuit-breaker';
import { retry } from './retry';
import { TimeoutError, withTimeout } from './timeout';

// Dayanıklılık yardımcıları: yeniden deneme, zaman aşımı ve devre kesici.
describe('retry', () => {
  it('geçici hatadan sonra başarılı olur', async () => {
    let calls = 0;
    const result = await retry(
      async () => {
        calls += 1;
        if (calls < 3) throw new Error('geçici');
        return 'tamam';
      },
      { delaysMs: [1, 1, 1] },
    );
    expect(result).toBe('tamam');
    expect(calls).toBe(3);
  });

  it('deneme hakkı bitince son hatayı fırlatır', async () => {
    let calls = 0;
    await expect(
      retry(async () => {
        calls += 1;
        throw new Error(`hata ${calls}`);
      }, { delaysMs: [1, 1] }),
    ).rejects.toThrow('hata 3');
    expect(calls).toBe(3);
  });

  it('shouldRetry false dönerse yeniden denemez', async () => {
    let calls = 0;
    await expect(
      retry(async () => {
        calls += 1;
        throw new Error('kalıcı');
      }, { delaysMs: [1, 1], shouldRetry: () => false }),
    ).rejects.toThrow('kalıcı');
    expect(calls).toBe(1);
  });
});

describe('withTimeout', () => {
  it('süre dolarsa TimeoutError fırlatır ve işlemi iptal eder', async () => {
    let aborted = false;
    await expect(
      withTimeout(
        (signal) =>
          new Promise((resolve) => {
            signal.addEventListener('abort', () => (aborted = true));
            setTimeout(resolve, 200);
          }),
        10,
      ),
    ).rejects.toBeInstanceOf(TimeoutError);
    expect(aborted).toBe(true);
  });

  it('zamanında biten işlemin sonucunu döner', async () => {
    await expect(withTimeout(async () => 42, 100)).resolves.toBe(42);
  });
});

describe('CircuitBreaker', () => {
  const failing = () => Promise.reject(new Error('servis yanıt vermiyor'));
  const ok = () => Promise.resolve('ok');

  function setup() {
    let now = 0;
    const transitions: string[] = [];
    const breaker = new CircuitBreaker({
      name: 'route-service',
      failureThreshold: 3,
      resetTimeoutMs: 1000,
      now: () => now,
      onStateChange: (from: CircuitState, to: CircuitState) => transitions.push(`${from}->${to}`),
    });
    return { breaker, transitions, advance: (ms: number) => (now += ms) };
  }

  it('art arda hatalarda açılır ve çağrıyı yapmadan reddeder', async () => {
    const { breaker, transitions } = setup();
    for (let i = 0; i < 3; i += 1) await expect(breaker.execute(failing)).rejects.toThrow('yanıt vermiyor');
    expect(breaker.currentState).toBe('OPEN');

    const operation = jest.fn(ok);
    await expect(breaker.execute(operation)).rejects.toBeInstanceOf(CircuitOpenError);
    expect(operation).not.toHaveBeenCalled();
    expect(transitions).toEqual(['CLOSED->OPEN']);
  });

  it('bekleme süresinden sonra tek deneme çağrısıyla kapanır', async () => {
    const { breaker, transitions, advance } = setup();
    for (let i = 0; i < 3; i += 1) await breaker.execute(failing).catch(() => undefined);
    advance(1000);
    expect(breaker.currentState).toBe('HALF_OPEN');
    await expect(breaker.execute(ok)).resolves.toBe('ok');
    expect(breaker.currentState).toBe('CLOSED');
    expect(transitions).toEqual(['CLOSED->OPEN', 'OPEN->HALF_OPEN', 'HALF_OPEN->CLOSED']);
  });

  it('deneme çağrısı başarısızsa yeniden açılır', async () => {
    const { breaker, advance } = setup();
    for (let i = 0; i < 3; i += 1) await breaker.execute(failing).catch(() => undefined);
    advance(1000);
    await expect(breaker.execute(failing)).rejects.toThrow();
    expect(breaker.currentState).toBe('OPEN');
  });

  it('başarılı çağrı hata sayacını sıfırlar', async () => {
    const { breaker } = setup();
    await breaker.execute(failing).catch(() => undefined);
    await breaker.execute(failing).catch(() => undefined);
    await breaker.execute(ok);
    await breaker.execute(failing).catch(() => undefined);
    expect(breaker.currentState).toBe('CLOSED');
  });
});

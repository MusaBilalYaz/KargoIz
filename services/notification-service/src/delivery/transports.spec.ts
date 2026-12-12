import { maskPhone } from './transports';

describe('maskPhone', () => {
  it('orta haneleri gizler', () => {
    expect(maskPhone('+905551112233')).toBe('0555 *** ** 33');
    expect(maskPhone('05551112233')).toBe('0555 *** ** 33');
  });
  it('çok kısa numarayı tamamen gizler', () => {
    expect(maskPhone('123')).toBe('***');
  });
});

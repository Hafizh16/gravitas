import { describe, expect, it } from 'vitest';
import {
  distanceUnits,
  group,
  massUnits,
  MINUS,
  num,
  rateUnits,
  sci,
  THIN,
  timeUnits,
  warp,
} from '../../src/ui/format';

describe('number formatting (DESIGN §7)', () => {
  it('groups digits with thin spaces from four digits up', () => {
    expect(group('6371')).toBe(`6${THIN}371`);
    expect(group('41200')).toBe(`41${THIN}200`);
    expect(group('999')).toBe('999');
    expect(group('-1930.5')).toBe(`${MINUS}1${THIN}930.5`);
  });

  it('uses plain decimals in the readable range and m·10ⁿ outside it', () => {
    expect(num(365.2569, 6)).toBe('365.257');
    expect(num(0.0167, 3)).toBe('0.0167');
    expect(num(254.04, 3)).toBe('254');
    expect(num(3.2e6, 2)).toBe(`3${THIN}200${THIN}000`);
    expect(num(3.2e7, 2)).toBe('3.2·10⁷');
    expect(num(-1.712345e-4, 4)).toBe(`${MINUS}1.712·10⁻⁴`);
    expect(sci(2.1e-11, 2)).toBe('2.1·10⁻¹¹');
    expect(num(0)).toBe('0');
  });

  it('formats warp factors as on the dial', () => {
    expect(warp(1)).toBe('×1');
    expect(warp(30)).toBe('×30');
    expect(warp(3.2e6)).toBe('×3.2·10⁶');
    expect(warp(3e6)).toBe('×3·10⁶');
    expect(warp(1e7)).toBe('×10⁷');
    expect(warp(1e9)).toBe('×10⁹');
  });

  it('picks units with hysteresis', () => {
    const t = timeUnits();
    expect(t.format(0.1)).toEqual({ num: '36.5', unit: 'd' });
    expect(t.format(1.0)).toEqual({ num: '1.00', unit: 'yr' });
    // Just under 1 yr stays in yr (hysteresis), well under goes back to days.
    expect(t.format(0.95).unit).toBe('yr');
    expect(t.format(0.5).unit).toBe('d');
    expect(timeUnits().format(12.4, 4)).toEqual({ num: '12.40', unit: 'yr' });

    const r = rateUnits();
    expect(r.format(3.2e6, 2)).toEqual({ num: '37', unit: 'd/s' });
    expect(rateUnits().format(1e9, 3)).toEqual({ num: '31.7', unit: 'yr/s' });
    expect(rateUnits().format(1, 2)).toEqual({ num: '1.0', unit: 's/s' });

    expect(massUnits().format(1 / 332946.0487, 3)).toEqual({ num: '1.00', unit: 'M⊕' });
    expect(massUnits().format(1 / 1047.348644, 3)).toEqual({ num: '1.00', unit: 'M_J' });
    expect(massUnits().format(1, 3)).toEqual({ num: '1.00', unit: 'M☉' });
    expect(distanceUnits().format(0.00257, 3)).toEqual({ num: `384${THIN}000`, unit: 'km' });
    expect(distanceUnits().format(5.2, 3)).toEqual({ num: '5.20', unit: 'AU' });
  });
});

/**
 * The throw drawer (DESIGN §3.1, §6.2): what the next throw is. Seven kinds (keys 1–7), each
 * with a mass on a log slider in its natural unit, and the orbit-assist chip (also Shift) for
 * touch. It slides in after the first throw (DESIGN §2); keys work before that.
 */
import { Kind } from '../physics/bodies';
import { massUnits } from './format';

const M_EARTH = 1 / 332946.0487;
const M_JUP = 1 / 1047.348644;
const KG = 1 / 1.988409870698051e30;

export interface KindChoice {
  kind: Kind;
  name: string;
  /** Mass range and default (M☉). */
  min: number;
  max: number;
  default: number;
  icon: string;
}

const ic = (body: string): string =>
  `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" ` +
  `stroke="currentColor" stroke-width="1.5">${body}</svg>`;

/** Engraved glyphs, one per kind; filled only where the body is solid by meaning. */
export const KINDS: readonly KindChoice[] = [
  {
    kind: Kind.Rocky,
    name: 'Rocky world',
    min: 0.01 * M_EARTH,
    max: 10 * M_EARTH,
    default: M_EARTH,
    icon: ic('<circle cx="8" cy="8" r="5.5"/><path d="M5.5 7 h1.5 M8.5 10 h2 M9 5.5 h1"/>'),
  },
  {
    kind: Kind.Ocean,
    name: 'Ocean world',
    min: 0.1 * M_EARTH,
    max: 10 * M_EARTH,
    default: M_EARTH,
    icon: ic('<circle cx="8" cy="8" r="5.5"/><path d="M4 8.5 q2 -2 4 0 t4 0"/>'),
  },
  {
    kind: Kind.Ice,
    name: 'Ice world',
    min: 0.01 * M_EARTH,
    max: 5 * M_EARTH,
    default: 0.5 * M_EARTH,
    icon: ic(
      '<circle cx="8" cy="8" r="5.5"/><path d="M8 4.5 V11.5 M5 6.25 L11 9.75 M5 9.75 L11 6.25"/>',
    ),
  },
  {
    kind: Kind.Gas,
    name: 'Gas giant',
    min: 0.03 * M_JUP,
    max: 13 * M_JUP,
    default: M_JUP,
    icon: ic('<circle cx="8" cy="8" r="5.5"/><path d="M3 6.5 H13 M2.75 9.5 H13.25"/>'),
  },
  {
    kind: Kind.Comet,
    name: 'Comet',
    min: 1e12 * KG,
    max: 1e17 * KG,
    default: 1e15 * KG,
    icon: ic(
      '<circle cx="10.5" cy="5.5" r="2.5"/><path d="M8.5 7.5 L3 13 M9.5 8.5 L6 13.5 M7.5 6.5 L2.5 10"/>',
    ),
  },
  {
    kind: Kind.Star,
    name: 'Star',
    min: 0.08,
    max: 20,
    default: 0.5,
    icon: ic(
      '<circle cx="8" cy="8" r="3"/><path d="M8 1.5 V3.5 M8 12.5 V14.5 M1.5 8 H3.5 M12.5 8 H14.5 ' +
        'M3.4 3.4 L4.8 4.8 M11.2 11.2 L12.6 12.6 M3.4 12.6 L4.8 11.2 M11.2 4.8 L12.6 3.4"/>',
    ),
  },
  {
    kind: Kind.BlackHole,
    name: 'Black hole',
    min: 1,
    max: 100,
    default: 5,
    icon: ic('<circle cx="8" cy="8" r="6"/><circle cx="8" cy="8" r="3" fill="currentColor"/>'),
  },
];

export interface DrawerHandlers {
  changed(): void;
}

export class ThrowDrawer {
  readonly el = document.createElement('div');
  private readonly buttons: HTMLButtonElement[] = [];
  private readonly slider = document.createElement('input');
  private readonly massNum = document.createElement('span');
  private readonly massUnit = document.createElement('span');
  private readonly assistButton = document.createElement('button');
  private readonly masses = KINDS.map((k) => k.default);
  private readonly units = massUnits();
  selected = 0;
  /** The Assist chip (touch); Shift does the same while held. */
  assistLatched = false;

  constructor(private readonly on: DrawerHandlers) {
    this.el.className = 'drawer plate';
    this.el.setAttribute('role', 'toolbar');
    this.el.setAttribute('aria-label', 'What to throw');
    const list = document.createElement('div');
    list.className = 'kinds';
    KINDS.forEach((k, i) => {
      const b = document.createElement('button');
      b.className = 'kind';
      b.innerHTML = `${k.icon}<span class="name"></span><span class="key num">${i + 1}</span>`;
      b.querySelector('.name')!.textContent = k.name;
      b.title = `${k.name} (${i + 1})`;
      b.addEventListener('click', () => this.select(i));
      this.buttons.push(b);
      list.append(b);
    });
    const mass = document.createElement('label');
    mass.className = 'mass';
    this.slider.type = 'range';
    this.slider.min = '0';
    this.slider.max = '1000';
    this.slider.setAttribute('aria-label', 'Mass');
    this.slider.addEventListener('input', () => {
      const k = KINDS[this.selected]!;
      const u = Number(this.slider.value) / 1000;
      this.masses[this.selected] = k.min * Math.pow(k.max / k.min, u);
      this.showMass();
      this.on.changed();
    });
    this.massNum.className = 'num';
    this.massUnit.className = 'unit';
    const readout = document.createElement('span');
    readout.className = 'mass-readout';
    readout.append(this.massNum, this.massUnit);
    mass.append(readout, this.slider);
    this.assistButton.className = 'engraved assist';
    this.assistButton.innerHTML =
      `${ic('<circle cx="8" cy="8" r="5.5"/>')}<span class="label">Assist</span>` +
      `<span class="key num">Shift</span>`;
    this.assistButton.title = 'Orbit assist: circular orbit around the dominant body (Shift)';
    this.assistButton.addEventListener('click', () => {
      this.assistLatched = !this.assistLatched;
      this.assistButton.setAttribute('aria-pressed', String(this.assistLatched));
      this.on.changed();
    });
    this.assistButton.setAttribute('aria-pressed', 'false');
    this.el.append(list, mass, this.assistButton);
    this.select(0);
  }

  select(i: number): void {
    if (i < 0 || i >= KINDS.length) return;
    this.selected = i;
    this.buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i)));
    const k = KINDS[i]!;
    this.slider.value = String(
      Math.round((1000 * Math.log(this.masses[i]! / k.min)) / Math.log(k.max / k.min)),
    );
    this.showMass();
    this.on.changed();
  }

  get kind(): Kind {
    return KINDS[this.selected]!.kind;
  }

  get mass(): number {
    return this.masses[this.selected]!;
  }

  private showMass(): void {
    const r = this.units.format(this.mass, 2);
    this.massNum.textContent = r.num;
    this.massUnit.textContent = r.unit;
  }
}

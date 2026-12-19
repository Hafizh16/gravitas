/**
 * The ghost hand (DESIGN §2, §4.5): an engraved hand that presses near the star, pulls back and
 * lets go, beside one italic line, "drag to throw". The path it leaves is a real prediction,
 * drawn in WebGL (render/marks.ts); this is only the hand, its rubber band and the line.
 */
import { HAND_PATH, HAND_TIP } from './icons';

const SVG = 'http://www.w3.org/2000/svg';
const HAND_PX = 28;

export class GhostHandView {
  readonly root = document.createElement('div');
  private readonly layer = document.createElementNS(SVG, 'svg');
  private readonly band = document.createElementNS(SVG, 'line');
  private readonly ring = document.createElementNS(SVG, 'circle');
  private readonly hand = document.createElementNS(SVG, 'g');
  private readonly text = document.createElement('span');

  constructor(parent: HTMLElement) {
    this.root.className = 'ghost-hand';
    this.root.setAttribute('aria-hidden', 'true');
    this.layer.setAttribute('class', 'ghost-svg');
    this.band.setAttribute('class', 'ghost-band');
    this.ring.setAttribute('class', 'ghost-ring');
    this.ring.setAttribute('r', '4.5');
    const p = document.createElementNS(SVG, 'path');
    p.setAttribute('d', HAND_PATH);
    p.setAttribute('class', 'ghost-hand-line');
    this.hand.append(p);
    this.layer.append(this.band, this.ring, this.hand);
    this.text.className = 'ghost-text';
    this.text.textContent = 'drag to throw';
    this.root.append(this.layer, this.text);
    parent.append(this.root);
    this.hide();
  }

  hide(): void {
    this.root.style.display = 'none';
  }

  /**
   * Spawn point and fingertip (CSS px), the hand's opacity, whether the band shows (between
   * press and release), and the text's opacity.
   */
  show(
    sx: number,
    sy: number,
    hx: number,
    hy: number,
    alpha: number,
    band: boolean,
    textAlpha: number,
  ): void {
    this.root.style.display = '';
    this.root.style.opacity = alpha.toFixed(3);
    this.band.setAttribute('x1', sx.toFixed(1));
    this.band.setAttribute('y1', sy.toFixed(1));
    this.band.setAttribute('x2', hx.toFixed(1));
    this.band.setAttribute('y2', hy.toFixed(1));
    this.band.style.display = band ? '' : 'none';
    this.ring.setAttribute('cx', sx.toFixed(1));
    this.ring.setAttribute('cy', sy.toFixed(1));
    const k = HAND_PX / 24;
    this.hand.setAttribute(
      'transform',
      `translate(${(hx - HAND_TIP.x * k).toFixed(1)} ${(hy - HAND_TIP.y * k).toFixed(1)}) scale(${k.toFixed(3)})`,
    );
    this.text.style.opacity = textAlpha.toFixed(3);
    this.text.style.transform = `translate(${(sx + 30).toFixed(1)}px, ${(sy + 34).toFixed(1)}px)`;
  }
}

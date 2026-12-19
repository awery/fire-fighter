import type { FlyerKind } from '../aircraft/flyer.ts';

/** How a mission went, for the screen that says so. */
export interface Result {
  /** Out of three. */
  stars: number;
  /** The mission failed: the village or the aircraft was lost. */
  failed: boolean;
  title: string;
  text: string;
  stats: [value: string, label: string][];
  /** The best yet with this aircraft. */
  best: boolean;
}

type Screen = 'title' | 'pause' | 'results';

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

/**
 * The screens before, between and after the flying: the title, with the mission and the
 * choice of aircraft; the pause; and the results. What the player asks for there is passed
 * on through the `on...` callbacks.
 */
export class Menu {
  onPick: (kind: FlyerKind) => void = () => {};
  onStart: () => void = () => {};
  onResume: () => void = () => {};
  onQuit: () => void = () => {};
  onAgain: () => void = () => {};

  private readonly root = el('menu');
  private readonly screens: Record<Screen, HTMLElement> = { title: el('title'), pause: el('pause'), results: el('results') };
  /** The button that goes on from each screen. */
  private readonly buttons: Record<Screen, HTMLElement> = { title: el('start'), pause: el('resume'), results: el('again') };
  private readonly controls = el('controls');
  private screen: Screen | null = 'title';

  constructor() {
    el('crafts').addEventListener('click', (e) => {
      const card = (e.target as HTMLElement).closest<HTMLElement>('.craft');
      if (card) this.onPick(card.dataset.craft === 'heli' ? 'heli' : 'plane');
    });
    el('start').addEventListener('click', () => this.onStart());
    el('resume').addEventListener('click', () => this.onResume());
    el('quit').addEventListener('click', () => this.onQuit());
    el('again').addEventListener('click', () => this.onAgain());
  }

  private show(screen: Screen): void {
    this.screen = screen;
    this.root.dataset.screen = screen;
    for (const [name, element] of Object.entries(this.screens)) element.hidden = name !== screen;
    this.controls.hidden = screen === 'results';
    this.root.hidden = false;
    // On a small window the screen is longer than the window: it opens at its top, not at its button.
    this.buttons[screen].focus({ preventScroll: true });
  }

  showTitle(): void {
    this.show('title');
  }

  showPause(): void {
    this.show('pause');
  }

  showResults(result: Result): void {
    el('r-title').textContent = result.title;
    el('r-text').textContent = result.text;
    const stars = el('r-stars');
    stars.setAttribute('aria-label', `${result.stars} of 3 stars`);
    [...stars.children].forEach((star, i) => star.classList.toggle('won', i < result.stars));
    el('r-stats').replaceChildren(
      ...result.stats.map(([value, label]) => {
        const box = document.createElement('div');
        const b = document.createElement('b');
        b.textContent = value;
        const span = document.createElement('span');
        span.textContent = label;
        box.append(b, span);
        return box;
      }),
    );
    el('r-best').hidden = !result.best;
    this.screens.results.classList.toggle('bad', result.failed);
    this.show('results');
  }

  /** Back to the flying. */
  hide(): void {
    this.screen = null;
    this.root.hidden = true;
  }

  /** Do what the button that goes on from this screen does. */
  confirm(): void {
    if (this.screen) this.buttons[this.screen].click();
  }

  /** Mark an aircraft as the one chosen, and list its controls. */
  pick(kind: FlyerKind): void {
    this.root.querySelectorAll<HTMLElement>('.craft').forEach((card) => {
      card.setAttribute('aria-checked', String(card.dataset.craft === kind));
    });
    this.root.querySelectorAll<HTMLElement>('[data-for]').forEach((element) => (element.hidden = element.dataset.for !== kind));
  }

  /** Fill in an aircraft's card: how much water it carries, its picture, and the best mission flown with it, if any. */
  describe(kind: FlyerKind, litres: number, picture: string, best: string): void {
    const one = <T extends HTMLElement>(what: string) => this.root.querySelector<T>(`[data-${what}="${kind}"]`);
    const capacity = one('capacity');
    if (capacity) capacity.textContent = `${litres.toLocaleString('en-US')} L`;
    const portrait = one<HTMLImageElement>('portrait');
    if (portrait) portrait.src = picture;
    const record = one('best');
    if (record) {
      record.textContent = best;
      record.hidden = best === '';
    }
  }

  /** What the briefing says about how the mission is lost, and how long it lasts. */
  setGoals(housesToFail: number, seconds: number): void {
    el('g-houses').textContent = String(housesToFail);
    el('g-time').textContent = `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
  }
}

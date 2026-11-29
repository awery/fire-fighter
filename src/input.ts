export interface Controls {
  /** +1 pulls the nose up, -1 pushes it down. */
  pitch: number;
  /** +1 rolls right. */
  roll: number;
  /** +1 swings the nose right. */
  yaw: number;
  /** +1 opens the throttle, -1 closes it. */
  throttle: number;
  drop: boolean;
}

const GAME_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'KeyQ',
  'KeyE',
  'KeyR',
  'KeyF',
]);

/**
 * Keyboard and gamepad. Keys are read by physical position (event.code), so the
 * left-hand cluster sits in the same place on QWERTY and AZERTY keyboards.
 */
export class Input {
  invertPitch = false;
  private readonly down = new Set<string>();
  private readonly pressed = new Set<string>();

  constructor() {
    window.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (GAME_KEYS.has(e.code)) e.preventDefault();
      if (!e.repeat) this.pressed.add(e.code);
      this.down.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.down.delete(e.code));
    window.addEventListener('blur', () => this.down.clear());
    try {
      this.invertPitch = localStorage.getItem('invertPitch') === '1';
    } catch {
      // Storage unavailable: keep the default.
    }
  }

  /** True once per key press. */
  wasPressed(code: string): boolean {
    return this.pressed.has(code);
  }

  endFrame(): void {
    this.pressed.clear();
  }

  toggleInvert(): void {
    this.invertPitch = !this.invertPitch;
    try {
      localStorage.setItem('invertPitch', this.invertPitch ? '1' : '0');
    } catch {
      // Not persisted; still applies for this session.
    }
  }

  /** `allowInvert` false ignores the player's pitch swap (used by the helicopter, where Up always means forward). */
  read(allowInvert = true): Controls {
    const k = this.down;
    const axis = (pos: boolean, neg: boolean) => (pos ? 1 : 0) - (neg ? 1 : 0);
    // Default is stick-style: Down / S pulls the nose up.
    let pitch = axis(k.has('ArrowDown') || k.has('KeyS'), k.has('ArrowUp') || k.has('KeyW'));
    if (this.invertPitch && allowInvert) pitch = -pitch;
    let roll = axis(k.has('ArrowRight') || k.has('KeyD'), k.has('ArrowLeft') || k.has('KeyA'));
    let yaw = axis(k.has('KeyE'), k.has('KeyQ'));
    let throttle = axis(k.has('KeyR') || k.has('ShiftLeft'), k.has('KeyF'));
    let drop = k.has('Space');

    const pad = navigator.getGamepads?.().find((p) => p && p.connected);
    if (pad) {
      const dead = (v: number) => (Math.abs(v) < 0.12 ? 0 : v);
      const px = dead(pad.axes[0] ?? 0);
      const py = dead(pad.axes[1] ?? 0);
      if (px !== 0) roll = px;
      if (py !== 0) pitch = py; // stick back = nose up
      const rx = dead(pad.axes[2] ?? 0);
      if (rx !== 0) yaw = rx;
      const up = pad.buttons[7]?.value ?? 0;
      const dn = pad.buttons[6]?.value ?? 0;
      if (up > 0.1 || dn > 0.1) throttle = up - dn;
      if (pad.buttons[0]?.pressed) drop = true;
    }
    return { pitch, roll, yaw, throttle, drop };
  }
}

const DEFAULT_LABELS: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Space: 'Space',
};

/** Fill every `<kbd data-code="KeyW">` with the letter printed on that key for the player's keyboard layout. */
export async function labelKeys(root: ParentNode): Promise<void> {
  let layout: Map<string, string> | undefined;
  try {
    const kb = (navigator as unknown as { keyboard?: { getLayoutMap(): Promise<Map<string, string>> } }).keyboard;
    layout = await kb?.getLayoutMap();
  } catch {
    layout = undefined;
  }
  root.querySelectorAll<HTMLElement>('kbd[data-code]').forEach((el) => {
    const code = el.dataset.code ?? '';
    const fallback = DEFAULT_LABELS[code] ?? code.replace(/^Key/, '');
    const fromLayout = layout?.get(code);
    el.textContent = DEFAULT_LABELS[code] ?? (fromLayout ? fromLayout.toUpperCase() : fallback);
  });
}

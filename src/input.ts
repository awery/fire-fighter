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

/** A side to see the aircraft from, other than from behind. */
export type Look = 'left' | 'front' | 'right';

/** A look key let go sooner than this, in milliseconds, was a tap: the view stays. Held longer, it was a glance. */
const TAP = 300;

/** The look keys, by position: the three under the left hand's home row. */
const LOOK_KEYS: Record<string, Look | undefined> = { KeyZ: 'left', KeyX: 'front', KeyC: 'right' };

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
  /** The gamepad buttons that were down at the end of the last frame. */
  private readonly padDown = new Set<number>();
  /** The look asked for now and when that began, the one held on the gamepad, and the view a tap has left on. */
  private lookHeld: Look | null = null;
  private lookSince = 0;
  private padLook: Look | null = null;
  private lookKept: Look | null = null;

  constructor() {
    window.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (GAME_KEYS.has(e.code)) e.preventDefault();
      if (!e.repeat) this.pressed.add(e.code);
      this.down.add(e.code);
      const look = LOOK_KEYS[e.code];
      if (look && !e.repeat) this.lookPress(look);
    });
    window.addEventListener('keyup', (e) => {
      this.down.delete(e.code);
      if (this.lookHeld && LOOK_KEYS[e.code] === this.lookHeld) this.lookRelease();
    });
    window.addEventListener('blur', () => {
      this.down.clear();
      this.lookHeld = null;
    });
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

  /** True once per press of a gamepad button, numbered as in the standard layout. */
  padPressed(button: number): boolean {
    return !this.padDown.has(button) && (this.pad()?.buttons[button]?.pressed ?? false);
  }

  endFrame(): void {
    this.pressed.clear();
    this.padDown.clear();
    this.pad()?.buttons.forEach((button, i) => {
      if (button.pressed) this.padDown.add(i);
    });
  }

  private pad(): Gamepad | null | undefined {
    return navigator.getGamepads?.().find((p) => p && p.connected);
  }

  toggleInvert(): void {
    this.invertPitch = !this.invertPitch;
    try {
      localStorage.setItem('invertPitch', this.invertPitch ? '1' : '0');
    } catch {
      // Not persisted; still applies for this session.
    }
  }

  /**
   * Which side the player wants to see the aircraft from, or null for the usual view from behind.
   * Holding a look key, or the D-pad, shows that view until it is let go. A tap leaves the view on,
   * and a second tap, or D-pad down, goes back.
   */
  look(): Look | null {
    // The keyboard reports its own presses; the gamepad has to be asked.
    const pad = this.pad();
    const on = (button: number) => pad?.buttons[button]?.pressed ?? false;
    const held: Look | null = on(14) ? 'left' : on(12) ? 'front' : on(15) ? 'right' : null;
    if (held !== this.padLook) {
      if (held) this.lookPress(held);
      else if (this.lookHeld === this.padLook) this.lookRelease();
      this.padLook = held;
    }
    if (on(13)) this.lookKept = null;
    return this.lookHeld ?? this.lookKept;
  }

  private lookPress(look: Look): void {
    this.lookHeld = look;
    this.lookSince = performance.now();
  }

  private lookRelease(): void {
    if (this.lookHeld && performance.now() - this.lookSince < TAP) {
      this.lookKept = this.lookKept === this.lookHeld ? null : this.lookHeld;
    }
    this.lookHeld = null;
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

    const pad = this.pad();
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

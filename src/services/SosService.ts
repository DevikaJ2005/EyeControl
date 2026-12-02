/**
 * SosService
 * Deterministic SOS broadcast loop & truthful external dialer handoff helpers.
 * Never claims an external telephone/message handoff was delivered without confirmation.
 */

export type ExternalHandoffStatus =
  | 'not_attempted'
  | 'handoff_requested_unconfirmed'
  | 'handoff_failed';

export interface ExternalHandoffResult {
  status: ExternalHandoffStatus;
  confirmedDelivery: false;
  message: string;
}

export function requestExternalDialerHandoff(
  phone: string,
  opener?: (url: string, target: string) => unknown
): ExternalHandoffResult {
  const trimmed = (phone || '').trim();
  if (!trimmed) {
    return {
      status: 'not_attempted',
      confirmedDelivery: false,
      message: 'No external phone number configured; local audio/speech alert only.',
    };
  }

  const openFn = opener ?? (typeof window !== 'undefined' ? window.open.bind(window) : undefined);
  if (!openFn) {
    return {
      status: 'handoff_failed',
      confirmedDelivery: false,
      message: 'External dialer unavailable in current environment.',
    };
  }

  try {
    const opened = openFn(`tel:${trimmed}`, '_blank');
    if (opened === null) {
      return {
        status: 'handoff_failed',
        confirmedDelivery: false,
        message: 'Browser blocked external dialer handoff. Local alert remains active.',
      };
    }
    return {
      status: 'handoff_requested_unconfirmed',
      confirmedDelivery: false,
      message: 'Device dialer handoff requested; delivery is NOT confirmed automatically.',
    };
  } catch {
    return {
      status: 'handoff_failed',
      confirmedDelivery: false,
      message: 'External dialer handoff failed or blocked.',
    };
  }
}

export class SosBroadcastLoop {
  private active: boolean = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly repeatDelayMs: number;

  constructor(repeatDelayMs: number = 5000) {
    this.repeatDelayMs = repeatDelayMs;
  }

  public isActive(): boolean {
    return this.active;
  }

  public start(playChime: () => void, speak: (onEnd: () => void) => void): void {
    this.stop();
    this.active = true;
    const runCycle = () => {
      if (!this.active) return;
      playChime();
      speak(() => {
        if (!this.active) return;
        this.timer = setTimeout(() => {
          runCycle();
        }, this.repeatDelayMs);
      });
    };
    runCycle();
  }

  public stop(): void {
    this.active = false;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}

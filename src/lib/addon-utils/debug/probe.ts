/**
 * 計測用の口（プローブ）。機能の側は、計測のことを知らずに値を流すだけにして、計測コマンドから切り離せるようにします。
 *
 * - 機能の側：`if (probe.active) probe.emit({...})`。聞いている計測がなければ何もしない（値も作らない）。
 * - 計測の側：`probe.subscribe((sample) => ...)` で受け取る。計測のモジュールを外しても、機能は変わらない。
 *
 * 依存の向きは「計測 → 機能」だけにする（機能から計測のモジュールを import しない）。
 */
export interface Probe<T> {
  /** 聞いている計測があるか。値を作る前に確かめる */
  readonly active: boolean;
  /** 値を流す（聞いている計測にだけ届く。計測の側の例外は機能に影響させない） */
  emit(sample: T): void;
  /** 値を受け取る。戻り値を呼ぶと受け取りをやめる */
  subscribe(listener: (sample: T) => void): () => void;
}

export function createProbe<T>(): Probe<T> {
  const listeners = new Set<(sample: T) => void>();
  return {
    get active() {
      return listeners.size > 0;
    },
    emit(sample: T) {
      for (const listener of listeners) {
        try {
          listener(sample);
        } catch {
          // 計測の失敗で機能を止めない
        }
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

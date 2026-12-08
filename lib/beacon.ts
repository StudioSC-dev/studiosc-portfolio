/** Counts one outcome. Fire and forget: nothing waits on it, nothing reads it back. */
export function count(name: string): void {
  navigator.sendBeacon?.("/api/count", name);
}

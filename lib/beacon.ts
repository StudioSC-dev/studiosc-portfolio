/** Counts one outcome. Fire and forget: nothing waits on it, nothing reads it back. */
export function count(name: string): void {
  try {
    if (!navigator.sendBeacon("/api/count", name)) {
      void fetch("/api/count", {
        method: "POST",
        body: name,
        keepalive: true,
      }).catch(() => {});
    }
  } catch {
    // A blocked beacon is a missed count, never an error on the page.
  }
}

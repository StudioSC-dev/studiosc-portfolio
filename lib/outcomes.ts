import { Redis } from "@upstash/redis";
import { RANGE_CATEGORIES } from "../content/range";

/**
 * Outcome counters: monthly totals kept in the Upstash database the contact
 * limiter already uses. A counter is a name and a UTC month; nothing about a
 * visitor is stored (no IP, user agent or id).
 */

export const PEOPLE_IDS = ["seth", "christine"] as const;
export const PLACES = ["page", "home"] as const;
export const DEPTHS = [2, 3, 4, 5, 6, 7] as const;

/** The only name the server alone may count. The public route never takes it. */
export const CONTACT_SENT = "contact-sent";

/** Every name a browser may send. */
export function publicNames(
  categoryIds: readonly string[] = RANGE_CATEGORIES.map((c) => c.id)
): string[] {
  return [
    ...PEOPLE_IDS.flatMap((person) =>
      PLACES.flatMap((place) => [
        `cv-${person}-${place}`,
        `email-${person}-${place}`,
      ])
    ),
    "home-view",
    ...categoryIds.map((id) => `tab-${id}`),
    ...DEPTHS.map((n) => `depth-${n}`),
    "reach-two-of-us",
  ];
}

const PUBLIC = new Set(publicNames());

export const isPublicName = (name: string): boolean => PUBLIC.has(name);

/** The UTC month of a time, as YYYY-MM. */
export const monthOf = (time: number): string =>
  new Date(time).toISOString().slice(0, 7);

export const counterKey = (name: string, month: string): string =>
  `outcome:${name}:${month}`;

/** What a store does for the counters: add one to a key. */
export interface CounterStore {
  incr(key: string): Promise<unknown>;
}

const memory = new Map<string, number>();

/** The in-memory store's totals, for tests. */
export const memoryCounts = (): Record<string, number> =>
  Object.fromEntries(memory);

export const resetMemoryCounts = (): void => memory.clear();

const memoryStore: CounterStore = {
  incr: async (key) => {
    memory.set(key, (memory.get(key) ?? 0) + 1);
  },
};

let upstash: { url: string; token: string; store: CounterStore } | undefined;

/** The Upstash adapter: one INCR, no retry, a short timeout. */
function upstashStore(url: string, token: string): CounterStore {
  if (upstash?.url !== url || upstash.token !== token) {
    const redis = new Redis({
      url,
      token,
      retry: false,
      enableAutoPipelining: false,
      signal: () => AbortSignal.timeout(2000),
    });
    upstash = { url, token, store: { incr: (key) => redis.incr(key) } };
  }
  return upstash.store;
}

/**
 * The store for this environment, read at call time. The in-memory store is
 * for tests and is refused in production. Without Upstash (preview, local)
 * there is no store, and nothing is written.
 */
export function selectStore(
  env: Record<string, string | undefined> = process.env
): CounterStore | null {
  if (env.OUTCOMES_STORE === "memory" && env.VERCEL_ENV !== "production") {
    return memoryStore;
  }
  const url = env.UPSTASH_REDIS_REST_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? upstashStore(url, token) : null;
}

/**
 * Adds one to a name's counter for the current UTC month. Resolves false and
 * writes nothing without a store; throws when the store does.
 */
export async function increment(name: string): Promise<boolean> {
  const store = selectStore();
  if (!store) return false;
  await store.incr(counterKey(name, monthOf(Date.now())));
  return true;
}

/** `contact-sent`, for the contact route: never throws, so a send never fails on it. */
export async function countContactSent(): Promise<void> {
  try {
    await increment(CONTACT_SENT);
  } catch {
    // A counter error never changes the send's response.
  }
}

/** Per-IP limit: 30 a minute, in memory. The IP is never stored anywhere else. */
export const IP_LIMIT = 30;
export const IP_WINDOW_MS = 60 * 1000;
/** Per-instance cap on store writes: 600 an hour. */
export const WRITE_CAP = 600;
export const CAP_WINDOW_MS = 60 * 60 * 1000;

const ips = new Map<string, { count: number; resetAt: number }>();
let cap = { count: 0, resetAt: 0 };

/** Takes one of this IP's requests for the minute; false when it is used up. */
export function takeIp(ip: string, now: number): boolean {
  if (ips.size > 5000) {
    for (const [key, entry] of ips) if (now >= entry.resetAt) ips.delete(key);
  }
  const entry = ips.get(ip);
  if (!entry || now >= entry.resetAt) {
    // Past the table's size the IP limit stands aside; the hourly cap still holds.
    if (ips.size <= 5000)
      ips.set(ip, { count: 1, resetAt: now + IP_WINDOW_MS });
    return true;
  }
  entry.count += 1;
  return entry.count <= IP_LIMIT;
}

/** Takes one of this instance's writes for the hour; false when it is used up. */
export function takeWrite(now: number): boolean {
  if (now >= cap.resetAt) cap = { count: 0, resetAt: now + CAP_WINDOW_MS };
  if (cap.count >= WRITE_CAP) return false;
  cap.count += 1;
  return true;
}

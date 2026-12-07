import { increment, isPublicName, takeIp, takeWrite } from "@/lib/outcomes";

const status = (code: number) => new Response(null, { status: code });

/**
 * POST only, with a public counter name as the whole body. In order, before
 * any store call: the name must be allowed, then the per-IP limit, then the
 * per-instance hourly cap. A store error answers 204 like a success, so a
 * beacon never has anything to retry.
 */
export async function POST(request: Request) {
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > 64) return status(400);
  const name = await request.text();
  if (!isPublicName(name)) return status(400);

  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
  const now = Date.now();
  if (!takeIp(ip, now)) return status(429);
  if (!takeWrite(now)) return status(429);

  try {
    await increment(name);
  } catch {
    // Dropped on purpose: no retry, and nothing for the visitor to see.
  }
  return status(204);
}

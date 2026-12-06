import { createHmac, timingSafeEqual } from "node:crypto";

const DEFAULT_TOLERANCE_MS = 5 * 60_000;

/** Assinatura no formato "sha256=<hex>" sobre "<timestamp>.<corpo>". */
export function sign(secret: string, timestamp: string, body: string): string {
  const digest = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return `sha256=${digest}`;
}

/**
 * Valida a assinatura e rejeita timestamps fora da janela de tolerancia
 * (protecao contra replay). O timestamp e em segundos desde a epoca.
 */
export function verify(
  secret: string,
  timestamp: string,
  body: string,
  signature: string,
  now: number = Date.now(),
  toleranceMs: number = DEFAULT_TOLERANCE_MS,
): boolean {
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return false;
  if (Math.abs(now - ts * 1000) > toleranceMs) return false;

  const expected = Buffer.from(sign(secret, timestamp, body));
  const received = Buffer.from(signature);
  if (expected.length !== received.length) return false;
  return timingSafeEqual(expected, received);
}

import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export const TABLET_COOKIE = "kanton_kiosk";
export const TABLET_MAX_AGE = 30 * 24 * 60 * 60;

function secret() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("Server secret is missing.");
  return key;
}

function equal(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function pinDigest(pin: string, salt: string) {
  const peppered = createHmac("sha256", secret()).update("tablet-pin:" + pin).digest();
  return scryptSync(peppered, salt, 32).toString("hex");
}

export function hashTabletPin(pin: string) {
  const salt = randomBytes(16).toString("hex");
  return "scrypt-v1:" + salt + ":" + pinDigest(pin, salt);
}

export function verifyTabletPin(pin: string, stored: string) {
  if (!pin || pin.length > 128 || !stored) return false;
  if (!stored.startsWith("scrypt-v1:")) return equal(pin, stored); // Existing PIN until owner resets it.
  const [, salt, digest] = stored.split(":");
  return /^[0-9a-f]{32}$/.test(salt ?? "") && /^[0-9a-f]{64}$/.test(digest ?? "") &&
    equal(pinDigest(pin, salt), digest);
}

function signature(expiry: string, stored: string) {
  return createHmac("sha256", secret()).update("tablet-session-v1:" + expiry + ":" + stored).digest("hex");
}

export function newTabletSession(stored: string) {
  const expiry = String(Math.floor(Date.now() / 1000) + TABLET_MAX_AGE);
  return expiry + "." + signature(expiry, stored);
}

export function validTabletSession(token: string | undefined, stored: string) {
  if (!token || !stored) return false;
  const [expiry, sig, extra] = token.split(".");
  if (extra !== undefined || !/^\d{10,12}$/.test(expiry ?? "") || !/^[0-9a-f]{64}$/.test(sig ?? "")) return false;
  const now = Math.floor(Date.now() / 1000);
  if (Number(expiry) <= now || Number(expiry) > now + TABLET_MAX_AGE) return false;
  return equal(sig, signature(expiry, stored));
}

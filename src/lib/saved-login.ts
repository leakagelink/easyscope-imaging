import { isNativePlatform } from "@/lib/platform";
import { loginToEmail } from "@/lib/login-id";

/** Encrypted on-device storage from SavedLoginPlugin.java. Browsers use their own password manager. */
type SavedLoginBridge = {
  read(): string;
  write(value: string): boolean;
  clear(): void;
};

export type SavedLogin = { email: string; password: string };

function bridge(): SavedLoginBridge | null {
  if (!isNativePlatform()) return null;
  return (window as Window & { HanScopeSavedLogin?: SavedLoginBridge }).HanScopeSavedLogin ?? null;
}

export function canSaveLogin(): boolean {
  return bridge() !== null;
}

export function readSavedLogin(): SavedLogin | null {
  try {
    const raw = bridge()?.read();
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<SavedLogin>;
    if (typeof value.email !== "string" || typeof value.password !== "string") return null;
    return value.email && value.password ? { email: value.email, password: value.password } : null;
  } catch {
    return null;
  }
}

export function saveLogin(login: SavedLogin): boolean {
  try {
    return !!bridge()?.write(JSON.stringify(login));
  } catch {
    return false;
  }
}

export function clearSavedLogin(): void {
  try {
    bridge()?.clear();
  } catch {
    /* Nothing more to do; the next successful sign-in overwrites it. */
  }
}

export function sameEmail(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Keeps the saved login working after the same account changes its password. */
export function updateSavedPassword(email: string | null | undefined, password: string): void {
  const saved = readSavedLogin();
  if (!saved || !email || !sameEmail(loginToEmail(saved.email), email)) return;
  if (!saveLogin({ email: saved.email, password })) clearSavedLogin();
}

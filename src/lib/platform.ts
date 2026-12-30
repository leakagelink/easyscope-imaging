/**
 * True only inside the Capacitor Android shell. The native runtime injects
 * `window.Capacitor` before app script runs. The web build never imports a
 * Capacitor package unless this returns true.
 */
export function isNativePlatform(): boolean {
  if (typeof window === "undefined") return false;
  const cap = (
    window as Window & {
      Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string };
    }
  ).Capacitor;
  return !!cap?.isNativePlatform?.() && cap.getPlatform?.() === "android";
}

export const NATIVE_AUTH_CALLBACK = "easyscope://auth/callback";

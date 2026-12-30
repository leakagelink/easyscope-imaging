import { supabase } from "@/integrations/supabase/client";
import { NATIVE_AUTH_CALLBACK, isNativePlatform } from "@/lib/platform";

/** Splash, status bar, and the easyscope://auth/callback deep link. No-op on the web. */
export function startNativeShell(): () => void {
  if (!isNativePlatform()) return () => {};
  let removeUrl: (() => Promise<void>) | undefined;
  let cancelled = false;

  void (async () => {
    const [{ StatusBar, Style }, { SplashScreen }, { App }] = await Promise.all([
      import("@capacitor/status-bar"),
      import("@capacitor/splash-screen"),
      import("@capacitor/app"),
    ]);
    if (cancelled) return;

    document.documentElement.classList.add("native-app");
    await StatusBar.setOverlaysWebView({ overlay: false });
    await StatusBar.setBackgroundColor({ color: "#f6f7fb" });
    await StatusBar.setStyle({ style: Style.Dark });

    const handleUrl = (url: string) => {
      void completeAuthCallback(url);
    };
    const opened = await App.addListener("appUrlOpen", ({ url }) => handleUrl(url));
    if (cancelled) {
      await opened.remove();
      return;
    }
    removeUrl = () => opened.remove();

    const launch = await App.getLaunchUrl();
    if (launch?.url) handleUrl(launch.url);

    await SplashScreen.hide();
  })().catch(() => {
    /* Native chrome is optional; the web UI still loads. */
  });

  return () => {
    cancelled = true;
    void removeUrl?.();
  };
}

export async function completeAuthCallback(url: string): Promise<boolean> {
  if (!url.startsWith("easyscope://")) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.hostname !== "auth" || !parsed.pathname.startsWith("/callback")) return false;

  const hash = new URLSearchParams(parsed.hash.replace(/^#/, ""));
  const code = parsed.searchParams.get("code") ?? hash.get("code");
  const accessToken = hash.get("access_token") ?? parsed.searchParams.get("access_token");
  const refreshToken = hash.get("refresh_token") ?? parsed.searchParams.get("refresh_token");

  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) throw error;
    return true;
  }
  if (accessToken && refreshToken) {
    const { error } = await supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
    if (error) throw error;
    return true;
  }
  return false;
}

export function authRedirectUrl(): string {
  if (isNativePlatform()) return NATIVE_AUTH_CALLBACK;
  return `${window.location.origin}/auth`;
}

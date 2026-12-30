import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { DEFAULT_SETTINGS, loginToEmail, useAppSettings } from "@/lib/admin";
import { toast } from "sonner";
import { ShieldCheck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { canSaveLogin, clearSavedLogin, readSavedLogin, sameEmail, saveLogin, type SavedLogin } from "@/lib/saved-login";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const Route = createFileRoute("/auth")({
  head: () => ({
    meta: [
      { title: "Sign in — HanScope" },
      { name: "description", content: "Sign in to your HanScope clinical imaging and reporting workspace." },
      { property: "og:title", content: "Sign in — HanScope" },
      { property: "og:description", content: "Secure doctor sign-in for HanScope." },
    ],
  }),
  component: AuthPage,
});

function AuthPage() {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [canSave, setCanSave] = useState(false);
  const [remember, setRemember] = useState(false);
  const saved = useRef<SavedLogin | null>(null);
  const supportEmail = useAppSettings().data?.support_email || DEFAULT_SETTINGS.support_email;

  useEffect(() => {
    setCanSave(canSaveLogin());
    const login = readSavedLogin();
    if (!login) return;
    saved.current = login;
    setEmail(login.email);
    setPassword(login.password);
    setRemember(true);
  }, []);

  function changeEmail(next: string) {
    setEmail(next);
    // A saved password belongs to one account, so drop it when another email is typed.
    const login = saved.current;
    if (login && password === login.password && !sameEmail(next, login.email)) setPassword("");
  }

  function changeRemember(next: boolean) {
    setRemember(next);
    if (!next) {
      clearSavedLogin();
      saved.current = null;
    }
  }

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => data.session && navigate({ to: "/dashboard" }));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => s && navigate({ to: "/dashboard" }));
    return () => data.subscription.unsubscribe();
  }, [navigate]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const address = email.trim();
      const { error } = await supabase.auth.signInWithPassword({ email: loginToEmail(address), password });
      if (error) {
        if (error.code === "user_banned" || /banned/i.test(error.message)) {
          throw new Error("This account has been blocked. Please contact your HanScope representative.");
        }
        const login = saved.current;
        const rejected = error.code === "invalid_credentials" || /invalid login credentials/i.test(error.message);
        if (rejected && login && login.password === password && sameEmail(login.email, address)) {
          clearSavedLogin();
          saved.current = null;
          setPassword("");
          throw new Error("Your saved password no longer works. Please enter your current password.");
        }
        throw error;
      }
      if (canSave) {
        if (!remember) clearSavedLogin();
        else if (!saveLogin({ email: address, password })) {
          clearSavedLogin();
          toast.error("Signed in, but the password could not be saved on this device.");
        }
      }
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 py-10">
      <div className="w-full max-w-sm">
        <Logo tagline className="mb-8 justify-center" />
        <div className="rounded-2xl border bg-card p-6 shadow-card">
          <h1 className="text-xl font-semibold">Doctor sign in</h1>
          <p className="mt-1 text-sm text-muted-foreground">Access your patients, reports and clinical images.</p>
          <form onSubmit={submit} className="mt-6 grid gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor="email">Email or Login ID</Label>
              <Input id="email" name="email" type="text" inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} required value={email} onChange={(e) => changeEmail(e.target.value)} className="h-11" autoComplete="username" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="pw">Password</Label>
              <Input id="pw" name="password" type="password" required value={password} onChange={(e) => setPassword(e.target.value)} className="h-11" autoComplete="current-password" />
            </div>
            {canSave && (
              <div className="flex items-center gap-2.5 py-1">
                <Checkbox id="save-login" aria-label="Save password on this device" className="h-5 w-5" checked={remember} onCheckedChange={(v) => changeRemember(v === true)} />
                <Label htmlFor="save-login" className="cursor-pointer font-normal">Save password on this device</Label>
              </div>
            )}
            <Button type="submit" className="h-11" disabled={busy}>{busy ? "Please wait…" : "Sign in"}</Button>
          </form>
          <p className="mt-5 text-center text-sm text-muted-foreground">Don’t have login credentials yet? Please contact your HanScope representative to get access.</p>
          <p className="mt-3 border-t pt-3 text-center text-sm text-muted-foreground">
            Forgot your login credentials or password? Please email your invoice or your name and details to{" "}
            <a href={`mailto:${supportEmail}?subject=HanScope%20login%20help`} className="font-medium text-brand-strong underline underline-offset-2">{supportEmail}</a>{" "}
            to get them back.
          </p>
        </div>
        <p className="mt-6 flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
          <ShieldCheck className="h-3.5 w-3.5" /> Your patient data is private to your account.
        </p>
      </div>
    </div>
  );
}

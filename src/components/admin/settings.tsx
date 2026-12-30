import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { DEFAULT_SETTINGS, emailToLogin, loginError, loginToEmail, saveAppSettings, updateOwnLogin, useAdminAudit, useAppSettings } from "@/lib/admin";
import { clearSavedLogin, readSavedLogin, saveLogin } from "@/lib/saved-login";
import { PageHeader } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, Field, ListState, PasswordField, TextField, useAction } from "./shared";

export function SettingsSection() {
  const qc = useQueryClient();
  const { data } = useAppSettings();
  const audit = useAdminAudit();
  const [s, setS] = useState(DEFAULT_SETTINGS);
  const [min, setMin] = useState("6");
  const { busy, run } = useAction();
  useEffect(() => {
    if (!data) return;
    setS(data);
    setMin(String(data.min_password_length));
  }, [data]);

  function save() {
    const n = Number(min);
    if (!Number.isInteger(n) || n < 4 || n > 64) { toast.error("Minimum password length must be between 4 and 64."); return; }
    if (!s.support_email.includes("@") || loginError(s.support_email)) { toast.error("Enter a valid support email."); return; }
    void run(async () => {
      await saveAppSettings({
        announcement: s.announcement.trim(), announcement_enabled: s.announcement_enabled,
        support_email: s.support_email.trim(), min_password_length: n,
      });
      await qc.invalidateQueries({ queryKey: ["app-settings"] });
    }, "Settings saved");
  }

  return (
    <div>
      <PageHeader title="App Settings" subtitle="These apply to everyone using HanScope." />
      <div className="grid gap-5">
        <Card title="General">
          <form className="grid max-w-xl gap-4" onSubmit={(e) => { e.preventDefault(); save(); }}>
            <Field label="Announcement" hint="Shown on every user's home screen.">
              {(id) => <Textarea id={id} rows={3} value={s.announcement} onChange={(e) => setS({ ...s, announcement: e.target.value })} />}
            </Field>
            <div className="flex items-center gap-3">
              <Switch id="announce-on" checked={s.announcement_enabled} onCheckedChange={(v) => setS({ ...s, announcement_enabled: v })} />
              <Label htmlFor="announce-on">Show announcement</Label>
            </div>
            <TextField label="Support Email" type="email" value={s.support_email} onChange={(v) => setS({ ...s, support_email: v })} hint="Shown on the sign-in screen for forgotten logins." />
            <TextField label="Minimum Password Length" inputMode="numeric" value={min} onChange={setMin} hint="Applies to passwords set from the admin panel (4–64)." />
            <Button type="submit" className="h-11 justify-self-start" disabled={busy || !data}>{busy ? "Saving…" : "Save Settings"}</Button>
          </form>
        </Card>
        <Card title="Admin Activity">
          {!audit.data?.length ? <ListState loading={audit.isLoading} error={audit.error} empty="No activity yet." /> : (
            <ul className="max-h-[480px] divide-y overflow-y-auto">
              {audit.data.map((a) => (
                <li key={a.id} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2.5 text-sm">
                  <span className="min-w-0 break-words"><span className="font-medium">{a.action}</span>{a.target && <span className="text-muted-foreground"> · {emailToLogin(a.target)}</span>}</span>
                  <span className="text-xs text-muted-foreground">{emailToLogin(a.admin_email)} · {new Date(a.created_at).toLocaleString()}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

export function AccountSection({ email }: { email: string }) {
  const [current, setCurrent] = useState(emailToLogin(email));
  const [login, setLogin] = useState(emailToLogin(email));
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [proof, setProof] = useState("");
  const min = useAppSettings().data?.min_password_length ?? DEFAULT_SETTINGS.min_password_length;
  const { busy, run } = useAction();

  async function save() {
    const err = loginError(login);
    if (err) { toast.error(err); return; }
    const changedLogin = loginToEmail(login) !== loginToEmail(current);
    if (!changedLogin && !password) { toast.error("Enter a new login ID or a new password."); return; }
    if (password && password.length < min) { toast.error(`Password must be at least ${min} characters.`); return; }
    if (password !== again) { toast.error("The two new passwords are not the same."); return; }
    if (!proof) { toast.error("Enter your current password."); return; }
    const before = loginToEmail(current);
    const after = emailToLogin(loginToEmail(login));
    const ok = await run(() => updateOwnLogin(proof, login, password), "Login details updated");
    if (!ok) return;
    const saved = readSavedLogin();
    if (saved && loginToEmail(saved.email) === before && !saveLogin({ email: after, password: password || proof })) clearSavedLogin();
    setCurrent(after);
    setLogin(after);
    setPassword("");
    setAgain("");
    setProof("");
  }

  return (
    <div>
      <PageHeader title="My Account" subtitle={`Signed in as ${current}`} />
      <Card title="Change admin login ID or password">
        <form className="grid max-w-xl gap-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <TextField label="Login ID or Email" value={login} onChange={setLogin} autoComplete="username" />
          <PasswordField label="New Password" value={password} onChange={setPassword} generate={min} hint={`Leave empty to keep your current password. At least ${min} characters.`} />
          <PasswordField label="Repeat New Password" value={again} onChange={setAgain} />
          <div className="border-t pt-4">
            <PasswordField label="Current Password *" value={proof} onChange={setProof} autoComplete="current-password" hint="Needed to confirm this change." />
          </div>
          <Button type="submit" className="h-11 justify-self-start" disabled={busy}>{busy ? "Saving…" : "Update Login"}</Button>
        </form>
      </Card>
    </div>
  );
}

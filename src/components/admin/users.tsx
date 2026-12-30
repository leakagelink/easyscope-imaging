import { useState } from "react";
import { toast } from "sonner";
import { Ban, CheckCircle2, Copy, KeyRound, Pencil, ShieldCheck, ShieldOff, Trash2, UserPlus } from "lucide-react";
import {
  DEFAULT_SETTINGS, createUser, deleteUser, emailToLogin, loginError, loginToEmail, setUserAdmin, setUserBlocked,
  updateUser, useAdminUsers, useAppSettings, userLabel, type AdminUser, type UserProfile,
} from "@/lib/admin";
import { fmtDate } from "@/lib/data";
import { PageHeader } from "@/components/app-shell";
import { Confirm } from "@/components/confirm";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, Filters, FormDialog, ListState, NativeSelect, PasswordField, Pill, TextField, count, matches, useAction } from "./shared";

export type GoTo = (tab: string, user?: string) => void;

const EMPTY: UserProfile = { doctor_name: "", qualification: "", registration_number: "", clinic_name: "", phone: "", address: "" };
const profileOf = (u: AdminUser): UserProfile => ({
  doctor_name: u.doctor_name, qualification: u.qualification, registration_number: u.registration_number,
  clinic_name: u.clinic_name, phone: u.phone, address: u.address,
});

export function UsersSection({ me, go, startNew }: { me: string; go: GoTo; startNew?: boolean }) {
  const { data: users = [], isLoading, error } = useAdminUsers();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [form, setForm] = useState<{ user: AdminUser | null } | null>(startNew ? { user: null } : null);
  const [reset, setReset] = useState<AdminUser | null>(null);
  const [issued, setIssued] = useState<{ login: string; password: string } | null>(null);
  const { run } = useAction();

  const list = users.filter((u) =>
    matches(q, u.email, u.doctor_name, u.clinic_name, u.phone) &&
    (!status || (status === "admin" ? u.is_admin : status === "blocked" ? u.blocked : !u.blocked && !u.is_admin)));

  return (
    <div>
      <PageHeader title="Users" subtitle={count(users.length, "account")}
        actions={<Button className="h-11" onClick={() => setForm({ user: null })}><UserPlus className="h-4 w-4" /> Create User</Button>} />
      <Filters query={q} onQuery={setQ} placeholder="Search name, login ID, clinic or phone">
        <NativeSelect aria-label="Filter by status" className="w-full sm:w-44" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All accounts</option>
          <option value="active">Active users</option>
          <option value="blocked">Blocked</option>
          <option value="admin">Admins</option>
        </NativeSelect>
      </Filters>

      {!list.length ? <ListState loading={isLoading} error={error} empty="No users found." /> : (
        <div className="grid gap-3">
          {list.map((u) => (
            <article key={u.id} className="rounded-2xl border bg-card p-4 shadow-card">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="truncate font-semibold">{userLabel(u)}</h3>
                    {u.is_admin ? <Pill tone="accent">Admin</Pill> : u.blocked ? <Pill tone="bad">Blocked</Pill> : <Pill tone="good">Active</Pill>}
                    {u.id === me && <Pill>You</Pill>}
                  </div>
                  <p className="mt-0.5 break-all text-sm text-muted-foreground">
                    {[u.doctor_name && emailToLogin(u.email), u.clinic_name, u.phone].filter(Boolean).join(" · ")}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Created {fmtDate(u.created_at)} · Last sign-in {u.last_sign_in_at ? fmtDate(u.last_sign_in_at) : "never"}
                  </p>
                </div>
                {!u.is_admin && (
                  <div className="flex gap-1 text-sm">
                    {([["patients", u.patients, "Patients"], ["reports", u.reports, "Reports"], ["media", u.media, "Media"]] as const).map(([tab, n, label]) => (
                      <button key={tab} onClick={() => go(tab, u.id)} className="rounded-lg px-3 py-1 text-center hover:bg-muted">
                        <span className="block font-semibold text-primary">{n}</span>
                        <span className="text-xs text-muted-foreground">{label}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="mt-3 flex flex-wrap gap-2 border-t pt-3">
                {u.id === me ? (
                  <Button size="sm" variant="outline" onClick={() => go("account")}><KeyRound className="h-4 w-4" /> My Account</Button>
                ) : (
                  <>
                    <Button size="sm" variant="outline" onClick={() => setForm({ user: u })}><Pencil className="h-4 w-4" /> Edit</Button>
                    <Button size="sm" variant="outline" onClick={() => setReset(u)}><KeyRound className="h-4 w-4" /> Reset Password</Button>
                    {!u.is_admin && (u.blocked ? (
                      <Button size="sm" variant="outline" onClick={() => void run(() => setUserBlocked(u.id, false), "User unblocked")}><CheckCircle2 className="h-4 w-4" /> Unblock</Button>
                    ) : (
                      <Confirm title="Block this user?" text={`${userLabel(u)} will be signed out and cannot sign in until you unblock them. Their data is kept.`} action="Block"
                        onConfirm={() => void run(() => setUserBlocked(u.id, true), "User blocked")}
                        trigger={<Button size="sm" variant="outline"><Ban className="h-4 w-4" /> Block</Button>} />
                    ))}
                    {!u.blocked && (
                      <Confirm
                        title={u.is_admin ? "Remove admin access?" : "Give full admin access?"}
                        text={u.is_admin ? `${userLabel(u)} will become a normal user.` : `${userLabel(u)} will be able to see and change every user's data and manage all accounts.`}
                        action={u.is_admin ? "Remove access" : "Make admin"}
                        onConfirm={() => void run(() => setUserAdmin(u.id, !u.is_admin), "Role updated")}
                        trigger={<Button size="sm" variant="outline">{u.is_admin ? <ShieldOff className="h-4 w-4" /> : <ShieldCheck className="h-4 w-4" />} {u.is_admin ? "Remove Admin" : "Make Admin"}</Button>} />
                    )}
                    <Confirm title="Delete this user permanently?"
                      text={`${userLabel(u)} and all their data (${u.patients} patients, ${u.reports} reports, ${u.media} media files) will be deleted. This cannot be undone.`}
                      onConfirm={() => void run(() => deleteUser(u.id), "User deleted")}
                      trigger={<Button size="sm" variant="outline" className="text-destructive hover:text-destructive"><Trash2 className="h-4 w-4" /> Delete</Button>} />
                  </>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      {form && <UserForm user={form.user} onClose={() => setForm(null)} onIssued={setIssued} />}
      {reset && <ResetForm user={reset} onClose={() => setReset(null)} onIssued={setIssued} />}
      <IssuedDialog issued={issued} onClose={() => setIssued(null)} />
    </div>
  );
}

type Issued = (v: { login: string; password: string }) => void;

function useMinLength() {
  return useAppSettings().data?.min_password_length ?? DEFAULT_SETTINGS.min_password_length;
}

function UserForm({ user, onClose, onIssued }: { user: AdminUser | null; onClose: () => void; onIssued: Issued }) {
  const min = useMinLength();
  const [login, setLogin] = useState(emailToLogin(user?.email));
  const [password, setPassword] = useState("");
  const [role, setRole] = useState(user?.is_admin ? "admin" : "user");
  const [p, setP] = useState<UserProfile>(user ? profileOf(user) : EMPTY);
  const { busy, run } = useAction();
  const set = (k: keyof UserProfile) => (v: string) => setP((prev) => ({ ...prev, [k]: v }));

  async function submit() {
    const err = loginError(login);
    if (err) { toast.error(err); return; }
    if (!user && password.length < min) { toast.error(`Password must be at least ${min} characters.`); return; }
    const profile = Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v.trim()])) as UserProfile;
    const ok = user
      ? await run(() => updateUser(user.id, role === "admin" ? { login } : { login, profile }), "User updated")
      : await run(() => createUser(login, password, profile, role === "admin"), "User created");
    if (!ok) return;
    onClose();
    if (!user) onIssued({ login: emailToLogin(loginToEmail(login)), password });
  }

  return (
    <FormDialog open onClose={onClose} title={user ? "Edit user" : "Create user"} submit={user ? "Save Changes" : "Create User"} busy={busy} onSubmit={() => void submit()}>
      <TextField label="Login ID or Email *" value={login} onChange={setLogin} placeholder="drsharma or name@example.com" autoComplete="off" />
      {!user && (
        <>
          <PasswordField label="Password *" value={password} onChange={setPassword} generate={min} hint={`At least ${min} characters.`} />
          <Field label="Account type">
            {(id) => (
              <NativeSelect id={id} value={role} onChange={(e) => setRole(e.target.value)}>
                <option value="user">User (doctor)</option>
                <option value="admin">Admin (full access)</option>
              </NativeSelect>
            )}
          </Field>
        </>
      )}
      {role === "user" && (
        <>
          <TextField label="Doctor Name" value={p.doctor_name} onChange={set("doctor_name")} />
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField label="Qualification" value={p.qualification} onChange={set("qualification")} />
            <TextField label="Registration No." value={p.registration_number} onChange={set("registration_number")} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField label="Clinic Name" value={p.clinic_name} onChange={set("clinic_name")} />
            <TextField label="Phone" value={p.phone} onChange={set("phone")} inputMode="tel" />
          </div>
          <TextField label="Clinic Address" value={p.address} onChange={set("address")} />
        </>
      )}
    </FormDialog>
  );
}

function ResetForm({ user, onClose, onIssued }: { user: AdminUser; onClose: () => void; onIssued: Issued }) {
  const min = useMinLength();
  const [password, setPassword] = useState("");
  const { busy, run } = useAction();
  async function submit() {
    if (password.length < min) { toast.error(`Password must be at least ${min} characters.`); return; }
    if (await run(() => updateUser(user.id, { password }), "Password reset")) {
      onClose();
      onIssued({ login: emailToLogin(user.email), password });
    }
  }
  return (
    <FormDialog open onClose={onClose} title={`Reset password for ${userLabel(user)}`} submit="Reset Password" busy={busy} onSubmit={() => void submit()}>
      <PasswordField label="New Password" value={password} onChange={setPassword} generate={min} hint={`At least ${min} characters. The user will need to sign in again.`} />
    </FormDialog>
  );
}

function IssuedDialog({ issued, onClose }: { issued: { login: string; password: string } | null; onClose: () => void }) {
  async function copy() {
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(`HanScope login\nLogin ID: ${issued.login}\nPassword: ${issued.password}`);
      toast.success("Login details copied");
    } catch {
      toast.error("Could not copy. Please note the details down.");
    }
  }
  return (
    <Dialog open={!!issued} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Login details</DialogTitle>
          <DialogDescription>Share these with the user now. The password cannot be viewed again later.</DialogDescription>
        </DialogHeader>
        <dl className="grid gap-3 rounded-xl bg-muted p-4 text-sm">
          <div><dt className="text-muted-foreground">Login ID</dt><dd className="select-all break-all font-mono font-semibold">{issued?.login}</dd></div>
          <div><dt className="text-muted-foreground">Password</dt><dd className="select-all break-all font-mono font-semibold">{issued?.password}</dd></div>
        </dl>
        <DialogFooter className="gap-2">
          <Button variant="outline" className="h-11" onClick={() => void copy()}><Copy className="h-4 w-4" /> Copy</Button>
          <Button className="h-11" onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

import { useState } from "react";
import { FileText, Images, LayoutDashboard, LogOut, MoreHorizontal, Settings, ShieldCheck, Stethoscope, UserCog, UserPlus, Users } from "lucide-react";
import { emailToLogin, useAdminReports, useAdminUsers, userLabel } from "@/lib/admin";
import { fmtDate } from "@/lib/data";
import { PageHeader, useSignOut } from "@/components/app-shell";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { Card, ListState, Pill } from "./shared";
import { UsersSection, type GoTo } from "./users";
import { MediaSection, PatientsSection, ReportsSection } from "./records";
import { AccountSection, SettingsSection } from "./settings";

const NAV = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "users", label: "Users", icon: Stethoscope },
  { id: "patients", label: "Patients", icon: Users },
  { id: "reports", label: "Reports", icon: FileText },
  { id: "media", label: "Media", icon: Images },
  { id: "settings", label: "App Settings", icon: Settings },
  { id: "account", label: "My Account", icon: UserCog },
] as const;

export function AdminPanel({ me, email, tab, owner, go }: { me: string; email: string; tab: string; owner: string; go: GoTo }) {
  const signOut = useSignOut();
  const [more, setMore] = useState(false);
  const [startNew, setStartNew] = useState(false);
  const active = NAV.some((n) => n.id === tab) ? tab : "overview";
  const nav: GoTo = (t, u) => { setStartNew(false); setMore(false); go(t, u); window.scrollTo(0, 0); };
  const records = { owner, onOwner: (id: string) => go(active, id || undefined) };

  return (
    <div className="min-h-screen bg-background">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r bg-sidebar md:flex">
        <div className="flex h-16 items-center gap-2 px-4"><Logo /><Pill tone="accent">Admin</Pill></div>
        <nav className="flex-1 space-y-1 px-3 py-2">
          {NAV.map((n) => (
            <button key={n.id} onClick={() => nav(n.id)} aria-current={active === n.id ? "page" : undefined}
              className={cn("flex h-11 w-full items-center gap-3 rounded-lg px-3 text-sm font-medium transition-colors",
                active === n.id ? "bg-sidebar-accent text-sidebar-accent-foreground" : "text-sidebar-foreground hover:bg-muted")}>
              <n.icon className="h-5 w-5 shrink-0" /> {n.label}
            </button>
          ))}
        </nav>
        <div className="border-t p-3">
          <button onClick={signOut} className="flex h-10 w-full items-center gap-3 rounded-lg px-3 text-sm text-muted-foreground hover:bg-muted">
            <LogOut className="h-5 w-5" /> Sign out
          </button>
        </div>
      </aside>

      <header className="flex items-center justify-between border-b bg-card px-4 py-3 md:hidden">
        <Logo /><Pill tone="accent"><ShieldCheck className="mr-1 h-3.5 w-3.5" /> Admin</Pill>
      </header>

      <main className="pb-24 md:pb-10 md:pl-64">
        <div className="mx-auto max-w-6xl px-4 py-5 md:px-8 md:py-8">
          {active === "overview" && <Overview go={nav} onCreate={() => { go("users"); setStartNew(true); }} />}
          {active === "users" && <UsersSection me={me} go={nav} startNew={startNew} />}
          {active === "patients" && <PatientsSection {...records} />}
          {active === "reports" && <ReportsSection {...records} />}
          {active === "media" && <MediaSection {...records} />}
          {active === "settings" && <SettingsSection />}
          {active === "account" && <AccountSection email={email} />}
        </div>
      </main>

      <nav className="fixed inset-x-0 bottom-0 z-30 border-t bg-card pb-safe md:hidden">
        <div className="grid grid-cols-5">
          {NAV.slice(0, 4).map((n) => (
            <button key={n.id} onClick={() => nav(n.id)} className={cn("flex h-16 flex-col items-center justify-center gap-1 text-[11px] font-medium", active === n.id ? "text-primary" : "text-muted-foreground")}>
              <n.icon className="h-5 w-5" /> {n.label}
            </button>
          ))}
          <button onClick={() => setMore(true)} className={cn("flex h-16 flex-col items-center justify-center gap-1 text-[11px] font-medium", NAV.slice(4).some((n) => n.id === active) ? "text-primary" : "text-muted-foreground")}>
            <MoreHorizontal className="h-5 w-5" /> More
          </button>
        </div>
      </nav>
      <Sheet open={more} onOpenChange={setMore}>
        <SheetContent side="bottom" className="rounded-t-2xl" aria-describedby={undefined}>
          <SheetHeader><SheetTitle>More</SheetTitle></SheetHeader>
          <div className="grid gap-1 p-2 pb-6">
            {NAV.slice(4).map((n) => (
              <button key={n.id} onClick={() => nav(n.id)} className="flex h-12 items-center gap-3 rounded-lg px-3 font-medium hover:bg-muted">
                <n.icon className="h-5 w-5 text-primary" /> {n.label}
              </button>
            ))}
            <button onClick={signOut} className="flex h-12 items-center gap-3 rounded-lg px-3 font-medium text-destructive hover:bg-muted">
              <LogOut className="h-5 w-5" /> Sign out
            </button>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

function Overview({ go, onCreate }: { go: GoTo; onCreate: () => void }) {
  const { data: users = [], isLoading, error } = useAdminUsers();
  const { data: reports = [] } = useAdminReports();
  const doctors = users.filter((u) => !u.is_admin);
  const sum = (k: "patients" | "reports" | "media") => users.reduce((n, u) => n + Number(u[k]), 0);
  const monthAgo = Date.now() - 30 * 86_400_000;
  const stats: [string, number, string][] = [
    ["Total Users", doctors.length, "users"],
    ["Active (30 days)", doctors.filter((u) => u.last_sign_in_at && new Date(u.last_sign_in_at).getTime() > monthAgo).length, "users"],
    ["Blocked Users", doctors.filter((u) => u.blocked).length, "users"],
    ["Patients", sum("patients"), "patients"],
    ["Reports", sum("reports"), "reports"],
    ["Photos & Videos", sum("media"), "media"],
  ];
  const byId = new Map(users.map((u) => [u.id, u]));

  return (
    <div>
      <PageHeader title="Admin Overview" subtitle="Manage every HanScope account and its data."
        actions={<Button className="h-11" onClick={onCreate}><UserPlus className="h-4 w-4" /> Create User</Button>} />
      {error ? <ListState loading={false} error={error} empty="" /> : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
            {stats.map(([label, n, tab]) => (
              <button key={label} onClick={() => go(tab)} className="rounded-2xl border bg-card p-4 text-left shadow-card transition-colors hover:bg-muted">
                <div className="text-xs font-medium text-muted-foreground">{label}</div>
                <div className="mt-2 font-display text-3xl font-semibold">{isLoading ? "–" : n}</div>
              </button>
            ))}
          </div>
          <div className="mt-6 grid gap-5 lg:grid-cols-2">
            <Card title="Newest Users" action={<button className="text-sm font-medium text-brand-strong" onClick={() => go("users")}>View all</button>}>
              {!doctors.length ? <p className="text-sm text-muted-foreground">{isLoading ? "Loading…" : "No users yet."}</p> : (
                <ul className="divide-y">
                  {doctors.slice(0, 5).map((u) => (
                    <li key={u.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                      <div className="min-w-0"><div className="truncate font-medium">{userLabel(u)}</div><div className="truncate text-xs text-muted-foreground">{u.clinic_name || emailToLogin(u.email)}</div></div>
                      <span className="shrink-0 text-xs text-muted-foreground">{fmtDate(u.created_at)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card title="Latest Reports" action={<button className="text-sm font-medium text-brand-strong" onClick={() => go("reports")}>View all</button>}>
              {!reports.length ? <p className="text-sm text-muted-foreground">No reports yet.</p> : (
                <ul className="divide-y">
                  {reports.slice(0, 5).map((r) => (
                    <li key={r.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                      <div className="min-w-0"><div className="truncate font-medium">{r.patients?.name ?? r.report_number}</div><div className="truncate text-xs text-muted-foreground">{userLabel(byId.get(r.doctor_id))}</div></div>
                      <span className="shrink-0 text-xs text-muted-foreground">{fmtDate(r.report_date)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

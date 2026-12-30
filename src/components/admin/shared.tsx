import { useId, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Eye, EyeOff, RefreshCw, Search } from "lucide-react";
import { generatePassword, userLabel, type AdminUser } from "@/lib/admin";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

/** Runs an admin action, refreshes admin data and reports the result. */
export function useAction() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  async function run(fn: () => Promise<unknown>, done: string): Promise<boolean> {
    setBusy(true);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ["admin"] });
      if (done) toast.success(done);
      return true;
    } catch (e) {
      toast.error((e as Error).message || "Something went wrong.");
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, run };
}

export function Card({ title, action, children, className }: { title?: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-2xl border bg-card p-5 shadow-card", className)}>
      {(title || action) && (
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold">{title}</h2>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children(id)}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function TextField({ label, value, onChange, hint, ...rest }: {
  label: string; value: string; onChange: (v: string) => void; hint?: string;
  type?: string; placeholder?: string; inputMode?: "numeric" | "tel" | "email" | "text"; autoComplete?: string;
}) {
  return (
    <Field label={label} {...(hint ? { hint } : {})}>
      {(id) => <Input id={id} className="h-11" value={value} onChange={(e) => onChange(e.target.value)} {...rest} />}
    </Field>
  );
}

export function PasswordField({ label, value, onChange, hint, generate, autoComplete = "new-password" }: {
  label: string; value: string; onChange: (v: string) => void; hint?: string; generate?: number; autoComplete?: string;
}) {
  const [show, setShow] = useState(false);
  return (
    <Field label={label} {...(hint ? { hint } : {})}>
      {(id) => (
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Input id={id} type={show ? "text" : "password"} autoComplete={autoComplete} className="h-11 pr-11" value={value} onChange={(e) => onChange(e.target.value)} />
            <button type="button" aria-label={show ? "Hide password" : "Show password"} onClick={() => setShow((s) => !s)}
              className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-muted-foreground">
              {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
          {generate !== undefined && (
            <Button type="button" variant="outline" className="h-11" onClick={() => { onChange(generatePassword(Math.max(10, generate))); setShow(true); }}>
              <RefreshCw className="h-4 w-4" /> Generate
            </Button>
          )}
        </div>
      )}
    </Field>
  );
}

export function NativeSelect({ className, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn("h-11 w-full min-w-0 rounded-md border border-input bg-card px-3 text-sm", className)} {...props} />;
}

export function Filters({ query, onQuery, placeholder, users, owner, onOwner, children }: {
  query: string; onQuery: (v: string) => void; placeholder: string;
  users?: AdminUser[]; owner?: string; onOwner?: (v: string) => void; children?: ReactNode;
}) {
  return (
    <div className="mb-4 flex flex-wrap gap-2">
      <div className="relative min-w-[200px] flex-1">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input aria-label={placeholder} placeholder={placeholder} className="h-11 bg-card pl-9" value={query} onChange={(e) => onQuery(e.target.value)} />
      </div>
      {users && onOwner && (
        <NativeSelect aria-label="Filter by user" className="w-full sm:w-56" value={owner ?? ""} onChange={(e) => onOwner(e.target.value)}>
          <option value="">All users</option>
          {users.filter((u) => !u.is_admin || u.id === owner || u.patients + u.media > 0).map((u) => (
            <option key={u.id} value={u.id}>{userLabel(u)}</option>
          ))}
        </NativeSelect>
      )}
      {children}
    </div>
  );
}

export function Pill({ tone = "muted", children }: { tone?: "muted" | "good" | "bad" | "accent"; children: ReactNode }) {
  return (
    <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium",
      tone === "muted" && "bg-muted text-muted-foreground",
      tone === "good" && "bg-success/10 text-success",
      tone === "bad" && "bg-destructive/10 text-destructive",
      tone === "accent" && "bg-accent text-accent-foreground")}>
      {children}
    </span>
  );
}

export function FormDialog({ open, onClose, title, submit, busy, onSubmit, children }: {
  open: boolean; onClose: () => void; title: string; submit: string; busy: boolean; onSubmit: () => void; children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg" aria-describedby={undefined}>
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
          {children}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="h-11" onClick={onClose}>Cancel</Button>
            <Button type="submit" className="h-11" disabled={busy}>{busy ? "Saving…" : submit}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ListState({ loading, error, empty }: { loading: boolean; error: unknown; empty: string }) {
  if (loading) return <p className="py-10 text-center text-sm text-muted-foreground">Loading…</p>;
  if (error) return <p className="py-10 text-center text-sm text-destructive">{(error as Error).message}</p>;
  return <p className="rounded-2xl border border-dashed bg-card py-10 text-center text-sm text-muted-foreground">{empty}</p>;
}

export function matches(query: string, ...values: (string | null | undefined)[]) {
  const q = query.trim().toLowerCase();
  return !q || values.some((v) => v?.toLowerCase().includes(q));
}

export function ShowMore({ total, shown, onMore }: { total: number; shown: number; onMore: () => void }) {
  if (shown >= total) return null;
  return (
    <div className="mt-4 text-center">
      <Button variant="outline" onClick={onMore}>Show more ({total - shown} left)</Button>
    </div>
  );
}

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

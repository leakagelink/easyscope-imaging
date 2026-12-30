import { useMemo, useState } from "react";
import { toast } from "sonner";
import { FileText, Pencil, Plus, Trash2, Upload } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { logAdmin, uploadForUser, useAdminMedia, useAdminPatients, useAdminReports, useAdminUsers, userLabel, type AdminUser } from "@/lib/admin";
import {
  ALBUM_PATIENT_CODE, deleteMedia, deletePatientCascade, deleteReportCascade, extFor, fmtDate, isAlbumPatient, isVideoType,
  removeFiles, validateMedia, type Media, type Patient, type ReportWithPatient,
} from "@/lib/data";
import { PageHeader } from "@/components/app-shell";
import { Confirm } from "@/components/confirm";
import { SignedImage, Viewer } from "@/components/media";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Field, Filters, FormDialog, ListState, NativeSelect, Pill, ShowMore, TextField, count, matches, useAction } from "./shared";

type SectionProps = { owner: string; onOwner: (id: string) => void };
const PAGE = 40;

function useOwners() {
  const { data: users = [] } = useAdminUsers();
  const byId = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  return { users, name: (id: string) => userLabel(byId.get(id)) };
}

function OwnerSelect({ users, value, onChange }: { users: AdminUser[]; value: string; onChange: (v: string) => void }) {
  return (
    <Field label="User *">
      {(id) => (
        <NativeSelect id={id} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Select user</option>
          {users.filter((u) => !u.is_admin).map((u) => <option key={u.id} value={u.id}>{userLabel(u)}</option>)}
        </NativeSelect>
      )}
    </Field>
  );
}

// ---------------------------------------------------------------- patients

export function PatientsSection({ owner, onOwner }: SectionProps) {
  const { data: all = [], isLoading, error } = useAdminPatients();
  const { users, name } = useOwners();
  const [q, setQ] = useState("");
  const [shown, setShown] = useState(PAGE);
  const [form, setForm] = useState<{ patient: Patient | null } | null>(null);
  const { run } = useAction();
  const list = all.filter((p) => !isAlbumPatient(p) && (!owner || p.doctor_id === owner) && matches(q, p.name, p.phone, p.patient_id));

  return (
    <div>
      <PageHeader title="Patients" subtitle={count(list.length, "patient")}
        actions={<Button className="h-11" onClick={() => setForm({ patient: null })}><Plus className="h-4 w-4" /> Add Patient</Button>} />
      <Filters query={q} onQuery={setQ} placeholder="Search patient name, phone or ID" users={users} owner={owner} onOwner={onOwner} />
      {!list.length ? <ListState loading={isLoading} error={error} empty="No patients found." /> : (
        <ul className="divide-y rounded-2xl border bg-card shadow-card">
          {list.slice(0, shown).map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 p-4">
              <div className="min-w-0">
                <div className="truncate font-medium">{p.name}</div>
                <div className="text-sm text-muted-foreground">{[`${p.age} yrs`, p.gender, p.phone, p.patient_id].filter(Boolean).join(" · ")}</div>
                <div className="mt-0.5 text-xs text-brand-strong">{name(p.doctor_id)} · Added {fmtDate(p.created_at)}</div>
              </div>
              <div className="flex shrink-0 gap-1">
                <Button size="icon" variant="ghost" aria-label={`Edit ${p.name}`} onClick={() => setForm({ patient: p })}><Pencil className="h-4 w-4" /></Button>
                <Confirm title="Delete patient?" text={`${p.name} and all their reports and media will be deleted permanently.`}
                  onConfirm={() => void run(async () => { await deletePatientCascade(p); await logAdmin("Deleted patient", p.name); }, "Patient deleted")}
                  trigger={<Button size="icon" variant="ghost" aria-label={`Delete ${p.name}`} className="text-destructive"><Trash2 className="h-4 w-4" /></Button>} />
              </div>
            </li>
          ))}
        </ul>
      )}
      <ShowMore total={list.length} shown={shown} onMore={() => setShown((s) => s + PAGE)} />
      {form && <PatientDialog patient={form.patient} users={users} owner={owner} onClose={() => setForm(null)} />}
    </div>
  );
}

function PatientDialog({ patient, users, owner, onClose }: { patient: Patient | null; users: AdminUser[]; owner: string; onClose: () => void }) {
  const [doctor, setDoctor] = useState(patient?.doctor_id ?? owner);
  const [f, setF] = useState({
    name: patient?.name ?? "", age: patient ? String(patient.age) : "", gender: patient?.gender ?? "",
    phone: patient?.phone ?? "", patient_id: patient?.patient_id ?? "",
  });
  const set = (k: keyof typeof f) => (v: string) => setF((prev) => ({ ...prev, [k]: v }));
  const { busy, run } = useAction();

  async function submit() {
    const age = Number(f.age);
    if (!doctor) { toast.error("Select a user."); return; }
    if (!f.name.trim()) { toast.error("Patient name is required."); return; }
    if (f.age === "" || !Number.isInteger(age) || age < 0 || age > 150) { toast.error("Enter a valid age (0–150)."); return; }
    if (!f.gender) { toast.error("Select gender."); return; }
    if (f.patient_id.trim() === ALBUM_PATIENT_CODE) { toast.error("Choose a different patient ID."); return; }
    const payload = { name: f.name.trim(), age, gender: f.gender, phone: f.phone.trim() || null, patient_id: f.patient_id.trim() || null };
    const ok = await run(async () => {
      const { error } = patient
        ? await supabase.from("patients").update(payload).eq("id", patient.id)
        : await supabase.from("patients").insert({ ...payload, doctor_id: doctor });
      if (error) throw error;
      await logAdmin(patient ? "Edited patient" : "Added patient", payload.name);
    }, "Patient saved");
    if (ok) onClose();
  }

  return (
    <FormDialog open onClose={onClose} title={patient ? "Edit patient" : "Add patient"} submit="Save Patient" busy={busy} onSubmit={() => void submit()}>
      {!patient && <OwnerSelect users={users} value={doctor} onChange={setDoctor} />}
      <TextField label="Patient Name *" value={f.name} onChange={set("name")} />
      <div className="grid grid-cols-2 gap-3">
        <TextField label="Age *" value={f.age} onChange={set("age")} inputMode="numeric" />
        <Field label="Gender *">
          {(id) => (
            <NativeSelect id={id} value={f.gender} onChange={(e) => set("gender")(e.target.value)}>
              <option value="">Select</option>
              {["Male", "Female", "Other"].map((g) => <option key={g}>{g}</option>)}
            </NativeSelect>
          )}
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <TextField label="Phone" value={f.phone} onChange={set("phone")} inputMode="tel" />
        <TextField label="Patient ID" value={f.patient_id} onChange={set("patient_id")} />
      </div>
    </FormDialog>
  );
}

// ---------------------------------------------------------------- reports

export function ReportsSection({ owner, onOwner }: SectionProps) {
  const { data: all = [], isLoading, error } = useAdminReports();
  const { users, name } = useOwners();
  const [q, setQ] = useState("");
  const [shown, setShown] = useState(PAGE);
  const [edit, setEdit] = useState<ReportWithPatient | null>(null);
  const { busy, run } = useAction();
  const list = all.filter((r) => (!owner || r.doctor_id === owner) && matches(q, r.report_number, r.patients?.name, r.diagnosis_findings));

  const openReport = (id: string) => run(async () => {
    const { buildReportPdf, loadReportBundle, openPdf, pdfFileName } = await import("@/lib/pdf");
    const bundle = await loadReportBundle(id);
    await openPdf(await buildReportPdf(bundle), pdfFileName(bundle));
  }, "");

  return (
    <div>
      <PageHeader title="Reports" subtitle={count(list.length, "report")} />
      <Filters query={q} onQuery={setQ} placeholder="Search report ID, patient or findings" users={users} owner={owner} onOwner={onOwner} />
      {!list.length ? <ListState loading={isLoading} error={error} empty="No reports found." /> : (
        <ul className="divide-y rounded-2xl border bg-card shadow-card">
          {list.slice(0, shown).map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div className="min-w-0 flex-1 basis-56">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{r.patients?.name ?? "Unknown patient"}</span>
                  {r.shared_at && <Pill tone="good">Shared</Pill>}
                </div>
                <div className="text-sm text-muted-foreground">{r.report_number} · {fmtDate(r.report_date)}</div>
                {r.diagnosis_findings && <p className="mt-1 line-clamp-2 text-sm">{r.diagnosis_findings}</p>}
                <div className="mt-0.5 text-xs text-brand-strong">{name(r.doctor_id)}</div>
              </div>
              <div className="flex shrink-0 gap-1">
                <Button size="sm" variant="outline" className="h-9" disabled={busy} onClick={() => void openReport(r.id)}><FileText className="h-4 w-4" /> PDF</Button>
                <Button size="icon" variant="ghost" aria-label={`Edit ${r.report_number}`} onClick={() => setEdit(r)}><Pencil className="h-4 w-4" /></Button>
                <Confirm title="Delete report?" text={`Report ${r.report_number} and its photos will be deleted permanently.`}
                  onConfirm={() => void run(async () => { await deleteReportCascade(r); await logAdmin("Deleted report", r.report_number); }, "Report deleted")}
                  trigger={<Button size="icon" variant="ghost" aria-label={`Delete ${r.report_number}`} className="text-destructive"><Trash2 className="h-4 w-4" /></Button>} />
              </div>
            </li>
          ))}
        </ul>
      )}
      <ShowMore total={list.length} shown={shown} onMore={() => setShown((s) => s + PAGE)} />
      {edit && <ReportDialog report={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function ReportDialog({ report, onClose }: { report: ReportWithPatient; onClose: () => void }) {
  const [date, setDate] = useState(report.report_date);
  const [findings, setFindings] = useState(report.diagnosis_findings);
  const [notes, setNotes] = useState(report.additional_notes);
  const { busy, run } = useAction();
  async function submit() {
    if (!date) { toast.error("Select a report date."); return; }
    const ok = await run(async () => {
      const { error } = await supabase.from("reports")
        .update({ report_date: date, diagnosis_findings: findings, additional_notes: notes, pdf_url: null }).eq("id", report.id);
      if (error) throw error;
      await logAdmin("Edited report", report.report_number);
    }, "Report saved");
    if (ok) onClose();
  }
  return (
    <FormDialog open onClose={onClose} title={`Edit ${report.report_number}`} submit="Save Report" busy={busy} onSubmit={() => void submit()}>
      <TextField label="Report Date" type="date" value={date} onChange={setDate} />
      <Field label="Diagnosis / Findings">{(id) => <Textarea id={id} rows={5} value={findings} onChange={(e) => setFindings(e.target.value)} />}</Field>
      <Field label="Additional Notes">{(id) => <Textarea id={id} rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
    </FormDialog>
  );
}

// ---------------------------------------------------------------- media

export function MediaSection({ owner, onOwner }: SectionProps) {
  const { data: all = [], isLoading, error } = useAdminMedia();
  const { data: patients = [] } = useAdminPatients();
  const { users, name } = useOwners();
  const [q, setQ] = useState("");
  const [kind, setKind] = useState("");
  const [shown, setShown] = useState(PAGE);
  const [view, setView] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const { run } = useAction();
  const patientName = useMemo(() => new Map(patients.map((p) => [p.id, p.name])), [patients]);
  const list = all.filter((m) =>
    (!owner || m.doctor_id === owner) &&
    (!kind || (kind === "video") === isVideoType(m.file_type, m.file_url)) &&
    matches(q, patientName.get(m.patient_id), m.file_name, name(m.doctor_id)));
  const visible = list.slice(0, shown);

  async function remove(m: Media) {
    if (await run(async () => { await deleteMedia(m); await logAdmin("Deleted media", m.file_name); }, "Deleted")) setView(null);
  }

  return (
    <div>
      <PageHeader title="Media" subtitle={count(list.length, "photo or video", "photos and videos")}
        actions={<Button className="h-11" onClick={() => setAdding(true)}><Upload className="h-4 w-4" /> Upload</Button>} />
      <Filters query={q} onQuery={setQ} placeholder="Search patient or user" users={users} owner={owner} onOwner={onOwner}>
        <NativeSelect aria-label="Filter by type" className="w-full sm:w-40" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">All types</option>
          <option value="photo">Photos</option>
          <option value="video">Videos</option>
        </NativeSelect>
      </Filters>
      {!list.length ? <ListState loading={isLoading} error={error} empty="No media found." /> : (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6">
          {visible.map((m, i) => (
            <button key={m.id} onClick={() => setView(i)} aria-label={`Open ${m.file_name || "media"}`} className="overflow-hidden rounded-xl border bg-card text-left">
              <SignedImage path={m.file_url} type={m.file_type} className="aspect-square w-full" />
              <span className="block truncate px-2 pt-1 text-xs font-medium">{patientName.get(m.patient_id) ?? "—"}</span>
              <span className="block truncate px-2 pb-1.5 text-[11px] text-muted-foreground">{name(m.doctor_id)}</span>
            </button>
          ))}
        </div>
      )}
      <ShowMore total={list.length} shown={shown} onMore={() => setShown((s) => s + PAGE)} />
      <Viewer
        items={visible.map((m) => ({ id: m.id, path: m.file_url, type: m.file_type, title: patientName.get(m.patient_id), subtitle: `${name(m.doctor_id)} · ${fmtDate(m.captured_at)}` }))}
        index={view} onIndex={setView} onClose={() => setView(null)}
        onDelete={(item) => { const m = visible.find((x) => x.id === item.id); if (m) void remove(m); }}
      />
      {adding && <UploadDialog users={users} patients={patients} owner={owner} onClose={() => setAdding(false)} />}
    </div>
  );
}

function UploadDialog({ users, patients, owner, onClose }: { users: AdminUser[]; patients: Patient[]; owner: string; onClose: () => void }) {
  const [doctor, setDoctor] = useState(owner);
  const [files, setFiles] = useState<File[]>([]);
  const { busy, run } = useAction();
  async function submit() {
    if (!doctor) { toast.error("Select a user."); return; }
    if (!files.length) { toast.error("Choose at least one file."); return; }
    for (const f of files) {
      const err = validateMedia(f);
      if (err) { toast.error(`${f.name}: ${err}`); return; }
    }
    const ok = await run(async () => {
      let target = patients.find((p) => p.doctor_id === doctor && isAlbumPatient(p))?.id;
      if (!target) {
        const { data, error } = await supabase.from("patients")
          .insert({ doctor_id: doctor, patient_id: ALBUM_PATIENT_CODE, name: "Gallery", age: 0, gender: "Other" }).select("id").single();
        if (error) throw error;
        target = data.id;
      }
      for (const f of files) {
        const path = await uploadForUser(doctor, f, `media/${target}`, extFor(f.type));
        const { error } = await supabase.from("clinical_media").insert({
          doctor_id: doctor, patient_id: target, file_url: path, file_type: f.type, file_name: f.name,
          capture_source: "import", captured_at: new Date().toISOString(),
        });
        if (error) { await removeFiles([path]); throw error; }
      }
      await logAdmin("Uploaded media", `${files.length} file(s) for ${userLabel(users.find((u) => u.id === doctor))}`);
    }, "Uploaded to the user's gallery");
    if (ok) onClose();
  }
  return (
    <FormDialog open onClose={onClose} title="Upload to a user's gallery" submit="Upload" busy={busy} onSubmit={() => void submit()}>
      <OwnerSelect users={users} value={doctor} onChange={setDoctor} />
      <Field label="Photos or videos">
        {(id) => <Input id={id} type="file" multiple accept="image/jpeg,image/png,image/webp,video/mp4,video/webm" onChange={(e) => setFiles(Array.from(e.target.files ?? []))} />}
      </Field>
    </FormDialog>
  );
}

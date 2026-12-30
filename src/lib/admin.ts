import { useQuery } from "@tanstack/react-query";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { emailToLogin, loginError, loginToEmail } from "@/lib/login-id";
import { BUCKET, removeFiles, type Media, type Patient, type ReportWithPatient } from "@/lib/data";

/** Admin functions and tables come from supabase/admin-setup.sql, which the generated types do not cover. */
const db = () => supabase as unknown as SupabaseClient;

async function rpc<T = void>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await db().rpc(name, args ?? {});
  if (error) throw new Error(error.message);
  return data as T;
}

export { emailToLogin, loginError, loginToEmail };

export function generatePassword(length = 10): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint32Array(Math.max(length, 8)));
  return Array.from(bytes, (b) => chars[b % chars.length]).join("");
}

// ---------------------------------------------------------------- role

let roleCache: { uid: string; admin: boolean; at: number } | null = null;

/** False when the admin setup has not been installed, so normal sign-in keeps working. */
export async function checkIsAdmin(uid: string): Promise<boolean> {
  if (roleCache && roleCache.uid === uid && Date.now() - roleCache.at < 5 * 60_000) return roleCache.admin;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { data, error } = await db().rpc("is_app_admin");
      if (!error) {
        roleCache = { uid, admin: data === true, at: Date.now() };
        return data === true;
      }
      if (error.code === "PGRST202" || error.code === "42883" || /could not find the function/i.test(error.message ?? "")) {
        roleCache = { uid, admin: false, at: Date.now() };
        return false;
      }
    } catch {
      /* Try once more below. */
    }
  }
  return roleCache?.uid === uid ? roleCache.admin : false;
}

export function clearRoleCache() {
  roleCache = null;
}

// ---------------------------------------------------------------- settings

export type AppSettings = {
  announcement: string;
  announcement_enabled: boolean;
  support_email: string;
  min_password_length: number;
};

export const DEFAULT_SETTINGS: AppSettings = {
  announcement: "",
  announcement_enabled: false,
  support_email: "hanscopecam@gmail.com",
  min_password_length: 6,
};

export function useAppSettings() {
  return useQuery({
    queryKey: ["app-settings"],
    staleTime: 60_000,
    retry: false,
    queryFn: async (): Promise<AppSettings> => {
      const { data, error } = await db().from("app_settings").select("*").eq("id", 1).maybeSingle();
      if (error || !data) return DEFAULT_SETTINGS;
      return { ...DEFAULT_SETTINGS, ...(data as AppSettings) };
    },
  });
}

export const saveAppSettings = (s: AppSettings) => rpc("admin_save_settings", { p_settings: s });

// ---------------------------------------------------------------- users

export type UserProfile = {
  doctor_name: string;
  qualification: string;
  registration_number: string;
  clinic_name: string;
  phone: string;
  address: string;
};

export type AdminUser = UserProfile & {
  id: string;
  email: string;
  created_at: string;
  last_sign_in_at: string | null;
  is_admin: boolean;
  blocked: boolean;
  patients: number;
  reports: number;
  media: number;
};

export const adminKeys = {
  users: ["admin", "users"],
  patients: ["admin", "patients"],
  reports: ["admin", "reports"],
  media: ["admin", "media"],
  audit: ["admin", "audit"],
};

export const useAdminUsers = () =>
  useQuery({ queryKey: adminKeys.users, queryFn: () => rpc<AdminUser[]>("admin_list_users") });

export function userLabel(u: AdminUser | undefined): string {
  if (!u) return "Unknown user";
  return u.doctor_name || emailToLogin(u.email);
}

export const createUser = (login: string, password: string, profile: UserProfile, isAdmin: boolean) =>
  rpc<string>("admin_create_user", {
    p_email: loginToEmail(login), p_password: password, p_profile: profile, p_is_admin: isAdmin,
  });

export const updateUser = (id: string, changes: { login?: string; password?: string; profile?: UserProfile }) =>
  rpc("admin_update_user", {
    p_user: id,
    p_email: changes.login ? loginToEmail(changes.login) : null,
    p_password: changes.password || null,
    p_profile: changes.profile ?? null,
  });

export const setUserBlocked = (id: string, blocked: boolean) => rpc("admin_set_blocked", { p_user: id, p_blocked: blocked });
export const setUserAdmin = (id: string, admin: boolean) => rpc("admin_set_role", { p_user: id, p_is_admin: admin });

export async function updateOwnLogin(current: string, login: string, password: string) {
  await rpc("admin_update_self", { p_current_password: current, p_email: loginToEmail(login), p_password: password || null });
  await supabase.auth.refreshSession().catch(() => undefined);
}

// ---------------------------------------------------------------- data

/** Reads past the server's 1000-row page limit. */
async function fetchAll<T>(table: string, select: string, order: string, owner?: string): Promise<T[]> {
  const out: T[] = [];
  const size = 1000;
  for (let from = 0; ; from += size) {
    let q = db().from(table).select(select);
    if (owner) q = q.eq("doctor_id", owner);
    const { data, error } = await q.order(order, { ascending: false }).order("id").range(from, from + size - 1);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as unknown as T[];
    out.push(...rows);
    if (rows.length < size) return out;
  }
}

export const useAdminPatients = () =>
  useQuery({ queryKey: adminKeys.patients, queryFn: () => fetchAll<Patient>("patients", "*", "created_at") });
export const useAdminReports = () =>
  useQuery({
    queryKey: adminKeys.reports,
    queryFn: () => fetchAll<ReportWithPatient>("reports", "*, patients(name, age, gender, patient_id, phone)", "report_date"),
  });
export const useAdminMedia = () =>
  useQuery({ queryKey: adminKeys.media, queryFn: () => fetchAll<Media>("clinical_media", "*", "captured_at") });

export type AuditEntry = { id: number; admin_email: string; action: string; target: string; created_at: string };
export const useAdminAudit = () =>
  useQuery({ queryKey: adminKeys.audit, queryFn: () => rpc<AuditEntry[]>("admin_audit", { p_limit: 100 }) });

export function logAdmin(action: string, target: string) {
  return rpc("admin_log", { p_action: action, p_target: target }).catch(() => undefined);
}

async function removeInBatches(paths: (string | null | undefined)[]) {
  const list = paths.filter((p): p is string => !!p);
  for (let i = 0; i < list.length; i += 100) await removeFiles(list.slice(i, i + 100));
}

export async function deleteUser(id: string) {
  const [media, reports, doctor, clinics] = await Promise.all([
    fetchAll<{ file_url: string }>("clinical_media", "id,file_url", "created_at", id),
    fetchAll<{ pdf_url: string | null }>("reports", "id,pdf_url", "created_at", id),
    supabase.from("doctors").select("signature_url,stamp_url,clinic_stamp_url").eq("user_id", id).maybeSingle(),
    supabase.from("clinics").select("logo_url").eq("doctor_id", id),
  ]);
  await rpc("admin_delete_user", { p_user: id });
  await removeInBatches([
    ...media.map((m) => m.file_url),
    ...reports.map((r) => r.pdf_url),
    doctor.data?.signature_url, doctor.data?.stamp_url, doctor.data?.clinic_stamp_url,
    ...(clinics.data ?? []).map((c) => c.logo_url),
  ]).catch(() => undefined);
}

export async function uploadForUser(owner: string, file: Blob, folder: string, ext: string) {
  const path = `${owner}/${folder}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from(BUCKET).upload(path, file, file.type ? { contentType: file.type } : {});
  if (error) throw new Error(error.message);
  return path;
}

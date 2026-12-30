// A plain login ID such as "drsharma" is stored as an address on this domain.
const ID_DOMAIN = "id.hanscope.app";

export function loginToEmail(login: string): string {
  const v = login.trim().toLowerCase();
  return !v || v.includes("@") ? v : `${v}@${ID_DOMAIN}`;
}

export function emailToLogin(email: string | null | undefined): string {
  const v = email ?? "";
  return v.endsWith(`@${ID_DOMAIN}`) ? v.slice(0, -(ID_DOMAIN.length + 1)) : v;
}

export function loginError(login: string): string | null {
  const v = login.trim();
  if (!v) return "Enter a login ID or email.";
  if (v.includes("@")) return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? null : "Enter a valid email address.";
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,39}$/.test(v) && !v.includes("..") && !v.endsWith(".")
    ? null
    : "Login ID needs 3–40 letters or numbers. Dots, dashes and underscores are allowed.";
}

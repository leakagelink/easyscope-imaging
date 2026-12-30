import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { checkIsAdmin } from "@/lib/admin";
import { AdminPanel } from "@/components/admin/admin-panel";

export const Route = createFileRoute("/admin")({
  ssr: false,
  validateSearch: (s: Record<string, unknown>): { tab?: string; user?: string } => ({
    ...(typeof s["tab"] === "string" ? { tab: s["tab"] } : {}),
    ...(typeof s["user"] === "string" ? { user: s["user"] } : {}),
  }),
  beforeLoad: async () => {
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) throw redirect({ to: "/auth" });
    if (!(await checkIsAdmin(data.user.id))) throw redirect({ to: "/dashboard" });
    return { user: data.user };
  },
  head: () => ({ meta: [{ title: "Admin — HanScope" }, { name: "robots", content: "noindex" }] }),
  component: AdminPage,
});

function AdminPage() {
  const { user } = Route.useRouteContext();
  const { tab, user: owner } = Route.useSearch();
  const navigate = useNavigate();
  return (
    <AdminPanel
      me={user.id}
      email={user.email ?? ""}
      tab={tab ?? "overview"}
      owner={owner ?? ""}
      go={(t, u) => void navigate({ to: "/admin", search: { tab: t, ...(u ? { user: u } : {}) } })}
    />
  );
}

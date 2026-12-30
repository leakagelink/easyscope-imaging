import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { describe, expect, it, vi } from "vitest";

const { signUp, signInWithPassword } = vi.hoisted(() => ({
  signUp: vi.fn().mockResolvedValue({ data: { session: null }, error: null }),
  signInWithPassword: vi.fn().mockResolvedValue({ error: null }),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
  useNavigate: () => vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: {
    signUp, signInWithPassword,
    getSession: vi.fn().mockResolvedValue({ data: { session: null } }),
    onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
  } },
}));
vi.mock("@/integrations/lovable/index", () => ({ lovable: { auth: {} } }));

import { Route } from "@/routes/auth";

describe("Password flexibility", () => {
  it("submits a weak six-character password without an extra strength requirement", async () => {
    const Page = Route.options.component as ComponentType;
    render(<Page />);
    fireEvent.click(screen.getByRole("button", { name: /^Create account$/ }));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "password-test@example.invalid" } });
    const password = screen.getByLabelText("Password") as HTMLInputElement;
    fireEvent.change(password, { target: { value: "123456" } });
    expect(password.checkValidity()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /^Create account$/ }));
    await waitFor(() => expect(signUp).toHaveBeenCalledWith({
      email: "password-test@example.invalid",
      password: "123456",
      options: { emailRedirectTo: `${window.location.origin}/dashboard` },
    }));
    expect(signInWithPassword).not.toHaveBeenCalled();
  });
});
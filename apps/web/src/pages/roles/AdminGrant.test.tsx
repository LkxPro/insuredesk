import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { httpBatchLink } from "@trpc/client";
import { MemoryRouter } from "react-router";
import { expect, it, vi } from "vitest";
import { AppRoutes } from "@/AppRoutes";
import { ThemeProvider } from "@/components/ThemeProvider";
import { AuthProvider } from "@/contexts/AuthContext";
import { trpc } from "@/lib/trpc";

vi.mock("@/components/NotificationBell", () => ({ NotificationBell: () => null }));
vi.mock("@/components/TodoBell", () => ({ TodoBell: () => null }));
it("refreshes the self-role menu after both changes without signing in again", async () => {
  let enabled = false;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function respond(path: string, input: { enabled: boolean }) {
    const permissions = [
      "role.view",
      "role.edit_permission",
      ...(enabled ? ["call_loss.manage"] : []),
    ];
    if (path === "auth.me")
      return {
        id: "user",
        roleId: "r",
        permissions,
        name: "测试",
        roleName: "系统管理员",
        isExternal: false,
      };
    if (path === "role.list")
      return [
        {
          id: "r",
          system: true,
          permissions,
          name: "系统管理员",
          requiredTicketFields: [],
          userCount: 1,
        },
      ];
    if (path === "role.setSystemCallLoss") {
      enabled = input.enabled;
      return { enabled };
    }
    throw new Error(path);
  }
  const client = trpc.createClient({
    links: [
      httpBatchLink({
        url: "http://localhost/api/trpc",
        fetch: async (url, init) => {
          const u = new URL(String(url));
          const inputs = JSON.parse(String(init?.body ?? u.searchParams.get("input") ?? "{}"));
          return new Response(
            JSON.stringify(
              u.pathname
                .split("/api/trpc/")[1]!
                .split(",")
                .map((p, i) => ({ result: { data: respond(p, inputs[i]) } })),
            ),
            { headers: { "Content-Type": "application/json" } },
          );
        },
      }),
    ],
  });
  render(
    <trpc.Provider client={client} queryClient={qc}>
      <QueryClientProvider client={qc}>
        <ThemeProvider>
          <MemoryRouter initialEntries={["/roles"]}>
            <AuthProvider>
              <AppRoutes />
            </AuthProvider>
          </MemoryRouter>
        </ThemeProvider>
      </QueryClientProvider>
    </trpc.Provider>,
  );
  const link = () => screen.queryByRole("link", { name: "呼损推送" });
  for (const next of [true, false]) {
    fireEvent.click(await screen.findByRole("button", { name: "配置权限" }));
    const panel = within(await screen.findByRole("dialog"));
    const toggle = panel.getByRole("checkbox", { name: /管理呼损配置和线路/ });
    expect(toggle.getAttribute("aria-checked")).toEqual(String(!next));
    fireEvent.click(toggle);
    fireEvent.click(panel.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(!!link()).toBe(next));
    if (next) expect(link()).toHaveAttribute("href", "/call-loss/settings");
  }
});

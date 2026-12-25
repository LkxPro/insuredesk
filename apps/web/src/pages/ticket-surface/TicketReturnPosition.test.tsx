import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { callsTo, renderApp } from "@/test/renderApp";
import { TEST_ROLES } from "@/test/roles";
import { detailPayload } from "../tickets/detail-pane-fixtures";

vi.mock("react-router", async (load) => {
  const router = await load<typeof import("react-router")>();
  return { ...router, MemoryRouter: router.BrowserRouter };
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

it.each([
  ["/tickets", "ticket.list", false],
  ["/tickets/following", "ticket.myFollowing", true],
] as const)("备注后返回 %s 第三页，恢复原行或相邻行", async (path, procedure, moved) => {
  const search = moved ? "?page=3&q=WO" : "?sortBy=dueAt&sortOrder=asc&status=processing&page=3";
  window.history.replaceState(null, "", path + search);
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  const rows = Array.from({ length: 20 }, (_, i) => ({
    ...detailPayload(),
    id: `t${i}`,
    workOrderNumber: `WO${i}`,
    channel: "热线",
    category: null,
    customerName: `客户${i}`,
  }));
  let submitted = false;
  renderApp({
    path,
    role: TEST_ROLES.FRONTLINE_CS,
    trpc: {
      [procedure]: () => ({
        items: submitted && moved ? rows.slice(0, -1) : rows,
        total: 60,
        page: 3,
        pageSize: 20,
      }),
      "ticket.detail": () => detailPayload({ id: "t19", workOrderNumber: "WO19" }),
      "ticket.addComment": () => {
        submitted = true;
        return { workOrderNumber: "WO19", contactCount: 2 };
      },
    },
  });
  const last = await screen.findByText("WO19");
  const viewport = () => screen.getByRole("table").closest(".overflow-auto") as HTMLElement;
  viewport().scrollTop = 580;
  fireEvent.click(moved ? last : (last.closest("tr") as HTMLElement));
  const input = await screen.findByLabelText("跟进备注");
  expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
  expect(
    scroll.mock.contexts.some((el) => el instanceof HTMLElement && el.dataset.ticketId === "t19"),
  ).toBe(true);
  fireEvent.change(input, { target: { value: "客户已回电" } });
  fireEvent.click(screen.getByText("提交跟进"));
  await waitFor(() => expect(callsTo(procedure).length).toBeGreaterThan(1));
  await waitFor(() => expect(input).toHaveValue(""));
  if (moved) window.history.back();
  else fireEvent.click(screen.getByRole("button", { name: "关闭详情" }));
  const target = await screen.findByText(moved ? "WO18" : "WO19");
  await waitFor(() => expect(target.closest("tr")).toHaveAttribute("data-returned", "true"));
  expect(viewport().scrollTop).toBe(580);
  expect(window.location.pathname + window.location.search).toBe(path + search);
  expect(callsTo(procedure).at(-1)?.input).toMatchObject({ page: 3 });
});

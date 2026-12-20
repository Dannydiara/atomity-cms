// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NavigationGuardProvider, useBlockNavigation } from "./NavigationGuard";
import { Sidebar } from "./Sidebar";

const replace = vi.fn();
const refresh = vi.fn();
const push = vi.fn();

vi.mock("next/navigation", () => ({
  usePathname: () => "/content",
  useRouter: () => ({ replace, refresh, push }),
}));

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockResolvedValue({ ok: true });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function Dirty() {
  useBlockNavigation(true);
  return null;
}

function renderSidebar({ collapsed, dirty = false }: { collapsed: boolean; dirty?: boolean }) {
  return render(
    <NavigationGuardProvider>
      {dirty && <Dirty />}
      <Sidebar collapsed={collapsed} />
    </NavigationGuardProvider>,
  );
}

describe("Sidebar sign out : Issue #69", () => {
  it("renders a focusable Sign out button when collapsed", () => {
    renderSidebar({ collapsed: true });

    const button = screen.getByRole("button", { name: "Sign out" });
    button.focus();

    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("title")).toBe("Sign out");
  });

  it("signs out straight away when collapsed and nothing is unsaved", async () => {
    renderSidebar({ collapsed: true });

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

    await waitFor(() => expect(replace).toHaveBeenCalledWith("/login"));
    expect(fetchMock).toHaveBeenCalledWith("/api/auth/logout", { method: "POST" });
    expect(refresh).toHaveBeenCalled();
  });

  it("asks before signing out when collapsed with unsaved changes", async () => {
    renderSidebar({ collapsed: true, dirty: true });

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(screen.getByText("Discard unsaved changes?")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));

    await waitFor(() => expect(replace).toHaveBeenCalledWith("/login"));
    expect(fetchMock).toHaveBeenCalledWith("/api/auth/logout", { method: "POST" });
  });

  it("keeps the session when the discard prompt is cancelled", () => {
    renderSidebar({ collapsed: true, dirty: true });

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it("leaves the expanded footer and account menu unchanged", () => {
    renderSidebar({ collapsed: false });

    expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Account menu" }));

    expect(screen.getByRole("menuitem", { name: "Sign out" })).toBeTruthy();
  });
});

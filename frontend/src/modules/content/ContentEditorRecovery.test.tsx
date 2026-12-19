// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Post } from "@/types/post";
import { ContentEditorCanvas } from "./ContentEditorCanvas";
import { paragraph, post, TYPES } from "./form.fixtures";
import { readRecoveryDraft, writeRecoveryDraft } from "./recoveryDraft";

const api = vi.hoisted(() => ({
  getContentTypes: vi.fn(),
  getPost: vi.fn(),
  updatePost: vi.fn(),
  createPost: vi.fn(),
  publishPost: vi.fn(),
  unpublishPost: vi.fn(),
  archivePost: vi.fn(),
  deletePost: vi.fn(),
  duplicatePost: vi.fn(),
}));
const router = vi.hoisted(() => ({
  replace: vi.fn(),
  push: vi.fn(),
}));

vi.mock("./api", () => api);
vi.mock("next/navigation", () => ({
  useRouter: () => router,
}));
vi.mock("@/components/shell/NavigationGuard", () => ({
  useBlockNavigation: () => {},
  GuardedLink: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/hooks/useUnsavedChangesWarning", () => ({
  useUnsavedChangesWarning: () => {},
}));
vi.mock("@/components/ui/Toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }),
}));
vi.mock("./EditorSidebar", () => ({ EditorSidebar: () => null }));

function typeInTiptap(textbox: HTMLElement, text: string) {
  // Append text inside the first paragraph so ProseMirror's MutationObserver or selection picks it up.
  const p = textbox.querySelector("p") ?? textbox;
  const textNode = p.firstChild;
  if (textNode && textNode.nodeType === Node.TEXT_NODE) {
    textNode.textContent = `${textNode.textContent ?? ""}${text}`;
  } else {
    p.appendChild(document.createTextNode(text));
  }
}

let origGetClientRects: PropertyDescriptor | undefined;
let origGetBoundingClientRect: PropertyDescriptor | undefined;

beforeAll(() => {
  // jsdom lacks Range layout geometry, which ProseMirror queries when scrolling to selection on undo/focus.
  origGetClientRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
  origGetBoundingClientRect = Object.getOwnPropertyDescriptor(Range.prototype, "getBoundingClientRect");
  const zeroRect = { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [zeroRect] as unknown as DOMRectList,
  });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => zeroRect,
  });
});

afterAll(() => {
  if (origGetClientRects) Object.defineProperty(Range.prototype, "getClientRects", origGetClientRects);
  else delete (Range.prototype as unknown as Record<string, unknown>).getClientRects;
  if (origGetBoundingClientRect) Object.defineProperty(Range.prototype, "getBoundingClientRect", origGetBoundingClientRect);
  else delete (Range.prototype as unknown as Record<string, unknown>).getBoundingClientRect;
});

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  api.getContentTypes.mockResolvedValue(TYPES);
  api.getPost.mockResolvedValue(post());
});

afterEach(() => cleanup());

describe("ContentEditorCanvas recovery with real RichTextEditor : Issue #53", () => {
  it("restores the recovery draft body, allows typing and undo, preserves localStorage, and saves recovered content", async () => {
    writeRecoveryDraft(
      "p1",
      {
        type: "news",
        title: "Recovered Title",
        slug: "recovered-title",
        excerpt: "",
        content: paragraph("Recovered body"),
        fields: {},
      },
      post().version,
    );

    api.updatePost.mockImplementation((_id: string, input: { content: Post["content"]; title: string; version?: number }) =>
      Promise.resolve(post({ title: input.title, content: input.content, version: 4 })),
    );

    render(<ContentEditorCanvas contentId="p1" />);

    const initialTextbox = await screen.findByRole("textbox", { name: "Content" });
    await waitFor(() => {
      expect(initialTextbox.textContent).toContain("Body");
    });
    // Normal editor initialization must not autofocus.
    expect(document.activeElement).not.toBe(initialTextbox);

    const focusSpy = vi.spyOn(HTMLElement.prototype, "focus");
    fireEvent.click(screen.getByRole("button", { name: "Restore draft" }));

    await waitFor(() => {
      const restoredTextbox = screen.getByRole("textbox", { name: "Content" });
      expect(restoredTextbox).not.toBe(initialTextbox);
      expect(restoredTextbox.textContent).toContain("Recovered body");
      expect(restoredTextbox.textContent).not.toContain("Body");
      expect(document.activeElement).toBe(restoredTextbox);
    });
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
    focusSpy.mockRestore();

    // Verify the ProseMirror cursor is at the end of the restored document.
    // Tiptap stores the Editor instance on its contenteditable DOM node as `dom.editor = this`
    // (see @tiptap/core Editor.mount), so we can read the real ProseMirror selection from the DOM.
    const restoredTextboxForCursor = screen.getByRole("textbox", { name: "Content" });
    type TiptapDomNode = HTMLElement & { editor?: { state: { selection: { $head: { pos: number } }; doc: { content: { size: number } } } } };
    const tiptapEditor = (restoredTextboxForCursor as TiptapDomNode).editor;
    expect(tiptapEditor).toBeDefined();
    // Selection.atEnd(doc) places the cursor inside the last block node, after its last character.
    // That position is doc.content.size - 1 (one before the outer doc's closing token).
    expect(tiptapEditor!.state.selection.$head.pos).toBe(tiptapEditor!.state.doc.content.size - 1);

    // Undo should not revert back to the discarded server body because the editor remounted cleanly.
    const undoBtn = screen.getByRole("button", { name: "Undo (Ctrl+Z)" }) as HTMLButtonElement;
    expect(undoBtn.disabled).toBe(true);

    // Restored draft remains preserved in localStorage until saved.
    await waitFor(() => {
      const stored = readRecoveryDraft("p1");
      expect(stored?.form.content).toEqual(paragraph("Recovered body"));
    });

    // Type further inside the restored Tiptap document.
    const restoredTextbox = screen.getByRole("textbox", { name: "Content" });
    await act(async () => {
      typeInTiptap(restoredTextbox, " plus edit");
      await new Promise((r) => setTimeout(r, 30));
    });

    await waitFor(() => {
      expect(restoredTextbox.textContent).toContain("Recovered body plus edit");
    });

    // Undo is now available for edits made after restoration and reverts only post-restore edits.
    await waitFor(() => {
      expect((screen.getByRole("button", { name: "Undo (Ctrl+Z)" }) as HTMLButtonElement).disabled).toBe(false);
    });

    // Save persists the recovered + edited body and clears localStorage.
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    await waitFor(() => {
      expect(api.updatePost).toHaveBeenCalledWith(
        "p1",
        expect.objectContaining({
          title: "Recovered Title",
          content: paragraph("Recovered body plus edit"),
        }),
      );
    });

    await waitFor(() => {
      expect(readRecoveryDraft("p1")).toBeNull();
    });

    // Clicking Undo after saving reverts only the post-restore edit, never back to "Body".
    fireEvent.click(screen.getByRole("button", { name: "Undo (Ctrl+Z)" }));
    await waitFor(() => {
      expect(restoredTextbox.textContent).toContain("Recovered body");
      expect(restoredTextbox.textContent).not.toContain("plus edit");
      expect(restoredTextbox.textContent).not.toContain("Body");
    });
  });

  it("completely replaces edits made before clicking Restore with the recovered draft", async () => {
    writeRecoveryDraft(
      "p1",
      {
        type: "news",
        title: "Recovered Title",
        slug: "recovered-title",
        excerpt: "",
        content: paragraph("Recovered body"),
        fields: {},
      },
      post().version,
    );

    render(<ContentEditorCanvas contentId="p1" />);

    const initialTextbox = await screen.findByRole("textbox", { name: "Content" });
    await waitFor(() => {
      expect(initialTextbox.textContent).toContain("Body");
    });

    await act(async () => {
      typeInTiptap(initialTextbox, " temporary edit");
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(initialTextbox.textContent).toContain("Body temporary edit");

    fireEvent.click(screen.getByRole("button", { name: "Restore draft" }));

    await waitFor(() => {
      const restoredTextbox = screen.getByRole("textbox", { name: "Content" });
      expect(restoredTextbox).not.toBe(initialTextbox);
      expect(restoredTextbox.textContent).toContain("Recovered body");
      expect(restoredTextbox.textContent).not.toContain("temporary edit");
      expect(document.activeElement).toBe(restoredTextbox);
    });
  });

  it("keeps the same RichTextEditor instance mounted during normal typing", async () => {
    render(<ContentEditorCanvas contentId="p1" />);

    const textbox = await screen.findByRole("textbox", { name: "Content" });
    await waitFor(() => {
      expect(textbox.textContent).toContain("Body");
    });

    await act(async () => {
      typeInTiptap(textbox, " edited");
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(screen.getByRole("textbox", { name: "Content" })).toBe(textbox);
    expect(textbox.textContent).toContain("Body edited");
  });

  it("restores, edits, preserves in localStorage, and creates a new post in the /content/new flow", async () => {
    api.getPost.mockResolvedValue(null);
    writeRecoveryDraft(
      undefined,
      {
        type: "news",
        title: "New Draft Title",
        slug: "new-draft-title",
        excerpt: "",
        content: paragraph("New draft body"),
        fields: {},
      },
      null,
    );
    api.createPost.mockImplementation((input: { content: Post["content"]; title: string }) =>
      Promise.resolve(post({ id: "created-1", title: input.title, content: input.content, version: 1 })),
    );

    render(<ContentEditorCanvas initialType="news" />);

    await screen.findByRole("textbox", { name: "Content" });
    fireEvent.click(screen.getByRole("button", { name: "Restore draft" }));

    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "Content" }).textContent).toContain("New draft body");
    });

    const restoredTextbox = screen.getByRole("textbox", { name: "Content" });
    await act(async () => {
      typeInTiptap(restoredTextbox, " updated");
      await new Promise((r) => setTimeout(r, 30));
    });

    await waitFor(() => {
      const stored = readRecoveryDraft(undefined, "news");
      expect(stored?.form.content).toEqual(paragraph("New draft body updated"));
    });

    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    await waitFor(() => {
      expect(api.createPost).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "news",
          title: "New Draft Title",
          content: paragraph("New draft body updated"),
        }),
      );
    });

    await waitFor(() => {
      expect(readRecoveryDraft(undefined)).toBeNull();
    });

    // After the first successful save of a new item, the app navigates to the saved item's URL.
    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith("/content/created-1");
    });
  });

  it("keeps Discard behaviour unchanged and leaves the real editor body intact", async () => {
    writeRecoveryDraft(
      "p1",
      {
        type: "news",
        title: "Discard Title",
        slug: "discard-title",
        excerpt: "",
        content: paragraph("Discarded draft body"),
        fields: {},
      },
      post().version,
    );

    render(<ContentEditorCanvas contentId="p1" />);

    const textbox = await screen.findByRole("textbox", { name: "Content" });
    await waitFor(() => {
      expect(textbox.textContent).toContain("Body");
    });

    fireEvent.click(screen.getByRole("button", { name: "Discard" }));

    expect(screen.queryByText(/An unsaved recovery draft is available/)).toBeNull();
    expect(readRecoveryDraft("p1")).toBeNull();
    expect(textbox.textContent).toContain("Body");
    expect(textbox.textContent).not.toContain("Discarded draft body");
  });
});

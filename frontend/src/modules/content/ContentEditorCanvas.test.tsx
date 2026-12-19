// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/types/api";
import type { Post } from "@/types/post";
import { ContentEditorCanvas } from "./ContentEditorCanvas";
import { paragraph, post, TYPES } from "./form.fixtures";
import { readRecoveryDraft, writeRecoveryDraft } from "./recoveryDraft";

// Mock only the boundaries: network, router, and UI components unrelated to saving.
// The real editor state, keyboard listener, save function, and form helpers run.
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
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
vi.mock("./api", () => api);
vi.mock("next/navigation", () => ({
  useRouter: () => router,
}));
vi.mock("@/components/shell/NavigationGuard", () => ({
  useBlockNavigation: () => {},
  GuardedLink: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}));
vi.mock("@/hooks/useUnsavedChangesWarning", () => ({
  useUnsavedChangesWarning: () => {},
}));
vi.mock("@/components/ui/Toast", () => ({
  useToast: () => toast,
}));
vi.mock("./EditorSidebar", () => ({
  EditorSidebar: ({
                    form,
                    onSlugChange,
                    onFieldChange,
                  }: {
    form?: { slug?: string; fields?: Record<string, unknown> };
    onSlugChange?: (slug: string) => void;
    onFieldChange?: (name: string, value: string) => void;
  }) => (
    <>
      <input
        id="slug"
        value={form?.slug ?? ""}
        onChange={(e) => onSlugChange?.(e.target.value)}
      />
      <input
        id="field-section"
        value={typeof form?.fields?.section === "string" ? form.fields.section : ""}
        onChange={(e) => onFieldChange?.("section", e.target.value)}
      />
    </>
  ),
}));
vi.mock("./RichTextEditor", () => ({
  RichTextEditor: () => (
    <div role="textbox" aria-label="Content" data-field-target="body" tabIndex={-1} />
  ),
}));
//It were just a placeholders here and I really did want to keep this as it was, but unfortunately
// I had to change it, but as I can see other tests trying to find through name"Title"
//So this change have to not affect on them

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function loadEditor() {
  render(<ContentEditorCanvas contentId="p1" />);
  return screen.findByRole("textbox", { name: "Title" });
}

function editTitle(title: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
    target: { value: title },
  });
}

function pressSaveShortcut() {
  fireEvent.keyDown(window, { key: "s", ctrlKey: true });
}

function storePendingDraft(key = "p1", title = "Unresolved Important Draft") {
  localStorage.setItem(
    `atomity:content-recovery:${key}`,
    JSON.stringify({
      formatVersion: 1,
      savedAt: Date.now() - 60_000,
      baseVersion: key === "new" ? null : post().version,
      form: {
        type: "news",
        title,
        slug: title.toLowerCase().replaceAll(" ", "-"),
        excerpt: "",
        content: { type: "doc", content: [{ type: "paragraph" }] },
        fields: {},
      },
    }),
  );
}

function storedDraft(key: string) {
  const raw = localStorage.getItem(`atomity:content-recovery:${key}`);
  return raw ? JSON.parse(raw) : null;
}

function titleValue() {
  return (screen.getByRole("textbox", { name: "Title" }) as HTMLTextAreaElement).value;
}

function savedPost(title: string, version = 4): Post {
  return post({
    title,
    slug: title.toLowerCase().replaceAll(" ", "-"),
    version,
  });
}

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockReturnValue({ matches: false } as unknown as MediaQueryList),
  });
  api.getContentTypes.mockResolvedValue(TYPES);
  api.getPost.mockResolvedValue(post());
});
afterEach(() => cleanup());

describe("ContentEditorCanvas action bar height", () => {
  it("updates the sticky offset after the action bar resizes and cleans up the observer", async () => {
    let height = 53;
    let onResize: ResizeObserverCallback | undefined;
    const observe = vi.fn();
    const disconnect = vi.fn();
    const bounds = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(() => new DOMRect(0, 0, 305, height));

    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: ResizeObserverCallback) {
        onResize = callback;
      }
      observe = observe;
      disconnect = disconnect;
    });

    try {
      const { unmount } = render(<ContentEditorCanvas contentId="p1" />);
      const save = await screen.findByRole("button", { name: "Save draft" });
      const actionBar = save.closest(".sticky");
      const editor = actionBar?.parentElement;

      expect(observe).toHaveBeenCalledWith(actionBar, { box: "border-box" });
      expect(editor?.style.getPropertyValue("--editor-actionbar-h")).toBe("53px");

      height = 87.25;
      await act(async () => {
        onResize?.([], { observe, disconnect } as unknown as ResizeObserver);
      });
      expect(editor?.style.getPropertyValue("--editor-actionbar-h")).toBe("88px");

      unmount();
      expect(disconnect).toHaveBeenCalledTimes(1);
    } finally {
      bounds.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

describe("ContentEdiorCanvas : Issue #4", () => {
  it("saves normally when Ctrl+S is pressed once", async () => {
    // step 1: Mock a successfull backend response;
    api.updatePost.mockResolvedValue(savedPost("First"));

    // Step 2 : Rneder the eidtor with an exisiting artical.
    await loadEditor();

    // Step 3 :  Chnage the article title.
    editTitle("First");

    //Step 4 :  simulate Ctrl + S.
    pressSaveShortcut();

    // Step 5: Verify that only one request was sent.
    await waitFor(() => {
      expect(api.updatePost).toHaveBeenCalledTimes(1);
    });
    // Step 6: Verify that the updated title was submitted.
    expect(api.updatePost).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        title: "First",
      }),
    );
    // Step 7: Verify that no unsaved changes remain.
    await waitFor(() => {
      expect(screen.queryByText("Unsaved changes")).toBeNull();
    });
  });
  //
  it("ignores repeated Ctrl+s pressess while a save is pending ", async () => {
    // Step 1 :  Create Promise that we controle manually
    const request = deferred<Post>();

    // Step 2 : Make updatePOst return this pending Promise.
    api.updatePost.mockReturnValue(request.promise);

    // Step 3 : Load an exisiting article.
    await loadEditor();

    // Step 4 :  LOad an exisiting artical
    editTitle("First");
    // Step 5: Press Ctrl+S six times before the request finishes.
    for (let index = 0; index < 6; index++) {
      pressSaveShortcut();
    }
    // Step 6: Verify that only one request was sent.
    expect(api.updatePost).toHaveBeenCalledTimes(1);

    // Step 7: Simulate the server successfully completing the save.
    await act(async () => {
      request.resolve(savedPost("First"));
      await request.promise;
    });

    // Step 8: Confirm no extra requests were started.
    expect(api.updatePost).toHaveBeenCalledTimes(1);
  });

  it("disables the Save button while a request is pending", async () => {
    // Step 1: Create a controllable pending request.
    const request = deferred<Post>();

    // Step 2: Mock updatePost to return the pending request.
    api.updatePost.mockReturnValue(request.promise);

    // Step 3: Render an existing article.
    await loadEditor();

    // Step 4: Change the title to create unsaved changes.
    editTitle("First");

    // Step 5: Find the Save draft button.
    const saveButton = screen.getByRole("button", {
      name: "Save draft",
    }) as HTMLButtonElement;

    // The button should be enabled before saving.
    expect(saveButton.disabled).toBe(false);

    // Step 6: Click Save draft.
    fireEvent.click(saveButton);

    // Verify the first request started.
    expect(api.updatePost).toHaveBeenCalledTimes(1);

    // Step 7: The button must be disabled during saving.
    expect(saveButton.disabled).toBe(true);

    // Step 8: Try Ctrl+S while the first request is pending.
    pressSaveShortcut();

    // The shortcut must not start another request.
    expect(api.updatePost).toHaveBeenCalledTimes(1);

    // Step 9: Simulate a successful backend response.
    await act(async () => {
      request.resolve(savedPost("First"));
      await request.promise;
    });

    // Step 10: Confirm there were no duplicate requests.
    expect(api.updatePost).toHaveBeenCalledTimes(1);
  });

  it("preserves edits made while a save request is pending", async () => {
    // Step 1: Create a Promise we can control.
    const request = deferred<Post>();

    // Step 2: Keep the API request pending.
    api.updatePost.mockReturnValue(request.promise);

    // Step 3: Load an existing article.
    await loadEditor();

    // Step 4: Change the title to "First".
    editTitle("First");

    // Step 5: Start saving.
    pressSaveShortcut();

    // Verify the first request contains "First".
    expect(api.updatePost).toHaveBeenCalledWith(
      "p1",
      expect.objectContaining({
        title: "First",
      }),
    );

    // Step 6: While saving, change the title again.
    editTitle("Second");

    // Step 7: Complete the first save request.
    await act(async () => {
      request.resolve(savedPost("First"));
      await request.promise;
    });

    // Step 8: Verify the newer title was preserved.
    const titleInput = screen.getByRole("textbox", {
      name: "Title",
    }) as HTMLInputElement;

    expect(titleInput.value).toBe("Second");

    // Step 9: The newer title must still be unsaved.
    await waitFor(() => {
      expect(screen.getByText("Unsaved changes")).toBeTruthy();
    });

    // Step 10: Only the original request was sent.
    expect(api.updatePost).toHaveBeenCalledTimes(1);
  });

  it("saves subsequent edits using the latest post version", async () => {
    // Step 1: Create a pending request that we control.
    const firstRequest = deferred<Post>();

    // Step 2: Configure two API responses.
    api.updatePost
      .mockReturnValueOnce(firstRequest.promise)
      .mockResolvedValueOnce(savedPost("Second", 5));

    // Step 3: Render the editor.
    await loadEditor();

    // Step 4: Change the title and start the first save.
    editTitle("First");
    pressSaveShortcut();

    // Step 5: Confirm the first request started.
    expect(api.updatePost).toHaveBeenCalledTimes(1);

    // Step 6: Make new edits while the first save is pending.
    editTitle("Second");

    // Step 7: Complete the first request with version 4.
    await act(async () => {
      firstRequest.resolve(savedPost("First", 4));
      await firstRequest.promise;
    });

    // Step 8: The newer changes must still be unsaved.
    expect(
      (
        screen.getByRole("textbox", {
          name: "Title",
        }) as HTMLInputElement
      ).value,
    ).toBe("Second");

    expect(screen.getByText("Unsaved changes")).toBeTruthy();

    // Step 9: Start a second save.
    pressSaveShortcut();

    // Step 10: Verify the second API request.
    await waitFor(() => {
      expect(api.updatePost).toHaveBeenCalledTimes(2);
    });

    // Step 11: Verify the latest title and server version.
    expect(api.updatePost).toHaveBeenNthCalledWith(
      2,
      "p1",
      expect.objectContaining({
        title: "Second",
        version: 4,
      }),
    );

    // Step 12: Verify the newer changes were saved.
    await waitFor(() => {
      expect(screen.queryByText("Unsaved changes")).toBeNull();
    });
  });

  it("allows retrying after a failed save request", async () => {
    // Step 1: Create a request we can control.
    const firstRequest = deferred<Post>();

    // Step 2: The first request stays pending,
    // while the second request will succeed.
    api.updatePost
      .mockReturnValueOnce(firstRequest.promise)
      .mockResolvedValueOnce(savedPost("First", 4));

    // Step 3: Load an existing article.
    await loadEditor();

    // Step 4: Edit the title.
    editTitle("First");

    // Step 5: Start the first save request.
    pressSaveShortcut();

    // Step 6: Confirm the first request started.
    expect(api.updatePost).toHaveBeenCalledTimes(1);

    // Step 7: Simulate a network failure.
    await act(async () => {
      firstRequest.reject(new Error("Network unavailable"));
    });

    // Step 8: The changes must still be unsaved.
    expect(screen.getByText("Unsaved changes")).toBeTruthy();

    // Step 9: Retry saving by pressing Ctrl+S.
    pressSaveShortcut();

    // Step 10: Verify that a second request started.
    await waitFor(() => {
      expect(api.updatePost).toHaveBeenCalledTimes(2);
    });

    // Step 11: Verify that the retry contains the correct data.
    expect(api.updatePost).toHaveBeenNthCalledWith(
      2,
      "p1",
      expect.objectContaining({
        title: "First",
        version: 3,
      }),
    );

    // Step 12: Confirm the retry completed successfully.
    await waitFor(() => {
      expect(screen.queryByText("Unsaved changes")).toBeNull();
    });
  });

  it("allows saving after correcting a validation error", async () => {
    // Step 1: Mock a successful backend response.
    api.updatePost.mockResolvedValue(savedPost("First", 4));

    // Step 2: Load an existing article.
    await loadEditor();

    // Step 3: Enter an invalid title (201 characters).
    editTitle("x".repeat(201));

    // Step 4: Attempt to save the invalid form.
    pressSaveShortcut();

    // Step 5: Verify no API request was sent.
    expect(api.updatePost).not.toHaveBeenCalled();

    // Step 6: Correct the invalid title.
    editTitle("First");

    // Step 7: Try saving again.
    pressSaveShortcut();

    // Step 8: Verify saving works after validation.
    await waitFor(() => {
      expect(api.updatePost).toHaveBeenCalledTimes(1);
    });

    // Step 9: Verify the correct title was submitted.
    expect(api.updatePost).toHaveBeenCalledWith(
      "p1",
      expect.objectContaining({
        title: "First",
        version: 3,
      }),
    );

    // Step 10: Verify that the changes were saved.
    await waitFor(() => {
      expect(screen.queryByText("Unsaved changes")).toBeNull();
    });
  });

  it("does not save again after a successful save without new edits", async () => {
    // Step 1: Mock a successful backend response.
    api.updatePost.mockResolvedValue(savedPost("First", 4));

    // Step 2: Load an existing article.
    await loadEditor();

    // Step 3: Change the article title.
    editTitle("First");

    // Step 4: Save the change.
    pressSaveShortcut();

    await waitFor(() => {
      expect(api.updatePost).toHaveBeenCalledTimes(1);
    });

    // Step 5: Wait until the save finishes.
    await waitFor(() => {
      expect(screen.queryByText("Unsaved changes")).toBeNull();
    });

    // Step 6: Verify the Save button is disabled.
    const saveButton = screen.getByRole("button", {
      name: "Save draft",
    }) as HTMLButtonElement;

    expect(saveButton.disabled).toBe(true);

    // Step 7: Press Ctrl+S five more times.
    for (let i = 0; i < 5; i++) {
      pressSaveShortcut();
    }

    // Step 8: No additional requests should be sent.
    expect(api.updatePost).toHaveBeenCalledTimes(1);
  });

  it("does not save an unchanged post when Ctrl+S is pressed", async () => {
    // Step 1: Load an existing article.
    await loadEditor();

    // Step 2: Confirm the Save button is disabled.
    const saveButton = screen.getByRole("button", {
      name: "Save draft",
    }) as HTMLButtonElement;

    expect(saveButton.disabled).toBe(true);

    // Step 3: Press Ctrl+S without editing anything.
    pressSaveShortcut();

    // Step 4: No update request should be sent.
    expect(api.updatePost).not.toHaveBeenCalled();
  });

  it("preserves genuine version-conflict handling", async () => {
    // Step 1: Simulate a genuine backend version conflict.
    api.updatePost.mockRejectedValue(
      new ApiError(
        "VERSION_CONFLICT",
        "The article has been modified by another editor.",
        409,
      ),
    );

    // Step 2: Load an existing article.
    await loadEditor();

    // Step 3: Change the article title.
    editTitle("First");

    // Step 4: Attempt to save with Ctrl+S.
    pressSaveShortcut();

    // Step 5: Verify one API request was sent.
    await waitFor(() => {
      expect(api.updatePost).toHaveBeenCalledTimes(1);
    });

    // Step 6: Verify that the conflict warning appears.
    expect(await screen.findByText("Newer version available")).toBeTruthy();

    // Step 7: The Save button must be disabled.
    const saveButton = screen.getByRole("button", {
      name: "Save draft",
    }) as HTMLButtonElement;

    expect(saveButton.disabled).toBe(true);

    // Step 8: Press Ctrl+S again after the conflict.
    pressSaveShortcut();

    // Step 9: Verify no unsafe retry was sent.
    expect(api.updatePost).toHaveBeenCalledTimes(1);

    // Step 10: The user must still be able to reload.
    expect(
      screen.getByRole("button", {
        name: "Reload latest",
      }),
    ).toBeTruthy();
  });

  it("shows recovery banner when a local draft exists and allows restoring it", async () => {
    localStorage.setItem(
      "atomity:content-recovery:p1",
      JSON.stringify({
        formatVersion: 1,
        savedAt: Date.now(),
        baseVersion: post().version,
        form: {
          type: "news",
          title: "Recovered Unsaved Title",
          slug: "recovered-unsaved-title",
          excerpt: "",
          content: { type: "doc", content: [{ type: "paragraph" }] },
          fields: {},
        },
      }),
    );

    await loadEditor();

    expect(await screen.findByText(/An unsaved recovery draft is available/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Restore draft" }));

    expect(screen.queryByText(/An unsaved recovery draft is available/)).toBeNull();
    const titleInput = screen.getByRole("textbox", { name: "Title" }) as HTMLTextAreaElement;
    expect(titleInput.value).toBe("Recovered Unsaved Title");
  });

  it("removes recovery draft and hides banner when Discard is clicked", async () => {
    localStorage.setItem(
      "atomity:content-recovery:p1",
      JSON.stringify({
        formatVersion: 1,
        savedAt: Date.now(),
        baseVersion: post().version,
        form: {
          type: "news",
          title: "Discard Me",
          slug: "discard-me",
          excerpt: "",
          content: { type: "doc", content: [{ type: "paragraph" }] },
          fields: {},
        },
      }),
    );

    await loadEditor();

    expect(await screen.findByText(/An unsaved recovery draft is available/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Discard" }));

    expect(screen.queryByText(/An unsaved recovery draft is available/)).toBeNull();
    expect(localStorage.getItem("atomity:content-recovery:p1")).toBeNull();
  });

  it("persists draft to storage as the user edits", async () => {
    await loadEditor();
    editTitle("Freshly Typed Title");

    await waitFor(() => {
      const saved = localStorage.getItem("atomity:content-recovery:p1");
      expect(saved).not.toBeNull();
      expect(JSON.parse(saved!).form.title).toBe("Freshly Typed Title");
    });
  });

  it("replaces the pending recovery draft with edits made while its banner is visible", async () => {
    storePendingDraft();

    await loadEditor();
    expect(await screen.findByText(/An unsaved recovery draft is available/)).toBeTruthy();
    expect(screen.getByText(/Editing now will replace this recovery draft/)).toBeTruthy();

    editTitle("First");

    await waitFor(() => {
      expect(storedDraft("p1")?.form.title).toBe("First");
    });
    // The pending draft stays restorable for this visit.
    expect(screen.getByText(/An unsaved recovery draft is available/)).toBeTruthy();
  });

  it("offers the latest edits after the editor is left and reopened (browser Back/Forward)", async () => {
    storePendingDraft();

    await loadEditor();
    await screen.findByText(/An unsaved recovery draft is available/);
    editTitle("First");
    await waitFor(() => expect(storedDraft("p1")?.form.title).toBe("First"));

    // Back unmounts the editor; Forward mounts a fresh one.
    cleanup();
    await loadEditor();

    expect(await screen.findByText(/An unsaved recovery draft is available/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restore draft" }));
    expect(titleValue()).toBe("First");
  });

  it("does not touch the pending recovery draft on mount or re-render without edits", async () => {
    storePendingDraft();
    const before = localStorage.getItem("atomity:content-recovery:p1");

    const { rerender } = render(<ContentEditorCanvas contentId="p1" />);
    await screen.findByText(/An unsaved recovery draft is available/);
    rerender(<ContentEditorCanvas contentId="p1" />);

    expect(localStorage.getItem("atomity:content-recovery:p1")).toBe(before);
  });

  it("keeps the pending recovery draft when Save or Publish is used without edits", async () => {
    storePendingDraft();
    api.publishPost.mockResolvedValue(post({ status: "PUBLISHED" }));

    await loadEditor();
    await screen.findByText(/An unsaved recovery draft is available/);

    pressSaveShortcut();
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));

    await waitFor(() => expect(api.publishPost).toHaveBeenCalledTimes(1));
    expect(api.updatePost).not.toHaveBeenCalled();
    expect(storedDraft("p1")?.form.title).toBe("Unresolved Important Draft");
    expect(screen.getByText(/An unsaved recovery draft is available/)).toBeTruthy();
  });

  it("removes the replaced recovery draft after a successful save", async () => {
    storePendingDraft();
    api.updatePost.mockResolvedValue(savedPost("First"));

    await loadEditor();
    await screen.findByText(/An unsaved recovery draft is available/);
    editTitle("First");
    await waitFor(() => expect(storedDraft("p1")?.form.title).toBe("First"));

    pressSaveShortcut();

    await waitFor(() => expect(api.updatePost).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      expect(localStorage.getItem("atomity:content-recovery:p1")).toBeNull();
    });
  });

  it("restores and re-persists the pending draft when Restore is clicked after editing", async () => {
    storePendingDraft();

    await loadEditor();
    await screen.findByText(/An unsaved recovery draft is available/);
    editTitle("First");
    await waitFor(() => expect(storedDraft("p1")?.form.title).toBe("First"));

    fireEvent.click(screen.getByRole("button", { name: "Restore draft" }));

    expect(titleValue()).toBe("Unresolved Important Draft");
    await waitFor(() => {
      expect(storedDraft("p1")?.form.title).toBe("Unresolved Important Draft");
    });
  });

  it("keeps persisting current edits after Discard is clicked post-edit", async () => {
    storePendingDraft();

    await loadEditor();
    await screen.findByText(/An unsaved recovery draft is available/);
    editTitle("First");
    await waitFor(() => expect(storedDraft("p1")?.form.title).toBe("First"));

    fireEvent.click(screen.getByRole("button", { name: "Discard" }));

    expect(screen.queryByText(/An unsaved recovery draft is available/)).toBeNull();
    await waitFor(() => expect(storedDraft("p1")?.form.title).toBe("First"));

    editTitle("Second");
    await waitFor(() => expect(storedDraft("p1")?.form.title).toBe("Second"));
  });

  it("keeps the pending draft when the first replacing write fails, even after a later save", async () => {
    storePendingDraft();
    api.updatePost.mockResolvedValue(savedPost("First"));
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    });

    try {
      await loadEditor();
      await screen.findByText(/An unsaved recovery draft is available/);
      editTitle("First");

      expect(titleValue()).toBe("First");
      expect(storedDraft("p1")?.form.title).toBe("Unresolved Important Draft");

      pressSaveShortcut();
      await waitFor(() => expect(api.updatePost).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.queryByText("Unsaved changes")).toBeNull());
    } finally {
      setItem.mockRestore();
    }

    expect(storedDraft("p1")?.form.title).toBe("Unresolved Important Draft");
  });

  it("keeps edits typed during an in-flight save in the recovery draft", async () => {
    storePendingDraft();
    const request = deferred<Post>();
    api.updatePost.mockReturnValueOnce(request.promise);

    await loadEditor();
    await screen.findByText(/An unsaved recovery draft is available/);
    editTitle("First");
    await waitFor(() => expect(storedDraft("p1")?.form.title).toBe("First"));

    pressSaveShortcut();
    expect(api.updatePost).toHaveBeenCalledTimes(1);
    editTitle("Second");

    await act(async () => {
      request.resolve(savedPost("First"));
    });

    await waitFor(() => expect(storedDraft("p1")?.form.title).toBe("Second"));
  });

  it("replaces and re-offers the pending draft in the /content/new flow", async () => {
    storePendingDraft("new");

    render(<ContentEditorCanvas initialType="news" />);
    await screen.findByText(/An unsaved recovery draft is available/);
    editTitle("Fresh new title");
    await waitFor(() => expect(storedDraft("new")?.form.title).toBe("Fresh new title"));

    cleanup();
    render(<ContentEditorCanvas initialType="news" />);

    expect(await screen.findByText(/An unsaved recovery draft is available/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restore draft" }));
    expect(titleValue()).toBe("Fresh new title");
  });

  it("retains recovery draft if save fails, and cleans it up after successful save", async () => {
    localStorage.setItem(
      "atomity:content-recovery:p1",
      JSON.stringify({
        formatVersion: 1,
        savedAt: Date.now(),
        baseVersion: post().version,
        form: {
          type: "news",
          title: "Restored Form",
          slug: "restored-form",
          excerpt: "",
          content: { type: "doc", content: [{ type: "paragraph" }] },
          fields: {},
        },
      }),
    );

    const firstRequest = deferred<Post>();
    api.updatePost
      .mockReturnValueOnce(firstRequest.promise)
      .mockResolvedValueOnce(savedPost("Restored Form", 4));

    await loadEditor();
    fireEvent.click(screen.getByRole("button", { name: "Restore draft" }));

    pressSaveShortcut();
    expect(api.updatePost).toHaveBeenCalledTimes(1);

    await act(async () => {
      firstRequest.reject(new Error("Server Failure"));
    });

    expect(localStorage.getItem("atomity:content-recovery:p1")).not.toBeNull();

    pressSaveShortcut();

    await waitFor(() => {
      expect(api.updatePost).toHaveBeenCalledTimes(2);
    });

    await waitFor(() => {
      expect(localStorage.getItem("atomity:content-recovery:p1")).toBeNull();
    });
  });

  it("preserves baseVersion when a restored draft is saved", async () => {
    api.getPost.mockResolvedValue(post({ version: 10 }));
    api.updatePost.mockResolvedValue(savedPost("Restored Title", 3));

    localStorage.setItem(
      "atomity:content-recovery:p1",
      JSON.stringify({
        formatVersion: 1,
        savedAt: Date.now(),
        baseVersion: 2,
        form: {
          type: "news",
          title: "Restored Title",
          slug: "restored-title",
          excerpt: "",
          content: { type: "doc", content: [{ type: "paragraph" }] },
          fields: {},
        },
      }),
    );

    await loadEditor();
    fireEvent.click(screen.getByRole("button", { name: "Restore draft" }));

    pressSaveShortcut();

    await waitFor(() => {
      expect(api.updatePost).toHaveBeenCalledWith(
        "p1",
        expect.objectContaining({
          title: "Restored Title",
          version: 2,
        }),
      );
    });
  });
});

describe("ContentEditorCanvas : delete action", () => {
  it("deletes a draft after confirmation, navigates to /content and removes recovery draft", async () => {
    writeRecoveryDraft(
      "p1",
      {
        type: "news",
        title: "Draft in recovery",
        slug: "draft-in-recovery",
        excerpt: "",
        content: { type: "doc" },
        fields: {},
      },
      1,
    );
    expect(readRecoveryDraft("p1")).not.toBeNull();

    api.getPost.mockResolvedValue(post({ status: "DRAFT" }));
    api.deletePost.mockResolvedValue(undefined);

    await loadEditor();
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));

    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(api.deletePost).toHaveBeenCalledWith("p1");
    });
    expect(router.replace).toHaveBeenCalledWith("/content");
    expect(readRecoveryDraft("p1")).toBeNull();
  });

  it("keeps the confirmation dialog open and does not navigate away when deletion fails", async () => {
    api.getPost.mockResolvedValue(post({ status: "DRAFT" }));
    api.deletePost.mockRejectedValue(new Error("Network error"));

    await loadEditor();
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));

    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(api.deletePost).toHaveBeenCalledWith("p1");
    });

    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText("Delete content?")).toBeTruthy();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("allows deleting an archived item", async () => {
    api.getPost.mockResolvedValue(post({ status: "ARCHIVED" }));
    api.deletePost.mockResolvedValue(undefined);

    await loadEditor();
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(api.deletePost).toHaveBeenCalledWith("p1");
    });
  });

  it("does not offer delete for published items", async () => {
    api.getPost.mockResolvedValue(post({ status: "PUBLISHED" }));

    await loadEditor();
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));

    expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
  });
});
describe("ContentEditorCanvas : Issue #47", () => {
  it("keeps the properties sidebar independently scrollable on large screens", async () => {
    await loadEditor();
    const sidebar = screen.getByRole("complementary", { name: "Content settings" });
    // jsdom cannot measure real scrolling, so assert the classes that make the
    // sidebar sticky and independently scrollable at the lg breakpoint.
    const classes = sidebar.className.split(" ");
    expect(classes).toContain("lg:self-start");
    expect(classes).toContain("lg:sticky");
    expect(classes).toContain("lg:top-[calc(var(--page-pad)_+_var(--editor-actionbar-h))]");
    expect(classes).toContain("lg:max-h-[calc(100dvh_-_var(--shell-topbar-h)_-_var(--editor-actionbar-h)_-_var(--page-pad)_-_var(--page-pad))]");
    expect(classes).toContain("lg:overflow-y-auto");
  expect(classes).toContain("lg:overscroll-contain");
  });
});

describe("ContentEditorCanvas : Issue #66", () => {
  let RichTextEditor: typeof import("./RichTextEditor").RichTextEditor;
  let origClientRects: PropertyDescriptor | undefined;
  let origBounding: PropertyDescriptor | undefined;

  beforeAll(async () => {
    ({ RichTextEditor } = await vi.importActual<typeof import("./RichTextEditor")>("./RichTextEditor"));
    const zeroRect = {
      top: 0,
      bottom: 0,
      left: 0,
      right: 0,
      width: 0,
      height: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect;
    origClientRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
    origBounding = Object.getOwnPropertyDescriptor(Range.prototype, "getBoundingClientRect");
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
    if (origClientRects) Object.defineProperty(Range.prototype, "getClientRects", origClientRects);
    else delete (Range.prototype as unknown as Record<string, unknown>).getClientRects;
    if (origBounding) Object.defineProperty(Range.prototype, "getBoundingClientRect", origBounding);
    else delete (Range.prototype as unknown as Record<string, unknown>).getBoundingClientRect;
  });

  it("sticks the real formatting toolbar below the action bar", async () => {
    render(<RichTextEditor value={paragraph("A long draft")} onChange={() => {}} />);
    const toolbar = await screen.findByRole("toolbar", { name: "Formatting" });
    const classes = toolbar.className.split(" ");
    expect(classes).toContain("top-[var(--editor-actionbar-h)]");
    expect(classes).not.toContain("top-0");
  });
});

describe("ContentEditorCanvas : focus on invalid field", () => {
  let focusSpy: ReturnType<typeof vi.spyOn>;
  let scrollIntoViewMock: ReturnType<typeof vi.fn<Element["scrollIntoView"]>>;

  beforeEach(() => {
    focusSpy = vi.spyOn(HTMLElement.prototype, "focus");
    scrollIntoViewMock = vi.fn<Element["scrollIntoView"]>();
    Element.prototype.scrollIntoView = scrollIntoViewMock;
  });

  afterEach(() => {
    focusSpy?.mockRestore();
  });

  async function expectFocused(element: HTMLElement | null, behavior: ScrollBehavior = "smooth") {
    expect(element).not.toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(element));
    expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: "center", behavior });
    expect(scrollIntoViewMock.mock.instances.at(-1)).toBe(element);
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
    expect(focusSpy.mock.instances.at(-1)).toBe(element);
  }

  it("focuses Title on save() validation error and respects reduced motion", async () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true } as unknown as MediaQueryList);
    await loadEditor();
    editTitle("x".repeat(201));
    pressSaveShortcut();

    await expectFocused(screen.getByRole("textbox", { name: "Title" }), "auto");
  });

  it("focuses body on publish() validation error", async () => {
    api.getPost.mockResolvedValue(post({ title: "Title", content: { type: "doc" } }));
    await loadEditor();
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));

    await expectFocused(document.querySelector('[data-field-target="body"]'));
  });

  it("focuses custom sidebar field (Documentation / Section) on publish() validation error", async () => {
    api.getPost.mockResolvedValue(post({ type: "docs", title: "Doc", fields: {} }));
    await loadEditor();
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));

    await expectFocused(document.getElementById("field-section"));
  });

  it("focuses Section rather than hidden invalid slug format when Publish is clicked", async () => {
    api.getPost.mockResolvedValue(
      post({ type: "docs", title: "Doc", slug: "Invalid Slug", fields: {} }),
    );
    await loadEditor();
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));

    await expectFocused(document.getElementById("field-section"));
  });

  it("focuses the format-invalid field on failing Draft Save even when higher-priority publish-only problems exist", async () => {
    api.getPost.mockResolvedValue(
      post({ type: "docs", title: "", content: { type: "doc" }, fields: {} }),
    );

    await loadEditor();
    const slugInput = document.getElementById("slug") as HTMLInputElement;
    fireEvent.change(slugInput, { target: { value: "Invalid Slug" } });

    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    expect(api.updatePost).not.toHaveBeenCalled();
    await expectFocused(slugInput);
  });

  it("does not scroll or move focus on a successful Save", async () => {
    api.updatePost.mockResolvedValue(savedPost("Valid Title", 4));
    await loadEditor();
    editTitle("Valid Title");

    const saveButton = screen.getByRole("button", { name: "Save draft" });
    saveButton.focus();
    focusSpy.mockClear();

    fireEvent.click(saveButton);

    await waitFor(() => expect(api.updatePost).toHaveBeenCalledTimes(1));
    expect(document.activeElement).toBe(saveButton);
    expect(scrollIntoViewMock).not.toHaveBeenCalled();
    expect(focusSpy).not.toHaveBeenCalledWith({ preventScroll: true });
  });

  it("re-runs scroll and focus on repeated validation failures", async () => {
    api.getPost.mockResolvedValue(post({ type: "docs", title: "Doc", fields: {} }));
    await loadEditor();

    const publishButton = screen.getByRole("button", { name: "Publish" });
    const sectionInput = document.getElementById("field-section");

    fireEvent.click(publishButton);
    await expectFocused(sectionInput);
    expect(scrollIntoViewMock).toHaveBeenCalledTimes(1);

    publishButton.focus();
    focusSpy.mockClear();

    fireEvent.click(publishButton);
    await expectFocused(sectionInput);
    expect(scrollIntoViewMock).toHaveBeenCalledTimes(2);
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("focuses #slug when server returns SLUG_TAKEN", async () => {
    api.updatePost.mockRejectedValue(new ApiError("SLUG_TAKEN", "Taken", 409));
    await loadEditor();
    editTitle("Taken");
    pressSaveShortcut();

    await expectFocused(document.getElementById("slug"));
  });

  it("focuses missing required field on realistic server NOT_PUBLISHABLE response", async () => {
    const req = deferred<Post>();
    api.getPost.mockResolvedValue(post({ type: "docs", title: "Doc", fields: { section: "Intro" } }));
    api.publishPost.mockReturnValue(req.promise);

    await loadEditor();
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));

    const sectionInput = document.getElementById("field-section") as HTMLInputElement;
    fireEvent.change(sectionInput, { target: { value: "" } });

    await act(async () =>
      req.reject(new ApiError("NOT_PUBLISHABLE", "Add the Section field before publishing.", 422)),
    );

    expect(await screen.findByText("Add the Section field before publishing.")).toBeTruthy();
    await expectFocused(sectionInput);
  });

  it.each([
    ["conflict", new ApiError("VERSION_CONFLICT", "Conflict", 409)],
    ["validation", new ApiError("VALIDATION_ERROR", "Invalid", 400)],
    ["other", new ApiError("NETWORK_ERROR", "Offline", 500)],
  ])("does not move focus or scroll on %s error", async (_kind, error) => {
    api.updatePost.mockRejectedValue(error);
    await loadEditor();
    editTitle("Edit");

    const anchor = screen.getByRole("button", { name: "More actions" });
    anchor.focus();
    focusSpy.mockClear();
    pressSaveShortcut();

    await waitFor(() => expect(api.updatePost).toHaveBeenCalledTimes(1));
    expect(document.activeElement).toBe(anchor);
    expect(scrollIntoViewMock).not.toHaveBeenCalled();
    expect(focusSpy).not.toHaveBeenCalledWith({ preventScroll: true });
  });
});

describe("ContentEditorCanvas : returning to the list", () => {
  const LIST_VIEW = "/content?type=news&status=DRAFT&q=audit&page=2";

  it("the Content link leads back to the list view the item was opened from", async () => {
    api.getPost.mockResolvedValue(post());
    render(<ContentEditorCanvas contentId="p1" listHref={LIST_VIEW} />);

    const link = await screen.findByRole("link", { name: "Content" });
    expect(link.getAttribute("href")).toBe(LIST_VIEW);
  });

  it("the Content link is plain /content when the item was opened without a list view", async () => {
    api.getPost.mockResolvedValue(post());
    render(<ContentEditorCanvas contentId="p1" />);

    const link = await screen.findByRole("link", { name: "Content" });
    expect(link.getAttribute("href")).toBe("/content");
  });

  it("a new item's Content link stays plain /content", async () => {
    render(<ContentEditorCanvas initialType="news" />);

    const link = await screen.findByRole("link", { name: "Content" });
    expect(link.getAttribute("href")).toBe("/content");
  });

  it("after deleting, goes back to the list view the item was opened from", async () => {
    api.getPost.mockResolvedValue(post({ status: "DRAFT" }));
    api.deletePost.mockResolvedValue(undefined);
    render(<ContentEditorCanvas contentId="p1" listHref={LIST_VIEW} />);
    await screen.findByRole("textbox", { name: "Title" });

    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(api.deletePost).toHaveBeenCalledWith("p1"));
    expect(router.replace).toHaveBeenCalledWith(LIST_VIEW);
  });

  it("the not-found screen links back to the list view the item was opened from", async () => {
    api.getPost.mockRejectedValue(new ApiError("NOT_FOUND", "Not found", 404));
    render(<ContentEditorCanvas contentId="gone" listHref={LIST_VIEW} />);

    const link = await screen.findByRole("link", { name: "Back to content" });
    expect(link.getAttribute("href")).toBe(LIST_VIEW);
  });

  it("the not-found screen links to plain /content without a list view", async () => {
    api.getPost.mockRejectedValue(new ApiError("NOT_FOUND", "Not found", 404));
    render(<ContentEditorCanvas contentId="gone" />);

    const link = await screen.findByRole("link", { name: "Back to content" });
    expect(link.getAttribute("href")).toBe("/content");
  });
});

describe("ContentEditorCanvas : duplicate action (Issue #88)", () => {
  const LIST_VIEW = "/content?type=news&status=DRAFT&q=audit&page=2";

  it.each(["DRAFT", "PUBLISHED", "ARCHIVED"] as const)(
    "shows Duplicate in More actions for an existing %s post",
    async (status) => {
      api.getPost.mockResolvedValue(post({ status }));
      await loadEditor();

      fireEvent.click(screen.getByRole("button", { name: "More actions" }));
      expect(screen.getByRole("menuitem", { name: "Duplicate" })).toBeTruthy();
    },
  );

  it("does not show Duplicate for a new, unsaved content item", async () => {
    render(<ContentEditorCanvas initialType="news" />);
    await screen.findByRole("textbox", { name: "Title" });

    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Duplicate" })).toBeNull();
  });

  it("duplicates a clean post, shows success toast, and navigates with router.push preserving listHref", async () => {
    api.getPost.mockResolvedValue(post({ status: "DRAFT" }));
    api.duplicatePost.mockResolvedValue(post({ id: "p-copy", slug: "hello-copy", status: "DRAFT" }));

    render(<ContentEditorCanvas contentId="p1" listHref={LIST_VIEW} />);
    await screen.findByRole("textbox", { name: "Title" });

    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));

    await waitFor(() => {
      expect(api.duplicatePost).toHaveBeenCalledTimes(1);
      expect(api.duplicatePost).toHaveBeenCalledWith("p1");
    });
    expect(api.updatePost).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith("Duplicate created.");
    expect(router.push).toHaveBeenCalledWith(
      `/content/p-copy?returnTo=${encodeURIComponent(LIST_VIEW)}`,
    );
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("prompts for confirmation when dirty, does not duplicate on Cancel, and preserves unsaved edits", async () => {
    api.getPost.mockResolvedValue(post({ status: "DRAFT" }));
    await loadEditor();

    editTitle("Unsaved Draft Title");
    await waitFor(() => {
      expect(readRecoveryDraft("p1")?.form.title).toBe("Unsaved Draft Title");
    });

    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));

    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText("Duplicate saved version?")).toBeTruthy();
    expect(screen.getByText(/last saved server version/i)).toBeTruthy();
    expect(screen.getByText(/unsaved edits won't be included/i)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.duplicatePost).not.toHaveBeenCalled();
    expect(api.updatePost).not.toHaveBeenCalled();
    expect(titleValue()).toBe("Unsaved Draft Title");
    expect(readRecoveryDraft("p1")?.form.title).toBe("Unsaved Draft Title");
  });

  it("duplicates a dirty draft after confirmation without calling updatePost and preserves recovery draft", async () => {
    api.getPost.mockResolvedValue(post({ status: "DRAFT" }));
    api.duplicatePost.mockResolvedValue(post({ id: "p-copy", slug: "hello-copy", status: "DRAFT" }));

    await loadEditor();
    editTitle("Unsaved Draft Title");
    await waitFor(() => {
      expect(readRecoveryDraft("p1")?.form.title).toBe("Unsaved Draft Title");
    });

    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
    fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));

    await waitFor(() => {
      expect(api.duplicatePost).toHaveBeenCalledTimes(1);
      expect(api.duplicatePost).toHaveBeenCalledWith("p1");
    });
    expect(api.updatePost).not.toHaveBeenCalled();
    expect(readRecoveryDraft("p1")?.form.title).toBe("Unsaved Draft Title");
    expect(router.push).toHaveBeenCalledWith("/content/p-copy");
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("duplicates a published post with unsaved edits without saving changes to the live item", async () => {
    api.getPost.mockResolvedValue(post({ status: "PUBLISHED", publishedAt: "2026-01-02T00:00:00Z" }));
    api.duplicatePost.mockResolvedValue(post({ id: "p-pub-copy", slug: "hello-copy", status: "DRAFT" }));

    await loadEditor();
    editTitle("Unpublished Live Edit");
    await waitFor(() => {
      expect(readRecoveryDraft("p1")?.form.title).toBe("Unpublished Live Edit");
    });

    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));

    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));

    await waitFor(() => {
      expect(api.duplicatePost).toHaveBeenCalledTimes(1);
      expect(api.duplicatePost).toHaveBeenCalledWith("p1");
    });
    expect(api.updatePost).not.toHaveBeenCalled();
    expect(readRecoveryDraft("p1")?.form.title).toBe("Unpublished Live Edit");
    expect(router.push).toHaveBeenCalledWith("/content/p-pub-copy");
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("disables Duplicate, blocks repeated requests, and does not show Saving… while duplicating", async () => {
    const req = deferred<Post>();
    api.duplicatePost.mockReturnValueOnce(req.promise);

    await loadEditor();
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));

    expect(api.duplicatePost).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Saving…")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    const duplicateItem = screen.getByRole("menuitem", { name: "Duplicate" }) as HTMLButtonElement;
    expect(duplicateItem.disabled).toBe(true);
    fireEvent.click(duplicateItem);
    expect(api.duplicatePost).toHaveBeenCalledTimes(1);

    await act(async () => {
      req.resolve(post({ id: "p-copy", slug: "hello-copy", status: "DRAFT" }));
      await req.promise;
    });

    expect(router.push).toHaveBeenCalledWith("/content/p-copy");
  });

  it("keeps the user on the editor, shows error feedback, preserves recovery draft, and allows retry after failure", async () => {
    storePendingDraft("p1", "Kept Recovery Draft");
    api.duplicatePost
      .mockRejectedValueOnce(new Error("Server unavailable"))
      .mockResolvedValueOnce(post({ id: "p-copy", slug: "hello-copy", status: "DRAFT" }));

    await loadEditor();
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));

    await waitFor(() => {
      expect(api.duplicatePost).toHaveBeenCalledTimes(1);
      expect(toast.error).toHaveBeenCalledWith("Server unavailable");
    });
    expect(router.push).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Title" })).toBeTruthy();
    expect(readRecoveryDraft("p1")?.form.title).toBe("Kept Recovery Draft");

    // Retry succeeds.
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));

    await waitFor(() => {
      expect(api.duplicatePost).toHaveBeenCalledTimes(2);
    });
    expect(router.push).toHaveBeenCalledWith("/content/p-copy");
  });

  it("keeps the dirty confirmation dialog open on failure, preserves edits and recovery draft, and allows retry", async () => {
    api.duplicatePost
      .mockRejectedValueOnce(new Error("Network error"))
      .mockResolvedValueOnce(post({ id: "p-copy", slug: "hello-copy", status: "DRAFT" }));

    await loadEditor();
    editTitle("Dirty Title Before Error");
    await waitFor(() => {
      expect(readRecoveryDraft("p1")?.form.title).toBe("Dirty Title Before Error");
    });

    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
    fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));

    await waitFor(() => {
      expect(api.duplicatePost).toHaveBeenCalledTimes(1);
      expect(toast.error).toHaveBeenCalledWith("Network error");
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(router.push).not.toHaveBeenCalled();
    expect(titleValue()).toBe("Dirty Title Before Error");
    expect(readRecoveryDraft("p1")?.form.title).toBe("Dirty Title Before Error");

    fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));
    await waitFor(() => {
      expect(api.duplicatePost).toHaveBeenCalledTimes(2);
    });
    expect(router.push).toHaveBeenCalledWith("/content/p-copy");
  });

  it("disables Duplicate during an existing version conflict", async () => {
    api.updatePost.mockRejectedValue(
      new ApiError("VERSION_CONFLICT", "The article has been modified by another editor.", 409),
    );

    await loadEditor();
    editTitle("Conflicting Edit");
    pressSaveShortcut();

    expect(await screen.findByText("Newer version available")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    const duplicateItem = screen.getByRole("menuitem", { name: "Duplicate" }) as HTMLButtonElement;
    expect(duplicateItem.disabled).toBe(true);
    fireEvent.click(duplicateItem);
    expect(api.duplicatePost).not.toHaveBeenCalled();
  });

  it("closes the duplicate confirmation dialog and preserves edits if a version conflict occurs while open", async () => {
    api.updatePost.mockRejectedValue(
      new ApiError("VERSION_CONFLICT", "The article has been modified by another editor.", 409),
    );

    await loadEditor();
    editTitle("Dirty Title");
    await waitFor(() => {
      expect(readRecoveryDraft("p1")?.form.title).toBe("Dirty Title");
    });

    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
    expect(screen.getByRole("dialog")).toBeTruthy();

    // Trigger a conflict via Ctrl+S while the modal is open.
    pressSaveShortcut();
    expect(await screen.findByText("Newer version available")).toBeTruthy();

    // The misleading dialog closes immediately so the conflict warning is clearly visible.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.duplicatePost).not.toHaveBeenCalled();
    expect(titleValue()).toBe("Dirty Title");
    expect(readRecoveryDraft("p1")?.form.title).toBe("Dirty Title");
    expect(screen.getByRole("button", { name: "Reload latest" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    const duplicateItem = screen.getByRole("menuitem", { name: "Duplicate" }) as HTMLButtonElement;
    expect(duplicateItem.disabled).toBe(true);
  });
});

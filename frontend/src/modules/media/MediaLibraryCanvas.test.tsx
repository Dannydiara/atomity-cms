// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Media } from "@/types/media";
import { listMedia, updateMediaAlt, uploadMedia } from "./api";
import { MediaLibraryCanvas } from "./MediaLibraryCanvas";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("@/components/ui/Toast", () => ({ useToast: () => toast }));
vi.mock("./api", () => ({ listMedia: vi.fn(), updateMediaAlt: vi.fn(), uploadMedia: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function deferredUpload(filename: string) {
  const file = new File([filename], filename, { type: "image/png" });
  const { promise, resolve, reject } = Promise.withResolvers<Media>();
  const image: Media = {
    id: filename,
    url: `/media/${filename}`,
    originalFilename: file.name,
    contentType: file.type,
    sizeBytes: file.size,
    width: 1,
    height: 1,
    altText: "",
    usageCount: 0,
    createdAt: "2026-12-10T00:00:00Z",
  };
  return { file, promise, succeed: () => resolve(image), reject };
}

it("counts overlapping uploads through out-of-order completion and returns to zero", async () => {
  const first = deferredUpload("first.png");
  const queued = deferredUpload("queued.png");
  const laterBatch = deferredUpload("later-batch.png");
  const nextBatch = deferredUpload("next-batch.png");

  vi.mocked(listMedia).mockResolvedValue([]);
  vi.mocked(uploadMedia)
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(laterBatch.promise)
    .mockReturnValueOnce(queued.promise)
    .mockReturnValueOnce(nextBatch.promise);

  const { findByText, getByRole } = render(<MediaLibraryCanvas />);
  await findByText("No images yet");
  const uploadButton = getByRole("button", { name: "Upload" });
  const mediaHeading = getByRole("heading", { name: "Media" });
  const dropFiles = (...files: File[]) => fireEvent.drop(mediaHeading, { dataTransfer: { files } });
  const expectUploading = (count: number) => {
    expect(getByRole("button", { name: `Uploading ${count}…` })).toBe(uploadButton);
    expect(uploadButton).toHaveProperty("disabled", true);
  };

  dropFiles(first.file, queued.file);
  expect(uploadMedia).toHaveBeenCalledExactlyOnceWith(first.file);
  expectUploading(2);

  dropFiles(laterBatch.file);
  expect(uploadMedia).toHaveBeenNthCalledWith(2, laterBatch.file);
  expectUploading(3);

  await act(async () => {
    laterBatch.succeed();
  });
  expect(uploadMedia).toHaveBeenCalledTimes(2);
  expectUploading(2);

  await act(async () => {
    first.reject(new Error("Could not upload first.png"));
  });
  expect(toast.error).toHaveBeenCalledWith("Could not upload first.png");
  expect(uploadMedia).toHaveBeenNthCalledWith(3, queued.file);
  expectUploading(1);

  await act(async () => {
    queued.succeed();
  });
  expect(toast.success).toHaveBeenCalledTimes(2);
  expect(getByRole("button", { name: "Upload" })).toBe(uploadButton);
  expect(uploadButton).toHaveProperty("disabled", false);

  dropFiles(nextBatch.file);
  expect(uploadMedia).toHaveBeenNthCalledWith(4, nextBatch.file);
  expectUploading(1);

  await act(async () => {
    nextBatch.succeed();
  });
  expect(getByRole("button", { name: "Upload" })).toBe(uploadButton);
  expect(uploadButton).toHaveProperty("disabled", false);
});

const existingImage: Media = {
  id: "sample-image",
  url: "/media/sample.png",
  originalFilename: "sample.png",
  contentType: "image/png",
  sizeBytes: 68,
  width: 1,
  height: 1,
  altText: "Original description",
  usageCount: 0,
  createdAt: "2026-12-10T00:00:00Z",
};

async function openImageDetails() {
  vi.mocked(listMedia).mockResolvedValue([existingImage]);
  vi.mocked(updateMediaAlt).mockImplementation(async (_id, altText) => ({ ...existingImage, altText }));
  const view = render(<MediaLibraryCanvas />);
  fireEvent.click(await view.findByRole("button", { name: /sample\.png/ }));
  return {
    ...view,
    altText: view.getByRole("textbox", { name: "Alt text" }),
    save: view.getByRole("button", { name: "Save" }),
  };
}

it("locks alt text while saving, ignores a second click and refreshes on success", async () => {
  const { altText, save, getByRole, queryByRole } = await openImageDetails();
  const pending = Promise.withResolvers<Media>();
  vi.mocked(updateMediaAlt).mockReturnValueOnce(pending.promise);
  const updated = { ...existingImage, altText: "Gold circle" };
  vi.mocked(listMedia).mockResolvedValue([updated]);

  fireEvent.change(altText, { target: { value: updated.altText } });
  fireEvent.click(save);
  expect(altText).toHaveProperty("readOnly", true);
  expect(altText).toHaveProperty("disabled", false);
  expect(altText).toHaveProperty("value", updated.altText);
  expect(getByRole("status").textContent).toBe("Saving alt text… Editing is temporarily locked.");
  expect(save).toHaveProperty("disabled", true);
  fireEvent.click(save);
  expect(updateMediaAlt).toHaveBeenCalledExactlyOnceWith(existingImage.id, updated.altText);
  expect(listMedia).toHaveBeenCalledTimes(1);
  expect(toast.success).not.toHaveBeenCalled();

  await act(async () => pending.resolve(updated));
  expect(toast.success).toHaveBeenCalledExactlyOnceWith("Alt text saved.");
  expect(listMedia).toHaveBeenCalledTimes(2);
  expect(queryByRole("dialog")).toBeNull();
  fireEvent.click(getByRole("button", { name: /sample\.png/ }));
  expect(getByRole("textbox", { name: "Alt text" })).toHaveProperty("value", updated.altText);
});

it("keeps the draft editable after failure and saves the revised text on retry", async () => {
  const { altText, save, getByRole, queryByRole } = await openImageDetails();
  const pending = Promise.withResolvers<Media>();
  vi.mocked(updateMediaAlt).mockReturnValueOnce(pending.promise);
  fireEvent.change(altText, { target: { value: "Draft" } });
  fireEvent.click(save);
  expect(getByRole("status").textContent).toContain("Saving alt text");

  await act(async () => pending.reject(new Error("Save failed")));
  expect(toast.error).toHaveBeenCalledExactlyOnceWith("Save failed");
  expect(getByRole("status").textContent).toBe("");
  expect(altText).toHaveProperty("readOnly", false);
  expect(altText).toHaveProperty("value", "Draft");
  expect(save).toHaveProperty("disabled", false);
  expect(listMedia).toHaveBeenCalledTimes(1);

  fireEvent.change(altText, { target: { value: "Revised" } });
  fireEvent.click(save);
  await waitFor(() => expect(queryByRole("dialog")).toBeNull());
  expect(updateMediaAlt).toHaveBeenNthCalledWith(2, existingImage.id, "Revised");
  expect(toast.success).toHaveBeenCalledTimes(1);
});

it("rechecks unchanged and over-limit alt text after a pending save fails", async () => {
  const { altText, save, getByRole, queryByRole } = await openImageDetails();
  const pending = Promise.withResolvers<Media>();
  vi.mocked(updateMediaAlt).mockReturnValueOnce(pending.promise);
  fireEvent.change(altText, { target: { value: "Draft" } });
  fireEvent.click(save);
  expect(altText).toHaveProperty("readOnly", true);
  expect(save).toHaveProperty("disabled", true);

  await act(async () => pending.reject(new Error("Save failed")));
  expect(altText).toHaveProperty("readOnly", false);
  expect(save).toHaveProperty("disabled", false);

  fireEvent.change(altText, { target: { value: existingImage.altText } });
  expect(save).toHaveProperty("disabled", true);
  fireEvent.click(save);

  const limit = "a".repeat(300);
  fireEvent.change(altText, { target: { value: limit + " " } });
  expect(getByRole("alert").textContent).toBe("Alt text must be at most 300 characters.");
  expect(altText.getAttribute("aria-invalid")).toBe("true");
  expect(save).toHaveProperty("disabled", true);
  fireEvent.click(save);
  expect(updateMediaAlt).toHaveBeenCalledExactlyOnceWith(existingImage.id, "Draft");

  fireEvent.change(altText, { target: { value: limit } });
  expect(queryByRole("alert")).toBeNull();
  expect(altText.getAttribute("aria-invalid")).toBe("false");
  expect(save).toHaveProperty("disabled", false);
  fireEvent.click(save);
  await waitFor(() => expect(queryByRole("dialog")).toBeNull());
  expect(updateMediaAlt).toHaveBeenNthCalledWith(2, existingImage.id, limit);
});

it("blocks over-limit alt text before trimming and saves exactly 300 characters", async () => {
  const { altText, save, getByText, getByRole, queryByRole } = await openImageDetails();
  expect(save).toHaveProperty("disabled", true);

  const validText = "a".repeat(300);
  const invalidText = `${validText} `;
  fireEvent.change(altText, { target: { value: invalidText } });
  expect(altText).toHaveProperty("value", invalidText);
  expect(getByText("301/300")).toBeTruthy();
  expect(save).toHaveProperty("disabled", true);
  expect(altText.getAttribute("aria-invalid")).toBe("true");
  expect(getByRole("alert").textContent).toBe("Alt text must be at most 300 characters.");
  fireEvent.click(save);
  expect(updateMediaAlt).not.toHaveBeenCalled();

  fireEvent.change(altText, { target: { value: validText } });
  expect(getByText("300/300")).toBeTruthy();
  expect(altText.getAttribute("aria-invalid")).toBe("false");
  expect(queryByRole("alert")).toBeNull();
  expect(save).toHaveProperty("disabled", false);
  fireEvent.click(save);
  expect(updateMediaAlt).toHaveBeenCalledExactlyOnceWith(existingImage.id, validText);
  await waitFor(() => expect(queryByRole("dialog")).toBeNull());
});

it("allows saving an empty alt text value when clearing a description", async () => {
  const { altText, save, queryByRole } = await openImageDetails();
  fireEvent.change(altText, { target: { value: "" } });
  expect(save).toHaveProperty("disabled", false);
  fireEvent.click(save);
  expect(updateMediaAlt).toHaveBeenCalledExactlyOnceWith(existingImage.id, "");
  await waitFor(() => expect(queryByRole("dialog")).toBeNull());
});

/** Pictures a reviewer adds to a comment, where the host can show them. */

export const MAX_BYTES = 5 * 1024 * 1024;
const TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
export const SCREENSHOT_ACCEPT = TYPES.join(",");

/** The first picture among files that were pasted or chosen. */
export function pictureFrom(files) {
  return [...(files ?? [])].find((file) => TYPES.includes(file.type)) ?? null;
}

export async function readScreenshot(file) {
  if (file.size > MAX_BYTES) throw new Error("The picture is larger than 5 MB.");
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("The picture could not be read."));
    reader.readAsDataURL(file);
  });
}

/** Drafts go out with their picture and the reviewer's name, if there is one. */
export function withExtras(comments, screenshots, authorName) {
  const name = authorName.trim();
  return comments.map((comment) => ({
    ...comment,
    ...(name ? { authorName: name } : {}),
    ...(screenshots.has(comment.id) ? { screenshot: screenshots.get(comment.id) } : {}),
  }));
}

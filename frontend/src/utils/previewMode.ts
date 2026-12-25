// Explicit preview-mode gate for mock/offline fallbacks.
//
// Preview fallbacks are allowed only for:
//   - the local Vite dev server (`import.meta.env.DEV`), or
//   - a build that explicitly opts in with VITE_PREVIEW_MODE=true.
//
// Production/staging builds leave VITE_PREVIEW_MODE unset (Dockerfile defaults
// it to "false"), so network/5xx failures surface as errors instead of
// silently writing to in-memory mock stores.
const previewFlag = (
  (import.meta.env.VITE_PREVIEW_MODE as string | undefined) ?? ''
)
  .trim()
  .toLowerCase();

export function isPreviewModeEnabled(): boolean {
  return Boolean(import.meta.env.DEV) || previewFlag === 'true' || previewFlag === '1';
}

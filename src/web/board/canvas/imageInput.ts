import { createSignal } from 'solid-js';
import { nanoid } from 'nanoid';
import {
  IMAGE_MIME_TYPES,
  MAX_ASSET_BYTES,
  type BoardDocument,
  type BoardOperation,
  type Point,
} from '../../../shared';
import { errorMessage, uploadAsset } from '../../ui/api';
import type { Session } from '../session';
import { buildInsertedImageOps } from './imageOps';
import type { Tool } from './shortcuts';
import type { Viewport } from './viewport';

const SUPPORTED_IMAGE_MIME = new Set<string>(IMAGE_MIME_TYPES);
const IMAGE_FILE_EXT = /\.(png|jpe?g|webp|gif)$/i;
const DATA_URI_IMAGE =
  /<img\b[^>]*\bsrc=["']data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)["']/gi;

function isCandidateImageFile(type: string, name: string): boolean {
  return type.startsWith('image/') || (type === '' && IMAGE_FILE_EXT.test(name));
}

function decodeDataUriImage(mime: string, base64: string, index: number): File | undefined {
  try {
    const binary = atob(base64.replace(/\s+/g, ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const normalizedMime = mime.toLowerCase();
    const ext = normalizedMime === 'image/jpeg' ? 'jpg' : normalizedMime.slice('image/'.length);
    return new File([bytes], `pasted-${index + 1}.${ext}`, { type: normalizedMime });
  } catch {
    return undefined;
  }
}

function extractHtmlDataUriImages(html: string): File[] {
  const files: File[] = [];
  for (const match of html.matchAll(DATA_URI_IMAGE)) {
    const mime = match[1];
    const base64 = match[2];
    if (!mime || !base64) continue;
    const file = decodeDataUriImage(mime, base64, files.length);
    if (file) files.push(file);
  }
  return files;
}

async function readClipboardImages(): Promise<File[] | string> {
  if (!navigator.clipboard || typeof navigator.clipboard.read !== 'function') {
    return 'Clipboard paste button is unavailable here. Press ⌘V / Ctrl+V instead.';
  }
  let items: ClipboardItem[];
  try {
    items = await navigator.clipboard.read();
  } catch {
    return 'Clipboard access was denied. Press ⌘V / Ctrl+V on the canvas instead.';
  }
  const files: File[] = [];
  for (const item of items) {
    const mime =
      item.types.find((t) => SUPPORTED_IMAGE_MIME.has(t)) ??
      item.types.find((t) => t.startsWith('image/'));
    if (!mime) continue;
    const blob = await item.getType(mime);
    files.push(new File([blob], 'pasted-image', { type: mime }));
  }
  return files.length ? files : 'No image found in the clipboard.';
}

function validateImageFiles(files: readonly File[]): File[] | string {
  const valid = files.filter((file) => file.type === '' || SUPPORTED_IMAGE_MIME.has(file.type));
  if (!valid.length) return 'Unsupported file type. Use PNG, JPEG, WebP, or GIF.';
  if (valid.some((file) => file.size > MAX_ASSET_BYTES)) return 'Image exceeds the 10 MB limit.';
  return valid;
}

export function createImagePlacer(input: {
  board: () => BoardDocument;
  session: Session;
  viewport: Viewport;
  commit: (ops: BoardOperation[]) => boolean;
  choose: (tool: Tool) => void;
}) {
  const [uploadingCount, setUploadingCount] = createSignal(0);
  const uploading = () => uploadingCount() > 0;

  async function placeImages(files: readonly File[], at?: Point): Promise<void> {
    if (!files.length) return;
    const validated = validateImageFiles(files);
    if (typeof validated === 'string') {
      input.session.setError(validated);
      return;
    }
    setUploadingCount((count) => count + 1);
    try {
      const assets = await Promise.all(validated.map((file) => uploadAsset(file)));
      const point = at ?? input.viewport.world({ x: innerWidth / 2, y: innerHeight / 2 });
      const items = assets.map((asset) => ({ id: 'image_' + nanoid(10), asset }));
      const ops = buildInsertedImageOps(input.board().elements, items, point);
      if (input.commit(ops)) {
        input.choose('select');
        input.session.select(items.map((item) => item.id));
      }
    } catch (err) {
      input.session.setError(errorMessage(err));
    } finally {
      setUploadingCount((count) => Math.max(0, count - 1));
    }
  }

  async function pasteFromClipboard(): Promise<void> {
    const result = await readClipboardImages();
    if (typeof result === 'string') {
      input.session.setError(result);
      return;
    }
    await placeImages(result);
  }

  return { uploading, placeImages, pasteFromClipboard };
}

export function extractClipboardImages(data: DataTransfer | null): File[] {
  if (!data) return [];
  const fromItems: File[] = [];
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== 'file') continue;
    const file = item.getAsFile();
    if (file && isCandidateImageFile(item.type || file.type, file.name)) {
      fromItems.push(file);
    }
  }
  if (fromItems.length) return fromItems;
  const fromFiles = Array.from(data.files ?? []).filter((file) =>
    isCandidateImageFile(file.type, file.name),
  );
  if (fromFiles.length) return fromFiles;
  const html = typeof data.getData === 'function' ? data.getData('text/html') : '';
  return html ? extractHtmlDataUriImages(html) : [];
}

function hasDraggedFiles(event: DragEvent): boolean {
  return Boolean(event.dataTransfer?.types.includes('Files'));
}

export function createFileDropHandlers(
  viewport: Viewport,
  placeImages: (files: readonly File[], at?: Point) => Promise<void>,
) {
  const [draggingFiles, setDraggingFiles] = createSignal(false);
  let dragDepth = 0;

  function clearDrag() {
    dragDepth = 0;
    setDraggingFiles(false);
  }
  function dragEnter(event: DragEvent) {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    setDraggingFiles(true);
  }
  function dragOver(event: DragEvent) {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  }
  function dragLeave() {
    if (!draggingFiles()) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) setDraggingFiles(false);
  }
  function drop(event: DragEvent) {
    clearDrag();
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (!files.length) return;
    void placeImages(files, viewport.world({ x: event.clientX, y: event.clientY }));
  }

  return { draggingFiles, clearDrag, dragEnter, dragOver, dragLeave, drop };
}

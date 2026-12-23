import {
  defaultImageSize,
  type BoardElements,
  type BoardOperation,
  type BoxElement,
  type Point,
  type UploadAssetResponse,
} from '../../../shared';
import { sectionAt } from './geometry';

export function resizeAspectLocked(
  box: BoxElement,
  west: boolean,
  north: boolean,
  delta: Point,
): BoxElement {
  const scaleX = (box.width + (west ? -delta.x : delta.x)) / box.width;
  const scaleY = (box.height + (north ? -delta.y : delta.y)) / box.height;
  const rawScale = Math.abs(scaleX - 1) >= Math.abs(scaleY - 1) ? scaleX : scaleY;
  const scale = Math.max(Math.max(32 / box.width, 32 / box.height), rawScale);
  const width = Math.max(32, Math.round(box.width * scale));
  const height = Math.max(32, Math.round(box.height * scale));
  return {
    ...box,
    width,
    height,
    x: box.x + (west ? box.width - width : 0),
    y: box.y + (north ? box.height - height : 0),
  };
}

export function buildInsertedImageOps(
  elements: BoardElements,
  uploads: ReadonlyArray<{ id: string; asset: UploadAssetResponse; alt?: string }>,
  at: Point,
): BoardOperation[] {
  return uploads.map(({ id, asset, alt }, index): BoardOperation => {
    const { width, height } = defaultImageSize(asset.width, asset.height);
    const pt = { x: at.x + index * 28, y: at.y + index * 28 };
    return {
      op: 'upsert',
      element: {
        id,
        type: 'image',
        assetId: asset.assetId,
        naturalWidth: asset.width,
        naturalHeight: asset.height,
        width,
        height,
        x: Math.round(pt.x - width / 2),
        y: Math.round(pt.y - height / 2),
        sectionId: sectionAt(elements, pt),
        ...(alt ? { alt } : {}),
      },
    };
  });
}

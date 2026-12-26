// Screenshots are sent smaller than the screen. These turn points in the
// picture back into points on the screen.

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Long edge and 28-pixel tiles that every current vision model accepts without resizing the picture itself. */
const MAX_EDGE = 1568;
const MAX_TILES = 1568;

const fits = (w: number, h: number) =>
  Math.ceil(w / 28) * 28 <= MAX_EDGE && Math.ceil(h / 28) * 28 <= MAX_EDGE && Math.ceil(w / 28) * Math.ceil(h / 28) <= MAX_TILES;

/** The largest size with the same shape that a model reads at full detail. */
export function pictureSize(w: number, h: number): { w: number; h: number } {
  if (fits(w, h)) return { w, h };
  if (h > w) {
    const turned = pictureSize(h, w);
    return { w: turned.h, h: turned.w };
  }
  let low = 1;
  let high = w;
  while (low + 1 < high) {
    const mid = (low + high) >> 1;
    if (fits(mid, Math.max(1, Math.round((mid * h) / w)))) low = mid;
    else high = mid;
  }
  return { w: low, h: Math.max(1, Math.round((low * h) / w)) };
}

export class View {
  readonly area: Rect;
  readonly size: { w: number; h: number };
  constructor(area: Rect, size = pictureSize(area.w, area.h)) {
    this.area = area;
    this.size = size;
  }
  contains(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x <= this.size.w && y <= this.size.h;
  }
  /** Picture to screen, aiming at the middle of the pixel. */
  toScreen(x: number, y: number): { x: number; y: number } {
    const at = (v: number, size: number, from: number, length: number) =>
      from + Math.min(length - 1, Math.max(0, Math.floor(((v + 0.5) * length) / size)));
    return { x: at(x, this.size.w, this.area.x, this.area.w), y: at(y, this.size.h, this.area.y, this.area.h) };
  }
  toPicture(x: number, y: number): { x: number; y: number } {
    return {
      x: Math.round(((x - this.area.x) * this.size.w) / this.area.w),
      y: Math.round(((y - this.area.y) * this.size.h) / this.area.h),
    };
  }
  rectToScreen(r: Rect): Rect {
    return {
      x: this.area.x + (r.x * this.area.w) / this.size.w,
      y: this.area.y + (r.y * this.area.h) / this.size.h,
      w: (r.w * this.area.w) / this.size.w,
      h: (r.h * this.area.h) / this.size.h,
    };
  }
}

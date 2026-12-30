export const CLIP_MIME = "video/easyscope-clip";
export const CLIP_EXT = "escl";
const MAGIC = 0x4553434c; // ESCL
export const CLIP_FPS = 8;
export const MAX_RECORD_MS = 60_000;

export function isClipType(type?: string | null, path?: string | null) {
  if (type === CLIP_MIME || type === "application/vnd.easyscope.clip") return true;
  return !!path && /\.escl$/i.test(path);
}

export async function looksLikeClip(blob: Blob): Promise<boolean> {
  if (isClipType(blob.type)) return true;
  if (blob.size < 16) return false;
  const head = new DataView(await blob.slice(0, 4).arrayBuffer());
  return head.getUint32(0) === MAGIC;
}

export async function encodeJpegClip(frames: Blob[], fps = CLIP_FPS): Promise<Blob> {
  const parts = await Promise.all(frames.map((f) => f.arrayBuffer()));
  let total = 12;
  for (const p of parts) total += 4 + p.byteLength;
  const buf = new ArrayBuffer(total);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  view.setUint32(0, MAGIC);
  view.setUint16(4, 1);
  view.setUint16(6, fps);
  view.setUint32(8, parts.length);
  let o = 12;
  for (const p of parts) {
    view.setUint32(o, p.byteLength);
    o += 4;
    bytes.set(new Uint8Array(p), o);
    o += p.byteLength;
  }
  return new Blob([buf], { type: CLIP_MIME });
}

export async function decodeJpegClip(blob: Blob): Promise<{ fps: number; frames: Blob[] }> {
  const buf = await blob.arrayBuffer();
  const view = new DataView(buf);
  if (buf.byteLength < 12 || view.getUint32(0) !== MAGIC) {
    throw new Error("Not a HanScope clip");
  }
  const fps = view.getUint16(6) || CLIP_FPS;
  const count = view.getUint32(8);
  const frames: Blob[] = [];
  let o = 12;
  for (let i = 0; i < count && o + 4 <= buf.byteLength; i++) {
    const len = view.getUint32(o);
    o += 4;
    if (o + len > buf.byteLength) break;
    frames.push(new Blob([buf.slice(o, o + len)], { type: "image/jpeg" }));
    o += len;
  }
  return { fps, frames };
}

export class FrameClipRecorder {
  private frames: Blob[] = [];
  private last = 0;
  private readonly minGap: number;
  constructor(private fps = CLIP_FPS) {
    this.minGap = Math.round(1000 / fps);
  }
  pushJpeg(blob: Blob) {
    const now = Date.now();
    if (now - this.last < this.minGap) return;
    this.last = now;
    if (this.frames.length < this.fps * 60) this.frames.push(blob);
  }
  async stop(): Promise<Blob> {
    if (this.frames.length < 2) throw new Error("Video clip was empty. Try again.");
    return encodeJpegClip(this.frames, this.fps);
  }
}

export function captureVideoFrame(video: HTMLVideoElement, quality = 0.72): Promise<Blob> {
  const w = video.videoWidth || 640;
  const h = video.videoHeight || 480;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  c.getContext("2d")!.drawImage(video, 0, 0, w, h);
  return new Promise((res, rej) => {
    c.toBlob((b) => (b ? res(b) : rej(new Error("Frame capture failed"))), "image/jpeg", quality);
  });
}

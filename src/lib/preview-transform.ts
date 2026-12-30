export type PreviewLook = {
  rotate: 0 | 90 | 180 | 270;
  mirror: boolean;
  zoom: number;
  brightness: number;
  grayscale: boolean;
};

function loadImage(url: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not read preview frame."));
    img.src = url;
  });
}

/** Draw the live preview as it is shown. */
export async function snapshotLook(source: HTMLImageElement | HTMLVideoElement | string): Promise<Blob> {
  let width = 0;
  let height = 0;
  let draw: CanvasImageSource;
  if (typeof source === "string") {
    const img = await loadImage(source);
    width = img.naturalWidth;
    height = img.naturalHeight;
    draw = img;
  } else if (source instanceof HTMLVideoElement) {
    width = source.videoWidth;
    height = source.videoHeight;
    draw = source;
  } else {
    width = source.naturalWidth;
    height = source.naturalHeight;
    draw = source;
  }
  if (width < 8 || height < 8) throw new Error("Preview is not ready yet.");

  const outW = width;
  const outH = height;
  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not capture frame.");
  ctx.translate(outW / 2, outH / 2);
  ctx.drawImage(draw, -width / 2, -height / 2, width, height);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Capture failed"))), "image/jpeg", 0.92);
  });
}

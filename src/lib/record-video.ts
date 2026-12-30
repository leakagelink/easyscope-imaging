export { CLIP_MIME, FrameClipRecorder, MAX_RECORD_MS, captureVideoFrame } from "./clip";

const MIME_CANDIDATES = [
  "video/mp4;codecs=avc1.42E01E",
  "video/mp4",
  "video/webm;codecs=vp8",
  "video/webm",
];

export function pickRecorderMime(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  return MIME_CANDIDATES.find((t) => MediaRecorder.isTypeSupported(t));
}

export function recordMediaStream(stream: MediaStream): MediaRecorder {
  if (typeof MediaRecorder === "undefined") throw new Error("This device cannot record video.");
  const mime = pickRecorderMime();
  return mime
    ? new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 1_600_000 })
    : new MediaRecorder(stream, { videoBitsPerSecond: 1_600_000 });
}

export function stopRecorder(recorder: MediaRecorder): Promise<Blob> {
  const chunks: Blob[] = [];
  const type = recorder.mimeType || pickRecorderMime() || "video/mp4";
  return new Promise((resolve, reject) => {
    recorder.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    recorder.onerror = () => reject(new Error("Video recording failed."));
    recorder.onstop = () => resolve(new Blob(chunks, { type: type.includes("mp4") ? "video/mp4" : type }));
    if (recorder.state === "inactive") {
      resolve(new Blob(chunks, { type }));
      return;
    }
    recorder.stop();
  });
}

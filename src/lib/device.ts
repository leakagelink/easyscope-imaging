/**
 * Device Integration Layer.
 * Every capture source implements CaptureProvider so the patient/report system never
 * depends on a specific piece of hardware.
 *
 * On Android, a connected UVC endoscope is served by the EasyScopeDevice Capacitor
 * plugin (native UVCAndroid bridge). Phone photos fall back to @capacitor/camera.
 * The web app keeps using the browser camera and never loads those plugins.
 */
import { isNativePlatform } from "@/lib/platform";
import {
  captureUsbPhoto,
  listUsbCameras,
  requestNativeAccess,
  startUsbPreview,
  stopUsbPreview,
  watchUsbDevices,
  type UsbCameraInfo,
} from "@/lib/easyscope-device";

export type DeviceStatus =
  | "not_connected"
  | "searching"
  | "connected"
  | "preview"
  | "capturing"
  | "unavailable"
  | "denied";

export type VideoInput = { id: string; label: string; external: boolean };

export interface CaptureProvider {
  id: string;
  name: string;
  isSupported(): boolean;
  listInputs(): Promise<VideoInput[]>;
  start(video: HTMLVideoElement, inputId?: string): Promise<MediaStreamTrack | null>;
  stop(): void;
  capture(video: HTMLVideoElement): Promise<Blob>;
}

let stream: MediaStream | null = null;
const usbInputListeners = new Set<(inputs: VideoInput[]) => void>();
let stopUsbWatch: (() => void) | undefined;
let cachedUsb: VideoInput[] = [];

function toUsbInputs(devices: UsbCameraInfo[]): VideoInput[] {
  return devices.map((d) => ({
    id: String(d.deviceId),
    label: d.permission ? d.productName || "USB endoscope" : `${d.productName || "USB endoscope"} — allow USB access`,
    external: true,
  }));
}

function captureFrame(video: HTMLVideoElement): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext("2d")!.drawImage(video, 0, 0);
  return new Promise((res, rej) =>
    canvas.toBlob((b) => (b ? res(b) : rej(new Error("Capture failed"))), "image/jpeg", 0.92),
  );
}

export const browserCameraProvider: CaptureProvider = {
  id: "browser-camera",
  name: "Camera (browser / USB where supported)",
  isSupported: () => typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia,
  async listInputs() {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === "videoinput")
      .map((d, i) => {
        const label = d.label || `Camera ${i + 1}`;
        const external = /usb|uvc|endoscope|scope|external/i.test(label);
        return { id: d.deviceId, label, external };
      });
  },
  async start(video, inputId) {
    this.stop();
    stream = await navigator.mediaDevices.getUserMedia({
      video: inputId
        ? { deviceId: { exact: inputId }, width: { ideal: 1920 }, height: { ideal: 1440 } }
        : { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1440 } },
      audio: false,
    });
    video.srcObject = stream;
    await video.play();
    return stream.getVideoTracks()[0] ?? null;
  },
  stop() {
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
  },
  capture: captureFrame,
};

let activeUsbId: string | undefined;
let usbWebStream: MediaStream | null = null;

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      window.setTimeout(() => reject(new Error(message)), ms);
    }),
  ]);
}

/** After USB permission, Android often exposes the endoscope as a WebView camera. */
async function openUsbViaWebView(video: HTMLVideoElement): Promise<MediaStreamTrack | null> {
  if (!navigator.mediaDevices?.getUserMedia) return null;
  const probe = await withTimeout(
    navigator.mediaDevices.getUserMedia({ video: true, audio: false }),
    2500,
    "Web camera timed out",
  );
  const devices = await navigator.mediaDevices.enumerateDevices();
  const cams = devices.filter((d) => d.kind === "videoinput");
  const label = probe.getVideoTracks()[0]?.label ?? "";
  if (/usb|uvc|super|endo|external|otg/i.test(label) || cams.length <= 1) {
    usbWebStream = probe;
    video.srcObject = probe;
    await video.play();
    return probe.getVideoTracks()[0] ?? null;
  }
  probe.getTracks().forEach((track) => track.stop());
  const pick =
    cams.find((d) => /usb|uvc|super|endo|external/i.test(d.label)) ??
    [...cams].reverse().find((d) => !/front|user|facing front/i.test(d.label)) ??
    cams[cams.length - 1];
  if (!pick?.deviceId) return null;
  usbWebStream = await navigator.mediaDevices.getUserMedia({
    video: { deviceId: { exact: pick.deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } },
    audio: false,
  });
  video.srcObject = usbWebStream;
  await video.play();
  return usbWebStream.getVideoTracks()[0] ?? null;
}

/** Live UVC endoscope, with WebView camera fallback after USB permission. */
export const nativeBridgeProvider: CaptureProvider = {
  id: "native-bridge",
  name: "USB endoscope",
  isSupported: () => isNativePlatform(),
  async listInputs() {
    try {
      cachedUsb = toUsbInputs(await listUsbCameras());
    } catch {
      cachedUsb = [];
    }
    return cachedUsb;
  },
  async start(_video, inputId) {
    usbWebStream?.getTracks().forEach((track) => track.stop());
    usbWebStream = null;
    const inputs = await this.listInputs();
    const chosen = inputs.find((i) => i.id === inputId) ?? inputs[0];
    activeUsbId = chosen?.id;
    await startUsbPreview(chosen ? Number(chosen.id) : undefined);
    return null;
  },
  stop() {
    activeUsbId = undefined;
    usbWebStream?.getTracks().forEach((track) => track.stop());
    usbWebStream = null;
    if (isNativePlatform()) void stopUsbPreview();
  },
  async capture(video) {
    if (video.videoWidth > 0) return captureFrame(video);
    try {
      return await captureUsbPhoto();
    } catch (error) {
      throw error;
    }
  },
};

let phoneStream: MediaStream | null = null;

async function requestCapacitorCameraPermission() {
  const { Camera } = await import("@capacitor/camera");
  await Camera.requestPermissions({ permissions: ["camera"] });
}

/** Phone stills and, when the WebView allows it, a live camera preview. */
export const capacitorCameraProvider: CaptureProvider = {
  id: "capacitor-camera",
  name: "Phone camera",
  isSupported: () => isNativePlatform(),
  async listInputs() {
    if (!navigator.mediaDevices?.enumerateDevices) {
      return [{ id: "environment", label: "Phone camera", external: false }];
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cams = devices.filter((d) => d.kind === "videoinput");
      if (!cams.length) return [{ id: "environment", label: "Phone camera", external: false }];
      return cams.map((d, i) => ({ id: d.deviceId || "environment", label: d.label || `Camera ${i + 1}`, external: false }));
    } catch {
      return [{ id: "environment", label: "Phone camera", external: false }];
    }
  },
  async start(video, inputId) {
    this.stop();
    await requestCapacitorCameraPermission();
    if (!navigator.mediaDevices?.getUserMedia) return null;
    try {
      phoneStream = await navigator.mediaDevices.getUserMedia({
        video: inputId && inputId !== "environment"
          ? { deviceId: { exact: inputId } }
          : { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1440 } },
        audio: false,
      });
      video.srcObject = phoneStream;
      await video.play();
      return phoneStream.getVideoTracks()[0] ?? null;
    } catch (error) {
      if ((error as Error).name === "NotAllowedError") throw error;
      return null;
    }
  },
  stop() {
    phoneStream?.getTracks().forEach((t) => t.stop());
    phoneStream = null;
  },
  async capture(video) {
    if (video.videoWidth > 0 && video.videoHeight > 0) return captureFrame(video);
    const { Camera, CameraResultType, CameraSource } = await import("@capacitor/camera");
    const photo = await Camera.getPhoto({
      quality: 92,
      allowEditing: false,
      resultType: CameraResultType.Base64,
      source: CameraSource.Camera,
      correctOrientation: true,
    });
    if (!photo.base64String) throw new Error("Camera did not return a photo.");
    const bin = atob(photo.base64String);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: `image/${photo.format ?? "jpeg"}` });
  },
};

export function pickProvider(): CaptureProvider | null {
  if (isNativePlatform()) return nativeBridgeProvider;
  if (browserCameraProvider.isSupported()) return browserCameraProvider;
  return null;
}

/** Refresh USB state, then choose the endoscope, the phone camera, or the browser. */
export async function selectProvider(): Promise<CaptureProvider | null> {
  if (isNativePlatform()) {
    try {
      cachedUsb = toUsbInputs(await listUsbCameras());
    } catch {
      cachedUsb = [];
    }
  } else {
    cachedUsb = [];
  }
  return pickProvider();
}

export function subscribeUsbInputs(cb: (inputs: VideoInput[]) => void): () => void {
  if (!isNativePlatform()) return () => {};
  usbInputListeners.add(cb);
  if (!stopUsbWatch) {
    stopUsbWatch = watchUsbDevices((devices) => {
      cachedUsb = toUsbInputs(devices);
      usbInputListeners.forEach((listener) => listener(cachedUsb));
    });
  }
  return () => {
    usbInputListeners.delete(cb);
    if (usbInputListeners.size === 0) {
      stopUsbWatch?.();
      stopUsbWatch = undefined;
    }
  };
}

export function activeUsbInputId() {
  return activeUsbId;
}

type TorchCaps = MediaTrackCapabilities & { torch?: boolean; zoom?: { min: number; max: number; step: number } };
export function trackCapabilities(track: MediaStreamTrack | null) {
  const caps = (track?.getCapabilities?.() ?? {}) as TorchCaps;
  return { torch: !!caps.torch, zoom: caps.zoom ?? null };
}
export async function setTorch(track: MediaStreamTrack, on: boolean) {
  await track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
}
export async function setZoom(track: MediaStreamTrack, zoom: number) {
  await track.applyConstraints({ advanced: [{ zoom } as MediaTrackConstraintSet] });
}

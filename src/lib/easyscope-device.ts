import { isNativePlatform } from "@/lib/platform";

export type UsbCameraInfo = {
  deviceId: number;
  deviceName: string;
  productName: string;
  vendorId: number;
  productId: number;
  permission: boolean;
};

type FrameEvent = { jpeg: string };
export type PhoneAlbumRaw = {
  id: string;
  name: string;
  mime: string;
  createdAt: number;
  durationMs: number;
  thumb: string;
};
type DevicesEvent = { devices: UsbCameraInfo[] };

export type UsbDebugInfo = {
  plugin: string;
  managerCount: number;
  listedCount: number;
  held: string;
  previewRequested: boolean;
  cameraOpen: boolean;
  hasFrame: boolean;
  lastError: string;
  recordLog?: string;
  intent: string;
  intentDevice: string;
  managerList: string;
};

type EasyScopePlugin = {
  ensurePermissions(): Promise<{ camera: string }>;
  requestAccess(): Promise<{ camera: string; devices: UsbCameraInfo[] }>;
  listDevices(): Promise<{ devices: UsbCameraInfo[] }>;
  getDebug(): Promise<UsbDebugInfo>;
  startPreview(options?: { deviceId?: number }): Promise<void>;
  stopPreview(): Promise<void>;
  setKeepScreenOn?(options: { on: boolean }): Promise<void>;
  setPreviewLook(options: { rotate?: number; mirror?: boolean; zoom?: number; brightness?: number; grayscale?: boolean; frozen?: boolean }): Promise<void>;
  capturePhoto(): Promise<{ base64: string }>;
  startVideoRecord(): Promise<void>;
  stopVideoRecord(): Promise<{ base64: string; mime: string; log?: string }>;
  getRecordLog(): Promise<{ text: string }>;
  saveToGallery(options: { base64: string; mime: string }): Promise<{ uri?: string }>;
  listAlbum(): Promise<{ items: PhoneAlbumRaw[] }>;
  readAlbumItem(options: { uri: string }): Promise<{ path: string; mime: string }>;
  deleteAlbumItem(options: { uri: string }): Promise<void>;
  shareAlbumItem(options: { uri: string }): Promise<void>;
  openFile(options: { fileName: string; base64: string; mime: string }): Promise<void>;
  shareFile?(options: { fileName: string; base64: string; mime: string }): Promise<void>;
  addListener(event: "frame", cb: (data: FrameEvent) => void): Promise<{ remove: () => Promise<void> }>;
  addListener(event: "shutter", cb: (data: { jpeg?: string }) => void): Promise<{ remove: () => Promise<void> }>;
  addListener(event: "devicesChanged", cb: (data: DevicesEvent) => void): Promise<{ remove: () => Promise<void> }>;
  addListener(event: "recordLog", cb: (data: { text: string }) => void): Promise<{ remove: () => Promise<void> }>;
};

let pluginInstance: EasyScopePlugin | null = null;

/** Uses the Capacitor object Android injects. Never throws — a bad plugin must not crash Scan. */
function plugin(): EasyScopePlugin | null {
  if (pluginInstance) return pluginInstance;
  if (typeof window === "undefined") return null;
  const cap = (
    window as Window & {
      Capacitor?: {
        getPlatform?: () => string;
        registerPlugin?: <T>(name: string) => T;
      };
    }
  ).Capacitor;
  if (!cap || cap.getPlatform?.() !== "android" || !cap.registerPlugin) return null;
  try {
    pluginInstance = cap.registerPlugin<EasyScopePlugin>("EasyScopeDevice");
  } catch {
    return null;
  }
  return pluginInstance;
}

export function jpegBase64ToBlob(base64: string): Blob {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: "image/jpeg" });
}

function withPluginTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((resolve) => {
      window.setTimeout(() => resolve(fallback), ms);
    }),
  ]);
}

function withDeadline<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      window.setTimeout(() => reject(new Error(message)), ms);
    }),
  ]);
}

/** Ask Android for USB access. Camera permission is not required for UVC. */
export async function requestNativeAccess(): Promise<void> {
  const p = plugin();
  if (!p) return;
  void p.ensurePermissions().catch(() => undefined);
  await withDeadline(p.requestAccess(), 2500, "USB permission request timed out.");
}

export async function getUsbDebug(): Promise<string> {
  const p = plugin();
  if (!p) return "USB plugin missing. Capacitor did not expose EasyScopeDevice.";
  try {
    const d = await withDeadline(p.getDebug(), 3000, "getDebug timed out — native plugin is not answering.");
    return [
      `plugin=${d.plugin}`,
      `androidUsbCount=${d.managerCount}`,
      `appListCount=${d.listedCount}`,
      `held=${d.held}`,
      `intent=${d.intent}`,
      `intentDevice=${d.intentDevice}`,
      `usbList=${d.managerList}`,
      `previewRequested=${d.previewRequested}`,
      `cameraOpen=${d.cameraOpen}`,
      `hasFrame=${d.hasFrame}`,
      `lastError=${d.lastError}`,
      d.recordLog ? `recordLog=\n${d.recordLog}` : "",
    ].join("\n");
  } catch (error) {
    return `USB plugin error: ${(error as Error).message}`;
  }
}

export async function ensureNativeCameraPermission(): Promise<void> {
  const p = plugin();
  if (!p) return;
  await withDeadline(p.ensurePermissions(), 20000, "Camera permission was not granted. Enable Camera in App permissions.");
}

export async function listUsbCameras(): Promise<UsbCameraInfo[]> {
  const p = plugin();
  if (!p) return [];
  const result = await withDeadline(p.listDevices(), 4000, "listDevices timed out — USB plugin is not answering.");
  return result.devices ?? [];
}

export async function startUsbPreview(deviceId?: number): Promise<void> {
  const p = plugin();
  if (!p) throw new Error("USB camera bridge is not available on this platform.");
  await withDeadline(
    p.startPreview(deviceId === undefined ? {} : { deviceId }),
    8000,
    "USB camera did not open. Check the USB log lastError, then Try again.",
  );
}

export async function stopUsbPreview(): Promise<void> {
  const p = plugin();
  if (!p) return;
  await withPluginTimeout(p.stopPreview(), 1500, undefined);
}

/** Stops the phone from dimming and locking while the camera is in use. */
export function keepScreenAwake(): () => void {
  if (isNativePlatform()) {
    const p = plugin();
    void p?.setKeepScreenOn?.({ on: true }).catch(() => undefined);
    return () => { void p?.setKeepScreenOn?.({ on: false }).catch(() => undefined); };
  }
  if (typeof navigator === "undefined" || !navigator.wakeLock) return () => {};
  let lock: WakeLockSentinel | null = null;
  let done = false;
  const acquire = () => {
    if (done || document.visibilityState !== "visible") return;
    navigator.wakeLock.request("screen").then((next) => {
      if (done) void next.release().catch(() => undefined);
      else lock = next;
    }).catch(() => undefined);
  };
  acquire();
  document.addEventListener("visibilitychange", acquire);
  return () => {
    done = true;
    document.removeEventListener("visibilitychange", acquire);
    void lock?.release().catch(() => undefined);
  };
}

export async function setUsbPreviewLook(look: {
  rotate?: number;
  mirror?: boolean;
  zoom?: number;
  brightness?: number;
  grayscale?: boolean;
  frozen?: boolean;
}): Promise<void> {
  const p = plugin();
  if (!p?.setPreviewLook) return;
  await withPluginTimeout(p.setPreviewLook(look), 800, undefined);
}

function base64ToBlob(base64: string, mime: string): Blob {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

export async function startUsbVideoRecord(): Promise<void> {
  const p = plugin();
  if (!p?.startVideoRecord) throw new Error("Video recording is not available.");
  await withDeadline(p.startVideoRecord(), 12000, "Could not start video recording.");
}

export async function stopUsbVideoRecord(): Promise<{ blob: Blob; log: string }> {
  const p = plugin();
  if (!p?.stopVideoRecord) throw new Error("Video recording is not available.");
  try {
    const result = await withDeadline(p.stopVideoRecord(), 20000, "Could not finish video recording.");
    if (!result?.base64) throw new Error("Video clip was empty. Try again.");
    return { blob: base64ToBlob(result.base64, result.mime || "video/mp4"), log: result.log || "" };
  } catch (error) {
    const extra = await getRecordLog().catch(() => "");
    const message = (error as Error).message || "Could not finish video recording.";
    throw new Error(extra ? `${message}\n${extra}` : message);
  }
}

export async function getRecordLog(): Promise<string> {
  const p = plugin();
  if (!p?.getRecordLog) return "";
  try {
    const result = await withDeadline(p.getRecordLog(), 2000, "getRecordLog timed out");
    return result?.text || "";
  } catch {
    return "";
  }
}

export function subscribeRecordLog(cb: (text: string) => void): () => void {
  if (!isNativePlatform()) return () => {};
  const p = plugin();
  if (!p?.addListener) return () => {};
  let remove: (() => Promise<void>) | undefined;
  let cancelled = false;
  void p.addListener("recordLog", (data) => {
    if (data?.text) cb(data.text);
  }).then((handle) => {
    if (cancelled) {
      void handle.remove();
      return;
    }
    remove = () => handle.remove();
  }).catch(() => undefined);
  return () => {
    cancelled = true;
    void remove?.();
  };
}

export async function captureUsbPhoto(): Promise<Blob> {
  const p = plugin();
  if (!p) throw new Error("USB camera bridge is not available on this platform.");
  const { base64 } = await p.capturePhoto();
  if (!base64) throw new Error("USB camera returned an empty frame.");
  return jpegBase64ToBlob(base64);
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("Could not read file"));
    reader.readAsDataURL(blob);
  });
  const comma = dataUrl.indexOf(",");
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}

export async function saveToPhoneGallery(blob: Blob): Promise<void> {
  const mime = blob.type || "image/jpeg";
  if (isNativePlatform()) {
    const p = plugin();
    if (!p?.saveToGallery) throw new Error("Cannot save to phone gallery.");
    await withDeadline(p.saveToGallery({ base64: await blobToBase64(blob), mime }), 20000, "Could not save to phone gallery.");
    return;
  }
  const ext = mime.includes("mp4") || mime.startsWith("video/") ? "mp4" : mime.includes("png") ? "png" : "jpg";
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `hanscope-${Date.now()}.${ext}`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function convertNativeSrc(path: string) {
  if (typeof window === "undefined") return path;
  const cap = (window as Window & { Capacitor?: { convertFileSrc?: (p: string) => string } }).Capacitor;
  return cap?.convertFileSrc?.(path) ?? path;
}

export async function listPhoneAlbum(): Promise<PhoneAlbumRaw[]> {
  const p = plugin();
  if (!p?.listAlbum) return [];
  const result = await withDeadline(p.listAlbum(), 60000, "Could not open album.");
  return result.items ?? [];
}

export async function readPhoneAlbumItem(uri: string): Promise<{ src: string; mime: string }> {
  const p = plugin();
  if (!p?.readAlbumItem) throw new Error("Album is not available.");
  const result = await withDeadline(p.readAlbumItem({ uri }), 20000, "Could not open file.");
  return { src: convertNativeSrc(result.path), mime: result.mime };
}

export async function deletePhoneAlbumItem(uri: string): Promise<void> {
  const p = plugin();
  if (!p?.deleteAlbumItem) throw new Error("Could not delete.");
  await p.deleteAlbumItem({ uri });
}

export async function sharePhoneAlbumItem(uri: string): Promise<void> {
  const p = plugin();
  if (!p?.shareAlbumItem) throw new Error("Could not share.");
  await p.shareAlbumItem({ uri });
}

export async function openNativeFile(blob: Blob, fileName: string, mime: string): Promise<void> {
  const p = plugin();
  if (!p?.openFile) throw new Error("Cannot open this file on this device.");
  await withDeadline(p.openFile({ fileName, base64: await blobToBase64(blob), mime }), 20000, "Could not open the file.");
}

export async function shareNativeFile(blob: Blob, fileName: string, mime: string): Promise<void> {
  const p = plugin();
  if (!p?.shareFile) {
    await openNativeFile(blob, fileName, mime);
    return;
  }
  await withDeadline(p.shareFile({ fileName, base64: await blobToBase64(blob), mime }), 20000, "Could not open the share menu.");
}

const frameListeners = new Set<(blob: Blob) => void>();
let frameSubscription: Promise<void> | null = null;

function ensureFrameSubscription() {
  if (frameSubscription || !isNativePlatform()) return;
  const p = plugin();
  if (!p?.addListener) return;
  try {
    frameSubscription = p.addListener("frame", ({ jpeg }) => {
      if (!jpeg || frameListeners.size === 0) return;
      const blob = jpegBase64ToBlob(jpeg);
      frameListeners.forEach((cb) => cb(blob));
    }).then(() => undefined).catch(() => undefined);
  } catch {
    frameSubscription = null;
  }
}

export function subscribeHardwareShutter(cb: (jpeg?: string) => void): () => void {
  if (!isNativePlatform()) return () => {};
  const p = plugin();
  if (!p?.addListener) return () => {};
  let remove: (() => Promise<void>) | undefined;
  let cancelled = false;
  void p.addListener("shutter", (data) => cb(data?.jpeg)).then((handle) => {
    if (cancelled) {
      void handle.remove();
      return;
    }
    remove = () => handle.remove();
  }).catch(() => undefined);
  return () => {
    cancelled = true;
    void remove?.();
  };
}

/** Live JPEG frames from the connected UVC endoscope. No-op on the web. */
export function subscribePreviewFrames(cb: (blob: Blob) => void): () => void {
  if (!isNativePlatform()) return () => {};
  ensureFrameSubscription();
  frameListeners.add(cb);
  return () => frameListeners.delete(cb);
}

export function watchUsbDevices(cb: (devices: UsbCameraInfo[]) => void): () => void {
  if (!isNativePlatform()) return () => {};
  let remove: (() => Promise<void>) | undefined;
  let cancelled = false;
  const p = plugin();
  void (async () => {
    if (!p?.addListener || cancelled) return;
    try {
      const handle = await p.addListener("devicesChanged", ({ devices }) => cb(devices ?? []));
      if (cancelled) {
        await handle.remove();
        return;
      }
      remove = () => handle.remove();
    } catch {
      /* Keep the app usable if USB events fail. */
    }
  })();
  return () => {
    cancelled = true;
    void remove?.();
  };
}

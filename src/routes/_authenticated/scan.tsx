import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { App } from "@capacitor/app";
import { toast } from "sonner";
import {
  ChevronLeft, Image as ImageIcon, ImagePlus,
} from "lucide-react";
import { browserCameraProvider, nativeBridgeProvider, selectProvider, subscribeUsbInputs, type CaptureProvider, type DeviceStatus, type VideoInput } from "@/lib/device";
import { captureUsbPhoto, getUsbDebug, jpegBase64ToBlob, keepScreenAwake, listUsbCameras, requestNativeAccess, saveToPhoneGallery, setUsbPreviewLook, startUsbVideoRecord, stopUsbVideoRecord, subscribeHardwareShutter, subscribePreviewFrames, subscribeRecordLog } from "@/lib/easyscope-device";
import { isNativePlatform } from "@/lib/platform";
import { qk, saveCaptureToGallery, validateMedia } from "@/lib/data";
import { snapshotLook } from "@/lib/preview-transform";
import { LocalMediaThumb } from "@/components/media";
import { MAX_RECORD_MS, recordMediaStream, stopRecorder } from "@/lib/record-video";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/scan")({
  validateSearch: (s: Record<string, unknown>): { patient?: string | undefined } => (typeof s["patient"] === "string" ? { patient: s["patient"] } : {}),
  head: () => ({
    meta: [
      { title: "Camera — HanScope" },
      { name: "description", content: "Live endoscope camera: photo, video and album." },
      { property: "og:title", content: "Camera — HanScope" },
      { property: "og:description", content: "Live capture for clinical imaging." },
    ],
  }),
  component: ScanPage,
});

function ScanPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const videoRef = useRef<HTMLVideoElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<DeviceStatus>("not_connected");
  const [inputs, setInputs] = useState<VideoInput[]>([]);
  const [inputId, setInputId] = useState<string | undefined>();
  const [lastSaved, setLastSaved] = useState<{ blob: Blob; url: string } | null>(null);
  const [flash, setFlash] = useState(false);
  const [mode, setMode] = useState<"photo" | "video">("photo");
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [liveUrl, setLiveUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [debug, setDebug] = useState<string>("");
  const [recordLog, setRecordLog] = useState<string>("");
  const providerRef = useRef<CaptureProvider>(isNativePlatform() ? nativeBridgeProvider : browserCameraProvider);
  const liveRef = useRef(false);
  const startingRef = useRef(false);
  const nativeRecRef = useRef(false);
  const streamRecRef = useRef<MediaRecorder | null>(null);
  const recordTimerRef = useRef<number>(0);
  const recordLimitRef = useRef<number>(0);
  const capturingRef = useRef(false);
  const captureRef = useRef<(jpeg?: string) => void>(() => undefined);

  async function start(next: CaptureProvider, id?: string) {
    if (startingRef.current) return;
    if (!next.isSupported()) { setStatus("unavailable"); return; }
    startingRef.current = true;
    setStatus("searching");
    setError(null);
    try {
      if (isNativePlatform()) {
        const usb = await listUsbCameras().catch(() => []);
        if (usb.length) setInputs(usb.map((d) => ({ id: String(d.deviceId), label: d.productName || "USB endoscope", external: true })));
        if (!usb.some((d) => d.permission)) {
          await requestNativeAccess().catch((e) => setDebug((prev) => `${prev}\naccess: ${(e as Error).message}`));
        }
        void getUsbDebug().then(setDebug).catch((e) => setDebug(String(e)));
      }
      const t = await next.start(videoRef.current ?? document.createElement("video"), id);
      const found = await next.listInputs();
      if (found.length) setInputs(found);
      setInputId(t?.getSettings().deviceId ?? id ?? found[0]?.id);
      if (isNativePlatform() && next.id === "native-bridge") {
        liveRef.current = true;
        setStatus("preview");
      } else if (t || liveRef.current) {
        liveRef.current = true;
        setStatus("preview");
      } else {
        throw new Error("USB camera opened but no picture. Force-stop Inskam/UseePlus, unplug, tap OK on supercamera, then Try again.");
      }
    } catch (e) {
      const message = (e as Error).message ?? "";
      if (/preview stopped|preview restarted/i.test(message)) return;
      setError(message);
      liveRef.current = false;
      if (isNativePlatform()) setDebug(await getUsbDebug().catch(() => message));
      setStatus(/no usb camera|not connected|usb list is empty/i.test(message) ? "not_connected" : /permission/i.test(message) ? "denied" : "unavailable");
    } finally {
      startingRef.current = false;
    }
  }

  function useProvider(next: CaptureProvider, id?: string, restartNative = false) {
    if (restartNative) {
      setLiveUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
    }
    providerRef.current = next;
    return start(next, id);
  }

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const next = (await selectProvider()) ?? browserCameraProvider;
      if (cancelled) return;
      if (isNativePlatform()) {
        await useProvider(nativeBridgeProvider);
        return;
      }
      await useProvider(next);
    })();
    const unsubUsb = subscribeUsbInputs((found) => {
      if (cancelled) return;
      if (found.length) setInputs(found);
    });
    if (isNativePlatform()) {
      void getUsbDebug().then(setDebug).catch((e) => setDebug(String(e)));
    }
    const poll = window.setInterval(() => {
      if (cancelled || !isNativePlatform()) return;
      void getUsbDebug().then(setDebug).catch((e) => setDebug(String(e)));
      if (startingRef.current) return;
      void listUsbCameras().then((usb) => {
        if (cancelled) return;
        if (usb.length) setInputs(usb.map((d) => ({ id: String(d.deviceId), label: d.productName || "USB endoscope", external: true })));
      }).catch(() => undefined);
    }, 4000);
    const watchdog = window.setTimeout(() => {
      if (cancelled || liveRef.current) return;
      startingRef.current = false;
      setStatus("unavailable");
      setError("Please connect the device");
      void getUsbDebug().then(setDebug).catch((e) => setDebug(String(e)));
    }, 8000);
    const unsubFrames = isNativePlatform() ? () => undefined : subscribePreviewFrames((blob) => {
      if (providerRef.current.id !== "native-bridge") return;
      const url = URL.createObjectURL(blob);
      liveRef.current = true;
      setStatus("preview");
      setLiveUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return url;
      });
    });
    const unsubShutter = subscribeHardwareShutter((jpeg) => captureRef.current(jpeg));
    const unsubLog = subscribeRecordLog((text) => setRecordLog(text));
    return () => {
      cancelled = true;
      unsubUsb();
      unsubFrames();
      unsubShutter();
      unsubLog();
      window.clearInterval(poll);
      window.clearTimeout(watchdog);
      window.clearInterval(recordTimerRef.current);
      window.clearTimeout(recordLimitRef.current);
      providerRef.current.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function sourceLabel() {
    return inputs.find((i) => i.id === inputId)?.external ? "device" : "camera";
  }
  async function saveNow(blob: Blob, kind: "photo" | "video") {
    await saveToPhoneGallery(blob);
    setLastSaved((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return { blob, url: URL.createObjectURL(blob) };
    });
    toast.success(kind === "video" ? "Video saved to phone gallery" : "Photo saved to phone gallery");
    void saveCaptureToGallery(blob, sourceLabel())
      .then(() => qc.invalidateQueries({ queryKey: qk.media }))
      .catch(() => undefined);
  }
  async function capture(nativeJpeg?: string) {
    if (status !== "preview" || capturingRef.current) return;
    capturingRef.current = true;
    setFlash(true);
    window.setTimeout(() => setFlash(false), 140);
    try {
      if (nativeJpeg) {
        const blob = jpegBase64ToBlob(nativeJpeg);
        setLastSaved((prev) => {
          if (prev) URL.revokeObjectURL(prev.url);
          return { blob, url: URL.createObjectURL(blob) };
        });
        toast.success("Photo saved to phone gallery");
        void saveCaptureToGallery(blob, sourceLabel())
          .then(() => qc.invalidateQueries({ queryKey: qk.media }))
          .catch(() => undefined);
        return;
      }
      if (isNativePlatform() && providerRef.current.id === "native-bridge") {
        const blob = await captureUsbPhoto();
        await saveNow(blob, "photo");
        return;
      }
      const source = liveUrl ?? (videoRef.current?.videoWidth ? videoRef.current : imgRef.current);
      if (!source) throw new Error("Preview is not ready yet.");
      const blob = await snapshotLook(source);
      await saveNow(blob, "photo");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      capturingRef.current = false;
    }
  }
  captureRef.current = capture;
  useEffect(() => {
    if (!isNativePlatform()) return;
    // The client wants the plain camera picture: no zoom, rotate, mirror or light changes.
    void setUsbPreviewLook({ rotate: 0, mirror: false, zoom: 1, brightness: 1, grayscale: false, frozen: false });
  }, []);
  useEffect(() => keepScreenAwake(), []);
  // The phone's back button goes to the home screen instead of closing the app.
  useEffect(() => {
    if (!isNativePlatform()) return;
    let remove: (() => Promise<void>) | undefined;
    let gone = false;
    void App.addListener("backButton", () => { void navigate({ to: "/dashboard" }); }).then((h) => {
      if (gone) void h.remove();
      else remove = () => h.remove();
    }).catch(() => undefined);
    return () => { gone = true; void remove?.(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  function clearRecordTimers() {
    window.clearInterval(recordTimerRef.current);
    window.clearTimeout(recordLimitRef.current);
  }
  async function stopRecord() {
    clearRecordTimers();
    const native = nativeRecRef.current;
    const streamRec = streamRecRef.current;
    nativeRecRef.current = false;
    streamRecRef.current = null;
    setRecording(false);
    setElapsed(0);
    try {
      if (native) {
        const { blob, log } = await stopUsbVideoRecord();
        if (log) setRecordLog(log);
        if (!blob || blob.size < 1000) throw new Error(log || "Video clip was empty. Try again.");
        await saveNow(blob, "video");
      } else {
        const blob = streamRec ? await stopRecorder(streamRec) : null;
        if (!blob || blob.size < 1000) throw new Error("Video clip was empty. Try again.");
        await saveNow(blob, "video");
      }
    } catch (e) {
      const message = (e as Error).message;
      if (message) setRecordLog(message);
      toast.error(message.split("\n")[0] || "Record failed");
    }
  }
  async function startRecord() {
    if (status !== "preview" || recording) return;
    try {
      const v = videoRef.current;
      if (isNativePlatform() && providerRef.current.id === "native-bridge") {
        setRecordLog("REC starting…");
        await startUsbVideoRecord();
        nativeRecRef.current = true;
      } else if (v?.srcObject instanceof MediaStream) {
        const rec = recordMediaStream(v.srcObject);
        rec.start(250);
        streamRecRef.current = rec;
      } else {
        throw new Error("Start live preview first, then record.");
      }
    } catch (e) {
      nativeRecRef.current = false;
      streamRecRef.current = null;
      toast.error((e as Error).message);
      if (isNativePlatform()) void getUsbDebug().then(setDebug).catch(() => undefined);
      return;
    }
    setRecording(true);
    setElapsed(0);
    const started = Date.now();
    recordTimerRef.current = window.setInterval(() => setElapsed(Date.now() - started), 250);
    recordLimitRef.current = window.setTimeout(() => { void stopRecord(); }, MAX_RECORD_MS);
  }
  function shutter() {
    if (mode === "video") {
      if (recording) void stopRecord();
      else void startRecord();
      return;
    }
    void capture();
  }
  function importFiles(files: FileList | null) {
    void (async () => {
      for (const f of Array.from(files ?? [])) {
        const err = validateMedia(f);
        if (err) { toast.error(`${f.name}: ${err}`); continue; }
        try { await saveNow(f, isVideoTypeGuess(f) ? "video" : "photo"); } catch (e) { toast.error((e as Error).message); }
      }
    })();
  }
  function isVideoTypeGuess(file: Blob) {
    return file.type.startsWith("video/");
  }
  const live = status === "preview" || status === "capturing";
  function clock(ms: number) {
    const s = Math.floor(ms / 1000);
    return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }
  const unavailable = status === "unavailable" || status === "denied" || status === "not_connected";

  return (
    <div data-camera-shell className="relative h-[100dvh] w-full overflow-hidden bg-black text-white">
      <video ref={videoRef} playsInline muted className={cn("absolute inset-0 h-full w-full object-contain", (isNativePlatform() || !live || liveUrl) && "hidden")} />
      {liveUrl && !isNativePlatform() && <img ref={imgRef} src={liveUrl} alt="" className="absolute inset-0 h-full w-full object-contain" />}
      {flash && <div className="pointer-events-none absolute inset-0 z-30 bg-white/80" />}

      {(unavailable || status === "searching") && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 bg-black/70 px-8 text-center">
          {status === "searching" && <div className="h-12 w-12 animate-spin rounded-full border-2 border-white/30 border-t-white" />}
          <p className="text-lg font-medium">
            {status === "searching" ? "Connecting…" : error || "Please connect the device"}
          </p>
          <p className="max-w-xs text-sm text-white/60">
            {isNativePlatform()
              ? "Plug in the USB endoscope. If a prompt appears, tap OK."
              : status === "denied"
                ? "Allow camera permission, or import photos."
                : "Capture in the device app and import, or allow camera access."}
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            {isNativePlatform() && (
              <Button className="h-11 rounded-full bg-white text-black hover:bg-white/90" onClick={() => {
                liveRef.current = false;
                startingRef.current = false;
                void useProvider(nativeBridgeProvider, undefined, true);
              }}>
                Connect
              </Button>
            )}
            <Button variant="secondary" className="h-11 rounded-full" onClick={() => { liveRef.current = false; startingRef.current = false; void useProvider(providerRef.current, undefined, true); }}>Retry</Button>
            <Button variant="secondary" className="h-11 rounded-full" onClick={() => fileRef.current?.click()}><ImagePlus className="h-4 w-4" /> Album</Button>
          </div>
        </div>
      )}

      <>
          <div className="absolute inset-x-0 top-0 z-20 bg-gradient-to-b from-black/70 to-transparent px-2 pb-8 pt-[max(0.4rem,env(safe-area-inset-top))]">
            <div className="flex items-center justify-between">
              <button type="button" aria-label="Back" className="p-2" onClick={() => navigate({ to: "/dashboard" })}>
                <ChevronLeft className="h-7 w-7" />
              </button>
              <button type="button" aria-label="Album" className="flex h-10 w-10 items-center justify-center text-white" onClick={() => navigate({ to: "/gallery" })}>
                <ImageIcon className="h-6 w-6" />
              </button>
            </div>
            {recording && (
              <p className="mt-1 text-center text-sm font-semibold text-red-500">● {clock(elapsed)}</p>
            )}
          </div>

          <div className="absolute inset-x-0 bottom-0 z-20 px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-10">
            <div className="mb-5 flex items-center justify-center gap-10 text-base">
              <button type="button" className={cn(mode === "photo" ? "text-white" : "text-white/40")} onClick={() => { if (!recording) setMode("photo"); }}>Photo</button>
              <button type="button" className={cn(mode === "video" ? "text-white" : "text-white/40")} onClick={() => { if (!recording) setMode("video"); }}>Video</button>
            </div>
            <div className="flex items-center justify-between">
              <button type="button" aria-label="Album" className="h-14 w-14 overflow-hidden rounded-md bg-white/10" onClick={() => navigate({ to: "/gallery" })}>
                {lastSaved
                  ? <LocalMediaThumb blob={lastSaved.blob} url={lastSaved.url} className="h-full w-full object-cover" />
                  : <ImageIcon className="mx-auto h-6 w-6 text-white/70" />}
              </button>
              <button
                aria-label={mode === "video" ? (recording ? "Stop recording" : "Start recording") : "Take photo"}
                onClick={shutter}
                disabled={!live}
                className={cn(
                  "flex h-[78px] w-[78px] items-center justify-center rounded-full disabled:opacity-40",
                  recording ? "border-[4px] border-white" : "bg-[linear-gradient(135deg,var(--primary)_0%,var(--brand)_100%)] ring-2 ring-white/70",
                )}
              >
                {recording ? <span className="h-8 w-8 rounded-md bg-brand" /> : <span className="h-[70px] w-[70px] rounded-full" />}
              </button>
              <span className="h-14 w-14" aria-hidden />
            </div>
          </div>
      </>

      <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime" multiple hidden onChange={(e) => { importFiles(e.target.files); e.target.value = ""; }} />

    </div>
  );
}

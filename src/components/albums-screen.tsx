import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { Camera, ChevronLeft, FileDown, Image as ImageIcon, ImageOff, Share2, Trash2, Video } from "lucide-react";
import { jsPDF } from "jspdf";
import { deleteMedia, downloadBlob, isVideoType, qk, useMedia, useSignedUrl, type Media } from "@/lib/data";
import { mergeAlbum, type AlbumRow as Row } from "@/lib/album-merge";
import { isClipType, looksLikeClip } from "@/lib/clip";
import { ClipPlayer, SignedImage } from "@/components/media";
import { deletePhoneAlbumItem, listPhoneAlbum, openNativeFile, readPhoneAlbumItem, shareNativeFile, sharePhoneAlbumItem } from "@/lib/easyscope-device";
import { isNativePlatform } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { useQueryClient } from "@tanstack/react-query";

const NO_MEDIA: Media[] = [];

function dayKey(ms: number) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

export function AlbumsScreen() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: cloud = NO_MEDIA, isLoading: cloudLoading } = useMedia();
  const [tab, setTab] = useState<"photo" | "video">("photo");
  const [phone, setPhone] = useState<Row[]>([]);
  const [phoneLoading, setLoading] = useState(true);
  const [viewId, setViewId] = useState<string | null>(null);
  const [full, setFull] = useState<{ src: string; mime: string; clip?: Blob } | null>(null);
  const loading = phoneLoading || cloudLoading;

  async function refreshPhone() {
    if (!isNativePlatform()) {
      setLoading(false);
      return;
    }
    try {
      const items = await listPhoneAlbum();
      setPhone(items.map((it) => ({
        id: it.id,
        mime: it.mime || "image/jpeg",
        createdAt: it.createdAt || Date.now(),
        durationMs: it.durationMs || 0,
        thumb: it.thumb ? `data:image/jpeg;base64,${it.thumb}` : "",
        phone: true,
      })));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refreshPhone();
  }, []);

  const rows = useMemo(() => (phoneLoading ? [] : mergeAlbum(phone, cloud, tab)), [phone, cloud, tab, phoneLoading]);

  const groups = useMemo(() => {
    const map = new Map<string, Row[]>();
    for (const row of rows) {
      const key = dayKey(row.createdAt);
      const list = map.get(key) ?? [];
      list.push(row);
      map.set(key, list);
    }
    return [...map.entries()];
  }, [rows]);

  // Track the open item by id so a background refresh does not swap or reload it.
  const view = viewId === null ? -1 : rows.findIndex((r) => r.id === viewId);
  const current = view >= 0 ? rows[view]! : null;
  const currentRef = useRef(current);
  currentRef.current = current;
  const currentId = current?.id ?? null;

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    setFull(null);
    const item = currentRef.current;
    if (!currentId || !item) return;
    void (async () => {
      try {
        if (item.phone) {
          const file = await readPhoneAlbumItem(item.id);
          if (!cancelled) setFull(file);
          return;
        }
        if (item.path) {
          const blob = await downloadBlob(item.path);
          const clip = isClipType(item.mime, item.path) || (await looksLikeClip(blob));
          if (cancelled) return;
          if (clip) {
            setFull({ src: "", mime: item.mime, clip: blob });
            return;
          }
          objectUrl = URL.createObjectURL(blob);
          setFull({ src: objectUrl, mime: isVideoType(item.mime, item.path) ? "video/mp4" : item.mime });
        }
      } catch (e) {
        if (!cancelled) {
          toast.error((e as Error).message || "Could not open this file.");
          setViewId(null);
        }
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [currentId]);

  async function removeCurrent() {
    if (!current) return;
    if (!current.phone && current.cloud?.report_id) {
      toast.error("This photo is part of a report. Remove it from that report.");
      return;
    }
    try {
      // Remove the account copy first, so a failed delete cannot bring the item back later.
      if (current.cloud && !current.cloud.report_id) {
        await deleteMedia(current.cloud);
        const gone = current.cloud.id;
        qc.setQueryData<Media[]>(qk.media, (list) => list?.filter((m) => m.id !== gone));
      }
      if (current.phone) {
        await deletePhoneAlbumItem(current.id);
        setPhone((list) => list.filter((r) => r.id !== current.id));
      }
      setViewId(null);
      void qc.invalidateQueries({ queryKey: qk.media });
      toast.success("Deleted");
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function shareCurrent() {
    if (!current) return;
    try {
      if (current.phone) {
        await sharePhoneAlbumItem(current.id);
        return;
      }
      if (!current.path) return;
      const blob = await downloadBlob(current.path);
      const video = isVideoType(current.mime, current.path);
      await shareNativeFile(blob, video ? "clip.mp4" : "photo.jpg", current.mime || (video ? "video/mp4" : "image/jpeg"));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function exportPdf() {
    const photos = rows.filter((r) => !r.mime.startsWith("video/")).slice(0, 24);
    if (!photos.length) {
      toast.error("No photos to put in a PDF.");
      return;
    }
    try {
      const doc = new jsPDF({ unit: "mm", format: "a4" });
      for (let i = 0; i < photos.length; i++) {
        if (i) doc.addPage();
        const photo = photos[i]!;
        let dataUrl = photo.thumb;
        if (photo.phone) {
          const file = await readPhoneAlbumItem(photo.id);
          const blob = await fetch(file.src).then((r) => r.blob());
          dataUrl = await blobToJpegDataUrl(blob);
        } else if (photo.path) {
          dataUrl = await blobToJpegDataUrl(await downloadBlob(photo.path));
        }
        if (!dataUrl) continue;
        doc.addImage(dataUrl, "JPEG", 10, 20, 190, 150, undefined, "FAST");
        doc.setFontSize(10);
        doc.text(dayKey(photo.createdAt), 10, 12);
      }
      const pdf = doc.output("blob");
      if (isNativePlatform()) await openNativeFile(pdf, "hanscope-album.pdf", "application/pdf");
      else {
        const url = URL.createObjectURL(pdf);
        window.open(url, "_blank");
      }
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <div data-camera-shell className="relative flex h-[100dvh] flex-col bg-black text-white">
      <div className="flex items-center justify-between px-3 pb-2 pt-[max(0.6rem,env(safe-area-inset-top))]">
        <button type="button" aria-label="Back" className="p-2" onClick={() => navigate({ to: "/scan" })}>
          <ChevronLeft className="h-7 w-7" />
        </button>
        <h1 className="text-lg font-medium">Albums</h1>
        <button type="button" aria-label="PDF" className="p-2 text-brand" onClick={() => void exportPdf()}>
          <FileDown className="h-6 w-6" />
        </button>
      </div>

      <div className="grid grid-cols-2 border-b border-white/10">
        <button type="button" className={cn("flex items-center justify-center py-3", tab === "photo" && "border-b-2 border-brand")} aria-label="Photos" onClick={() => { setTab("photo"); setViewId(null); }}>
          <Camera className={cn("h-6 w-6", tab === "photo" ? "text-brand" : "text-white/45")} />
        </button>
        <button type="button" className={cn("flex items-center justify-center py-3", tab === "video" && "border-b-2 border-brand")} aria-label="Videos" onClick={() => { setTab("video"); setViewId(null); }}>
          <Video className={cn("h-6 w-6", tab === "video" ? "text-brand" : "text-white/45")} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-8">
        {loading && <p className="p-6 text-center text-sm text-white/50">Loading album…</p>}
        {!loading && !groups.length && <p className="p-8 text-center text-sm text-white/50">No {tab === "video" ? "videos" : "photos"} yet. Capture from Camera.</p>}
        {groups.map(([day, list]) => (
          <section key={day} className="mt-4">
            <h2 className="px-1 pb-2 text-sm text-white/80">{day}</h2>
            <div className="grid grid-cols-4 gap-1">
              {list.map((row) => {
                return (
                  <button key={row.id} type="button" aria-label={tab === "video" ? "Open video" : "Open photo"} className="relative aspect-square overflow-hidden bg-viewer" onClick={() => setViewId(row.id)}>
                    {row.phone || !row.path
                      ? row.thumb
                        ? <img src={row.thumb} alt="" className="h-full w-full object-cover" />
                        : <span className="flex h-full w-full items-center justify-center bg-[#292735]">{tab === "video" ? <Video className="h-6 w-6 text-white/50" /> : <ImageIcon className="h-6 w-6 text-white/50" />}</span>
                      : <CloudThumb path={row.path} type={row.mime} />}
                    {tab === "video" && row.durationMs > 0 && (
                      <span className="absolute bottom-1 left-1 rounded bg-black/70 px-1 text-[10px]">{clock(row.durationMs)}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>

      {current && (
        <div className="absolute inset-0 z-40 flex flex-col bg-black">
          <div className="flex items-center justify-between px-3 pb-2 pt-[max(0.6rem,env(safe-area-inset-top))]">
            <button type="button" aria-label="Back" className="p-2" onClick={() => setViewId(null)}><ChevronLeft className="h-7 w-7" /></button>
            <span className="text-sm">{view + 1}/{rows.length}</span>
            <button type="button" aria-label="Share" className="p-2" onClick={() => void shareCurrent()}><ImageIcon className="h-5 w-5" /></button>
          </div>
          <div className="flex min-h-0 flex-1 items-center justify-center" onClick={() => {
            const next = rows[view + 1];
            if (next && !full?.clip && !full?.mime.startsWith("video/")) setViewId(next.id);
          }}>
            {!full && <div className="h-10 w-10 animate-spin rounded-full border-2 border-white/30 border-t-white" />}
            {full?.clip
              ? <ClipPlayer blob={full.clip} className="h-full w-full" />
              : full && full.mime.startsWith("video/")
              ? <video src={full.src} className="max-h-full max-w-full" controls playsInline autoPlay />
              : full && <img src={full.src} alt="" className="max-h-full max-w-full object-contain" />}
          </div>
          <div className="flex items-center justify-around px-8 pb-[max(1.2rem,env(safe-area-inset-bottom))] pt-4">
            <button type="button" aria-label="Share" className="p-3" onClick={() => void shareCurrent()}><Share2 className="h-6 w-6" /></button>
            <button type="button" aria-label="Delete" className="p-3" onClick={() => void removeCurrent()}><Trash2 className="h-6 w-6" /></button>
          </div>
        </div>
      )}
    </div>
  );
}

function CloudThumb({ path, type }: { path: string; type: string }) {
  const { data, isError } = useSignedUrl(path);
  if (isError) return <span className="flex h-full w-full items-center justify-center bg-[#292735]"><ImageOff className="h-6 w-6 text-white/50" /></span>;
  if (!data) return <span className="block h-full w-full animate-pulse bg-[#292735]" />;
  if (isVideoType(type, path)) return <SignedImage path={path} type={type} className="h-full w-full" />;
  return <img src={data} alt="" loading="lazy" className="h-full w-full object-cover" />;
}

function blobToJpegDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext("2d")!.drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL("image/jpeg", 0.82));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read photo"));
    };
    img.src = url;
  });
}

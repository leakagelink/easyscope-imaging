import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, ImageOff, Pause, Play, Trash2, X } from "lucide-react";
import { isVideoType, useSignedUrl } from "@/lib/data";
import { CLIP_MIME, decodeJpegClip, isClipType, looksLikeClip } from "@/lib/clip";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

async function blobFromSrc(src: string) {
  const res = await fetch(src);
  if (!res.ok) throw new Error("Could not load media");
  return res.blob();
}

export function ClipPlayer({ blob, src, className, autoPlay = true }: { blob?: Blob; src?: string; className?: string; autoPlay?: boolean }) {
  const [urls, setUrls] = useState<string[]>([]);
  const [fps, setFps] = useState(8);
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(autoPlay);
  const [fallback, setFallback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const urlsRef = useRef<string[]>([]);

  useEffect(() => {
    let alive = true;
    setError(null);
    setFallback(null);
    setUrls([]);
    setI(0);
    void (async () => {
      try {
        const data = blob ?? (src ? await blobFromSrc(src) : null);
        if (!data || !alive) return;
        if (await looksLikeClip(data) || isClipType(data.type)) {
          const clip = await decodeJpegClip(data);
          if (!alive) return;
          const next = clip.frames.map((f) => URL.createObjectURL(f));
          urlsRef.current.forEach((u) => URL.revokeObjectURL(u));
          urlsRef.current = next;
          setFps(clip.fps);
          setUrls(next);
          setPlaying(autoPlay);
          return;
        }
        const url = blob ? URL.createObjectURL(data) : src!;
        if (blob) urlsRef.current.push(url);
        setFallback(url);
      } catch (e) {
        if (alive) setError((e as Error).message);
      }
    })();
    return () => {
      alive = false;
      urlsRef.current.forEach((u) => URL.revokeObjectURL(u));
      urlsRef.current = [];
    };
  }, [blob, src, autoPlay]);

  useEffect(() => {
    if (!playing || urls.length < 2) return;
    const t = window.setInterval(() => setI((n) => (n + 1) % urls.length), Math.max(40, Math.round(1000 / fps)));
    return () => window.clearInterval(t);
  }, [playing, urls.length, fps]);

  if (error) return <div className={cn("flex items-center justify-center bg-muted p-4 text-sm text-muted-foreground", className)}>{error}</div>;
  if (fallback) {
    return <video src={fallback} className={className} controls playsInline />;
  }
  if (!urls.length) return <div className={cn("animate-pulse bg-muted", className)} />;
  return (
    <div className={cn("relative", className)}>
      <img src={urls[i]} alt="Clinical video" className="h-full w-full object-contain" />
      <button
        type="button"
        className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full bg-black/60 px-3 py-1.5 text-xs text-white"
        onClick={() => setPlaying((p) => !p)}
      >
        {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
        {playing ? "Pause" : "Play"}
      </button>
    </div>
  );
}

function ClipThumb({ blob, src, className }: { blob?: Blob; src?: string; className?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    let revoke: string | null = null;
    void (async () => {
      try {
        const data = blob ?? (src ? await blobFromSrc(src) : null);
        if (!data || !alive) return;
        if (await looksLikeClip(data) || isClipType(data.type)) {
          const clip = await decodeJpegClip(data);
          if (!alive || !clip.frames[0]) return;
          revoke = URL.createObjectURL(clip.frames[0]);
          setUrl(revoke);
          return;
        }
        setUrl(src ?? URL.createObjectURL(data));
      } catch {
        if (alive) setUrl(null);
      }
    })();
    return () => {
      alive = false;
      if (revoke) URL.revokeObjectURL(revoke);
    };
  }, [blob, src]);
  if (!url) return <div className={cn("animate-pulse bg-muted", className)} />;
  return (
    <span className={cn("relative block overflow-hidden bg-muted", className)}>
      <img src={url} alt="" className="h-full w-full object-cover" />
      <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/25">
        <span className="rounded-full bg-black/65 px-2 py-1 text-[10px] font-semibold tracking-wide text-white">VIDEO</span>
      </span>
    </span>
  );
}

export function SignedImage({ path, className, alt = "Clinical photograph", type }: { path: string | null | undefined; className?: string; alt?: string; type?: string }) {
  const { data, isError } = useSignedUrl(path);
  if (isError) return <div className={cn("flex items-center justify-center bg-muted", className)}><ImageOff className="h-5 w-5 text-muted-foreground" /></div>;
  if (!data) return <div className={cn("animate-pulse bg-muted", className)} />;
  if (isClipType(type, path) || type === CLIP_MIME) return <ClipThumb src={data} className={className} />;
  if (isVideoType(type, path)) {
    return (
      <span className={cn("relative block overflow-hidden bg-muted", className)}>
        <video src={data} className="h-full w-full object-cover" muted playsInline preload="metadata" />
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/25">
          <span className="rounded-full bg-black/65 px-2 py-1 text-[10px] font-semibold tracking-wide text-white">VIDEO</span>
        </span>
      </span>
    );
  }
  return <img src={data} alt={alt} className={cn("object-cover", className)} loading="lazy" />;
}

export function LocalMediaThumb({ blob, url, className }: { blob: Blob; url: string; className?: string }) {
  if (isClipType(blob.type) || blob.type === CLIP_MIME) return <ClipThumb blob={blob} className={className} />;
  if (isVideoType(blob.type)) {
    return (
      <span className={cn("relative block overflow-hidden bg-muted", className)}>
        <video src={url} className="h-full w-full object-cover" muted playsInline preload="metadata" />
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/25">
          <span className="rounded-full bg-black/65 px-2 py-1 text-[10px] font-semibold tracking-wide text-white">VIDEO</span>
        </span>
      </span>
    );
  }
  return <img src={url} alt="" className={cn("object-cover", className)} />;
}

export type ViewerItem = {
  id: string;
  path?: string | undefined;
  src?: string | undefined;
  blob?: Blob | undefined;
  type?: string | undefined;
  title?: string | undefined;
  subtitle?: string | undefined;
  patientId?: string | undefined;
  reportId?: string | null | undefined;
};

function ViewerImage({ item }: { item: ViewerItem }) {
  const { data } = useSignedUrl(item.src || item.blob ? null : item.path);
  const src = item.src ?? data;
  const type = item.type ?? item.blob?.type;
  if (item.blob && (isClipType(type) || isVideoType(type))) {
    return <ClipPlayer blob={item.blob} className="max-h-full max-w-full" />;
  }
  if (!src) return <div className="h-10 w-10 animate-spin rounded-full border-2 border-viewer-foreground/30 border-t-viewer-foreground" />;
  if (isClipType(type, item.path) || isClipType(type, item.src) || isVideoType(type, item.path) || isVideoType(type, item.src)) {
    return <ClipPlayer src={src} className="max-h-full max-w-full" />;
  }
  return <img src={src} alt="Clinical photograph" className="max-h-full max-w-full object-contain" />;
}

export function Viewer({
  items, index, onIndex, onClose, onDelete,
}: {
  items: ViewerItem[];
  index: number | null;
  onIndex: (i: number) => void;
  onClose: () => void;
  onDelete?: (item: ViewerItem) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  useEffect(() => setConfirm(false), [index]);
  const item = index !== null ? items[index] : null;
  return (
    <Dialog open={!!item} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex h-[100dvh] max-w-none flex-col gap-0 border-0 bg-viewer p-0 text-viewer-foreground sm:max-w-none sm:rounded-none [&>button]:hidden">
        <DialogTitle className="sr-only">Image viewer</DialogTitle>
        {item && (
          <>
            <div className="flex items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold">{item.title}</div>
                <div className="truncate text-xs opacity-70">{item.subtitle}</div>
              </div>
              <div className="flex items-center gap-1">
                <span className="mr-2 text-xs opacity-70">{index! + 1} / {items.length}</span>
                <Button size="icon" variant="ghost" className="text-viewer-foreground hover:bg-viewer-foreground/10 hover:text-viewer-foreground" onClick={onClose} aria-label="Close"><X /></Button>
              </div>
            </div>
            <div className="relative flex min-h-0 flex-1 items-center justify-center px-2">
              <ViewerImage item={item} />
              {index! > 0 && (
                <button className="absolute left-2 rounded-full bg-viewer-foreground/10 p-3" onClick={() => onIndex(index! - 1)} aria-label="Previous"><ChevronLeft /></button>
              )}
              {index! < items.length - 1 && (
                <button className="absolute right-2 rounded-full bg-viewer-foreground/10 p-3" onClick={() => onIndex(index! + 1)} aria-label="Next"><ChevronRight /></button>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 p-4">
              {item.patientId && (
                <Button asChild variant="secondary" size="sm"><Link to="/patients/$id" params={{ id: item.patientId }} onClick={onClose}>Open patient</Link></Button>
              )}
              {item.reportId && (
                <Button asChild variant="secondary" size="sm"><Link to="/reports/$id" params={{ id: item.reportId }} onClick={onClose}>Open report</Link></Button>
              )}
              {onDelete && (confirm ? (
                <Button size="sm" variant="destructive" onClick={() => onDelete(item)}>Confirm delete</Button>
              ) : (
                <Button size="sm" variant="destructive" onClick={() => setConfirm(true)}><Trash2 className="h-4 w-4" /> Delete</Button>
              ))}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

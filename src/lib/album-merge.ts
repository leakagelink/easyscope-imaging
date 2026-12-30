import { isVideoType, type Media } from "@/lib/data";

export type AlbumRow = {
  id: string;
  mime: string;
  createdAt: number;
  durationMs: number;
  thumb: string;
  phone: boolean;
  path?: string;
  /** The account copy of this capture. */
  cloud?: Media;
};

// Older account copies were stamped after their upload finished, so they can trail the phone copy.
const EARLY_MS = 5_000;
const LATE_PHOTO_MS = 20_000;
const LATE_VIDEO_MS = 90_000;

function isVideo(row: AlbumRow) {
  return isVideoType(row.mime, row.path);
}

/**
 * One list of phone files and account files. A capture that exists in both shows once,
 * using the phone file and remembering its account copy.
 */
export function mergeAlbum(phone: AlbumRow[], cloud: Media[], tab: "photo" | "video"): AlbumRow[] {
  const wantVideo = tab === "video";
  const local = phone.filter((r) => isVideo(r) === wantVideo).map((r) => ({ ...r }));
  const sameKind = cloud.filter((m) => isVideoType(m.file_type, m.file_url) === wantVideo);
  const remote = sameKind.filter((m) => !m.report_id);
  const late = wantVideo ? LATE_VIDEO_MS : LATE_PHOTO_MS;

  const pairs: { row: AlbumRow; media: Media; gap: number }[] = [];
  for (const media of remote) {
    const at = new Date(media.captured_at).getTime();
    for (const row of local) {
      const gap = at - row.createdAt;
      if (gap >= -EARLY_MS && gap <= late) pairs.push({ row, media, gap: Math.abs(gap) });
    }
  }
  pairs.sort((a, b) => a.gap - b.gap);
  const matched = new Set<string>();
  for (const { row, media } of pairs) {
    if (row.cloud || matched.has(media.id)) continue;
    row.cloud = media;
    matched.add(media.id);
  }

  const shown = [...local.map((r) => r.createdAt), ...remote.map((m) => new Date(m.captured_at).getTime())];
  // A report photo picked from the phone carries that file's time, so skip the duplicate.
  const fromReports = sameKind.filter((m) => {
    if (!m.report_id) return false;
    const at = new Date(m.captured_at).getTime();
    return !shown.some((t) => Math.abs(at - t) <= EARLY_MS);
  });

  const onlyCloud: AlbumRow[] = [...remote.filter((m) => !matched.has(m.id)), ...fromReports]
    .map((m) => ({
      id: m.id,
      mime: m.file_type,
      createdAt: new Date(m.captured_at).getTime(),
      durationMs: 0,
      thumb: "",
      phone: false,
      path: m.file_url,
      cloud: m,
    }));
  return [...local, ...onlyCloud].sort((a, b) => b.createdAt - a.createdAt);
}

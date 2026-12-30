import { describe, expect, it } from "vitest";
import { mergeAlbum, type AlbumRow } from "@/lib/album-merge";
import type { Media } from "@/lib/data";

const T = Date.parse("2026-12-30T10:00:00Z");
const DAY = 86_400_000;
const local = (id: string, at: number, mime = "image/jpeg"): AlbumRow => ({ id, mime, createdAt: at, durationMs: 0, thumb: "", phone: true });
const remote = (id: string, at: number, extra: Partial<Media> = {}) =>
  ({ id, file_url: `u/${id}.jpg`, file_type: "image/jpeg", captured_at: new Date(at).toISOString(), report_id: null, ...extra }) as Media;

describe("mergeAlbum", () => {
  it("keeps older account photos next to new phone photos", () => {
    const rows = mergeAlbum([local("p1", T)], [remote("c1", T - 3 * DAY)], "photo");
    expect(rows.map((r) => r.id)).toEqual(["p1", "c1"]);
  });

  it("shows one tile when the same capture is on the phone and in the account", () => {
    const rows = mergeAlbum(
      [local("p1", T), local("p2", T + 3000)],
      [remote("c2", T + 3500), remote("c1", T + 500)],
      "photo",
    );
    expect(rows.map((r) => [r.id, r.cloud?.id])).toEqual([["p2", "c2"], ["p1", "c1"]]);
  });

  it("separates photos from videos", () => {
    const cloud = [remote("v1", T, { file_type: "video/mp4", file_url: "u/v1.mp4" })];
    expect(mergeAlbum([local("p1", T)], cloud, "video").map((r) => r.id)).toEqual(["v1"]);
    expect(mergeAlbum([local("p1", T)], cloud, "photo").map((r) => r.id)).toEqual(["p1"]);
  });

  it("skips report copies of photos already listed", () => {
    const cloud = [remote("r1", T + 400, { report_id: "x" }), remote("r2", T - DAY, { report_id: "x" })];
    expect(mergeAlbum([local("p1", T)], cloud, "photo").map((r) => r.id)).toEqual(["p1", "r2"]);
  });
});

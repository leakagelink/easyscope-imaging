import { jsPDF } from "jspdf";
import { supabase } from "@/integrations/supabase/client";
import { decodeJpegClip, isClipType, looksLikeClip } from "./clip";
import { downloadBlob, fmtDate, isVideoType, type Clinic, type ClinicLocation, type Doctor, type Media, type Patient, type Report } from "./data";
import { isNativePlatform } from "./platform";

type Img = { data: string; w: number; h: number; fmt: "JPEG" | "PNG"; label?: string };

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = window.setTimeout(() => reject(new Error("timed out")), ms);
    promise.then(
      (v) => { window.clearTimeout(t); resolve(v); },
      (e) => { window.clearTimeout(t); reject(e); },
    );
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("Could not read image"));
    reader.readAsDataURL(blob);
  });
}

async function blobToImg(blob: Blob, fmt: "JPEG" | "PNG", max = 1600): Promise<Img> {
  const typed = blob.type ? blob : new Blob([await blob.arrayBuffer()], { type: fmt === "PNG" ? "image/png" : "image/jpeg" });
  const dataUrl = await withTimeout(blobToDataUrl(typed), 8000);
  const el = await withTimeout(new Promise<HTMLImageElement>((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error("image"));
    i.src = dataUrl;
  }), 8000);
  const nw = el.naturalWidth || 1;
  const nh = el.naturalHeight || 1;
  const scale = Math.min(1, max / Math.max(nw, nh));
  const w = Math.max(1, Math.round(nw * scale));
  const h = Math.max(1, Math.round(nh * scale));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(el, 0, 0, w, h);
  const jpeg = c.toDataURL("image/jpeg", 0.82);
  return { data: jpeg, w, h, fmt: "JPEG" };
}

/** Do not decode video in the WebView — VP8/WebM hangs PDF generation on Android. */
async function videoPoster(blob: Blob, max = 1600): Promise<Img | null> {
  const url = URL.createObjectURL(blob);
  try {
    const el = document.createElement("video");
    el.muted = true;
    el.playsInline = true;
    el.preload = "auto";
    await withTimeout(new Promise<void>((res, rej) => {
      el.onloadeddata = () => res();
      el.onerror = () => rej(new Error("video"));
      el.src = url;
    }), 2000);
    const w0 = el.videoWidth || 640;
    const h0 = el.videoHeight || 480;
    const scale = Math.min(1, max / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * scale));
    const h = Math.max(1, Math.round(h0 * scale));
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    c.getContext("2d")!.drawImage(el, 0, 0, w, h);
    return { data: c.toDataURL("image/jpeg", 0.85), w, h, fmt: "JPEG" };
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function videoCard(index: number): Img {
  const w = 640, h = 360;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#292735";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#ececf6";
  ctx.font = "28px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(`Video clip ${index + 1}`, w / 2, h / 2 - 8);
  ctx.font = "18px sans-serif";
  ctx.fillStyle = "#a9d0e8";
  ctx.fillText("Play this clip in HanScope", w / 2, h / 2 + 24);
  return { data: c.toDataURL("image/jpeg", 0.85), w, h, fmt: "JPEG", label: `Video ${index + 1}` };
}

async function loadImg(path: string | null | undefined, fmt: "JPEG" | "PNG", max?: number, type?: string) {
  if (!path) return null;
  try {
    const blob = await withTimeout(downloadBlob(path), 30000);
    if (isClipType(type, path) || isClipType(blob.type) || await looksLikeClip(blob)) {
      const clip = await decodeJpegClip(blob);
      const first = clip.frames[0];
      if (!first) return videoCard(0);
      return await blobToImg(first, "JPEG", max);
    }
    if (isVideoType(type, path) || isVideoType(blob.type, path)) {
      const poster = await videoPoster(blob, max);
      return poster ?? videoCard(0);
    }
    return await blobToImg(blob, fmt, max);
  } catch {
    return isVideoType(type, path) ? videoCard(0) : null;
  }
}

export type ReportBundle = {
  report: Report;
  patient: Patient;
  media: Media[];
  doctor: Doctor;
  clinic: Clinic | null;
  location: ClinicLocation | null;
};

export async function loadReportBundle(reportId: string): Promise<ReportBundle> {
  const { data: report, error } = await supabase.from("reports").select("*").eq("id", reportId).single();
  if (error) throw error;
  const uid = report.doctor_id;
  const [p, m, d, c, l] = await Promise.all([
    supabase.from("patients").select("*").eq("id", report.patient_id).single(),
    supabase.from("clinical_media").select("*").eq("report_id", reportId).order("sort_order"),
    supabase.from("doctors").select("*").eq("user_id", uid).maybeSingle(),
    report.clinic_id
      ? supabase.from("clinics").select("*").eq("id", report.clinic_id).maybeSingle()
      : supabase.from("clinics").select("*").eq("doctor_id", uid).eq("is_primary", true).limit(1).maybeSingle(),
    report.clinic_location_id
      ? supabase.from("clinic_locations").select("*").eq("id", report.clinic_location_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  if (p.error) throw p.error;
  return {
    report,
    patient: p.data,
    media: m.data ?? [],
    doctor: (d.data as Doctor) ?? ({ doctor_name: "", qualification: "", registration_number: "" } as Doctor),
    clinic: (c.data as Clinic | null) ?? null,
    location: (l.data as ClinicLocation | null) ?? null,
  };
}

/**
 * One A4 page. Photos shrink until everything fits. Only a very long findings text spills onto a second page.
 */
export async function buildReportPdf(b: ReportBundle): Promise<Blob> {
  const { report, patient, media, doctor, clinic, location } = b;
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const W = 210, H = 297, M = 14, CW = W - M * 2;
  const ink: [number, number, number] = [41, 39, 53];
  const soft: [number, number, number] = [98, 99, 121];
  const accent: [number, number, number] = [60, 61, 124];
  const bottom = H - M - 10;

  const loaded = await Promise.all([
    loadImg(clinic?.logo_url, "PNG", 600),
    doctor.show_signature ? loadImg(doctor.signature_url, "PNG", 800) : null,
    doctor.show_stamp ? loadImg(doctor.stamp_url, "PNG", 800) : null,
    doctor.show_clinic_stamp ? loadImg(doctor.clinic_stamp_url, "PNG", 800) : null,
    ...media.filter((m) => !isVideoType(m.file_type, m.file_url) && !isClipType(m.file_type, m.file_url)).map((m, i) => loadImg(m.file_url, "JPEG", 1200, m.file_type).then((img) => {
      if (!img) return null;
      return { ...img, label: img.label ?? `Image ${i + 1}` };
    })),
  ]);
  const logo = loaded[0];
  const sig = loaded[1];
  const stamps = [loaded[2], loaded[3]].filter((x): x is Img => !!x);
  const imgs = loaded.slice(4).filter((p): p is Img => !!p);

  const clinicName = location?.location_name || clinic?.clinic_name || "";
  const address = location?.address || clinic?.address || "";
  const phone = location?.phone || clinic?.phone || "";
  const findings = (report.diagnosis_findings ?? "").trim() || "—";
  const notes = (report.additional_notes ?? "").trim();
  const disclaimer = doctor.show_disclaimer && doctor.disclaimer_text ? doc.splitTextToSize(doctor.disclaimer_text, CW - 30) as string[] : [];

  const cols = imgs.length <= 1 ? 1 : imgs.length <= 4 ? 2 : 3;
  const rows = Math.ceil(imgs.length / cols);
  const gap = 4;
  const cellW = (CW - gap * (cols - 1)) / cols;
  const textLines = (text: string) => {
    doc.setFont("helvetica", "normal").setFontSize(9.5);
    return doc.splitTextToSize(text, CW) as string[];
  };
  const findingsLines = textLines(findings);
  const notesLines = notes ? textLines(notes) : [];
  const signH = 30;

  // Height used above and below the photos.
  const fixed = M + 22 + 9 + 9 + 19 + 6 + (rows ? 7 + rows * 4 : 0) + 7 + 5
    + (notesLines.length ? 7 + 4 : 0) + 3 + signH;
  const textH = (findingsLines.length + notesLines.length) * 4.6;
  let cellH = rows ? Math.min(cols === 1 ? 96 : 66, (bottom - fixed - textH) / rows) : 0;
  // Too much text for one page: keep the photos readable and let the text continue on page 2.
  if (rows && cellH < 34) cellH = 34;

  let y = M;
  let tx = M;
  if (logo) {
    const h = 16, w = Math.min(36, (logo.w / Math.max(logo.h, 1)) * h);
    try { doc.addImage(logo.data, logo.fmt, M, y, w, h); } catch { /* skip logo */ }
    tx = M + w + 5;
  }
  doc.setTextColor(...ink).setFont("helvetica", "bold").setFontSize(14);
  doc.text(clinicName || "Clinic", tx, y + 5);
  doc.setFont("helvetica", "normal").setFontSize(8).setTextColor(...soft);
  const contact = [address, [phone, clinic?.email, clinic?.website].filter(Boolean).join("  ·  ")].filter(Boolean);
  doc.text((doc.splitTextToSize(contact.join("\n"), 95) as string[]).slice(0, 2), tx, y + 9.5);

  doc.setTextColor(...ink).setFont("helvetica", "bold").setFontSize(10);
  doc.text(doctor.doctor_name || "", W - M, y + 5, { align: "right" });
  doc.setFont("helvetica", "normal").setFontSize(8).setTextColor(...soft);
  if (doctor.qualification) doc.text(doctor.qualification, W - M, y + 9.5, { align: "right" });
  if (doctor.registration_number) doc.text(`Reg. No: ${doctor.registration_number}`, W - M, y + 13.5, { align: "right" });
  y += 22;
  doc.setDrawColor(82, 161, 208).setLineWidth(0.6).line(M, y, W - M, y);
  y += 9;

  doc.setTextColor(...accent).setFont("helvetica", "bold").setFontSize(12.5);
  doc.text("CLINICAL REPORT", M, y);
  doc.setFont("helvetica", "normal").setFontSize(8).setTextColor(...soft);
  doc.text(`Report ID: ${report.report_number}`, W - M, y - 3, { align: "right" });
  doc.text(`Report Date: ${fmtDate(report.report_date)}`, W - M, y + 1, { align: "right" });
  if (report.examination_date) doc.text(`Examination: ${fmtDate(report.examination_date)}`, W - M, y + 5, { align: "right" });
  y += 9;

  doc.setFillColor(242, 247, 251).setDrawColor(225, 226, 238).setLineWidth(0.2);
  doc.roundedRect(M, y, CW, 19, 2, 2, "FD");
  const cells: [string, string][] = [
    ["Patient Name", patient.name],
    ["Age / Gender", `${patient.age} yrs / ${patient.gender}`],
    ["Patient ID", patient.patient_id || "—"],
    ["Phone", patient.phone || "—"],
  ];
  cells.forEach(([k, v], i) => {
    const cx = M + 5 + (i % 2) * (CW / 2);
    const cy = y + 6 + Math.floor(i / 2) * 8;
    doc.setFont("helvetica", "normal").setFontSize(7).setTextColor(...soft).text(k.toUpperCase(), cx, cy - 1.5);
    doc.setFont("helvetica", "bold").setFontSize(9.5).setTextColor(...ink).text(v, cx, cy + 2.5);
  });
  y += 25;

  const section = (title: string) => {
    doc.setFont("helvetica", "bold").setFontSize(9).setTextColor(...accent).text(title, M, y);
    doc.setDrawColor(225, 226, 238).setLineWidth(0.2).line(M, y + 1.8, W - M, y + 1.8);
    y += 7;
  };
  const ensure = (need: number) => {
    if (y + need <= bottom) return;
    doc.addPage();
    y = M;
  };

  if (rows) {
    section("CLINICAL PHOTOGRAPHS");
    for (let i = 0; i < imgs.length; i += cols) {
      for (let c = 0; c < cols && i + c < imgs.length; c++) {
        const im = imgs[i + c]!;
        const r = Math.min(cellW / Math.max(im.w, 1), cellH / Math.max(im.h, 1));
        const w = im.w * r, h = im.h * r;
        const left = M + c * (cellW + gap);
        doc.setFillColor(246, 247, 251).rect(left, y, cellW, cellH, "F");
        try {
          doc.addImage(im.data, "JPEG", left + (cellW - w) / 2, y + (cellH - h) / 2, w, h, undefined, "FAST");
        } catch {
          try { doc.addImage(im.data, im.fmt, left + (cellW - w) / 2, y + (cellH - h) / 2, w, h); } catch { /* skip */ }
        }
        doc.setFont("helvetica", "normal").setFontSize(7).setTextColor(...soft);
        doc.text(im.label ?? `Image ${i + c + 1}`, left, y + cellH + 3.2);
      }
      y += cellH + 4;
    }
    y += 2;
  }

  const paragraph = (lines: string[]) => {
    doc.setFont("helvetica", "normal").setFontSize(9.5).setTextColor(...ink);
    for (const ln of lines) {
      ensure(4.6);
      doc.text(ln, M, y);
      y += 4.6;
    }
    y += 4;
  };
  section("DIAGNOSIS / FINDINGS");
  paragraph(findingsLines);
  if (notesLines.length) {
    ensure(12);
    section("ADDITIONAL NOTES");
    paragraph(notesLines);
  }

  ensure(signH);
  y += 3;
  const sx = W - M - 58;
  let ix = M;
  for (const im of stamps) {
    const h = 22, w = Math.min(34, (im.w / Math.max(im.h, 1)) * h);
    try { doc.addImage(im.data, im.fmt, ix, y, w, h); } catch { /* skip stamp */ }
    ix += w + 5;
  }
  if (sig) {
    const h = 14, w = Math.min(52, (sig.w / Math.max(sig.h, 1)) * h);
    try { doc.addImage(sig.data, sig.fmt, sx + (58 - w) / 2, y + 1, w, h); } catch { /* skip signature */ }
  }
  const ly = y + 17;
  doc.setDrawColor(...soft).setLineWidth(0.2).line(sx, ly, W - M, ly);
  doc.setFont("helvetica", "bold").setFontSize(9).setTextColor(...ink).text(doctor.doctor_name || "Doctor", sx + 29, ly + 4.5, { align: "center" });
  doc.setFont("helvetica", "normal").setFontSize(7.5).setTextColor(...soft);
  if (doctor.qualification) doc.text(doctor.qualification, sx + 29, ly + 8, { align: "center" });
  if (doctor.registration_number) doc.text(`Reg. No: ${doctor.registration_number}`, sx + 29, ly + 11.5, { align: "center" });

  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setDrawColor(225, 226, 238).line(M, H - M - 7, W - M, H - M - 7);
    doc.setFont("helvetica", "normal").setFontSize(7).setTextColor(...soft);
    if (disclaimer.length) doc.text(disclaimer.slice(0, 2), M, H - M - 3.5);
    doc.text(`Page ${p} of ${pages}`, W - M, H - M - 3.5, { align: "right" });
    doc.text("Generated with HanScope", W - M, H - M, { align: "right" });
  }
  return doc.output("blob");
}

export function pdfFileName(b: ReportBundle) {
  return `${b.report.report_number}.pdf`;
}

export async function openPdf(blob: Blob, filename: string) {
  if (isNativePlatform()) {
    const { openNativeFile } = await import("./easyscope-device");
    await openNativeFile(blob, filename, "application/pdf");
    return;
  }
  const url = URL.createObjectURL(blob);
  window.open(url, "_blank");
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function sharePdf(blob: Blob, filename: string): Promise<"shared" | "downloaded"> {
  if (isNativePlatform()) {
    // Opens the Android share sheet, so the report can go straight to WhatsApp.
    const { shareNativeFile } = await import("./easyscope-device");
    await shareNativeFile(blob, filename, "application/pdf");
    return "shared";
  }
  const file = new File([blob], filename, { type: "application/pdf" });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.share && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: filename });
      return "shared";
    } catch (e) {
      if ((e as Error).name === "AbortError") return "shared";
    }
  }
  downloadPdf(blob, filename);
  return "downloaded";
}

export function downloadPdf(blob: Blob, filename: string) {
  if (isNativePlatform()) {
    void openPdf(blob, filename);
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

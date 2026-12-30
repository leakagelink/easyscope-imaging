package com.easyscope.app;

import android.os.SystemClock;
import android.util.Log;

/** Live numbers for why USB record sticks or plays frame-by-frame. */
final class RecordProbe {
    static final String TAG = "EasyScopeRec";

    volatile boolean recording;
    volatile int usbReads;
    volatile int usbEmpty;
    volatile int usbJpeg;
    volatile int usbNv21;
    volatile int jpegIn;
    volatile int nv21In;
    volatile int nv21Skip;
    volatile int encoded;
    volatile int dups;
    volatile int jpegFail;
    volatile int queueFail;
    volatile int muxFrames;
    volatile int lastRead;
    volatile int maxRead;
    volatile int shutter;
    /** Camera opens and lost pictures since record start. Both should stay 0. */
    volatile int opens;
    volatile int drops;
    volatile int usbErrors;
    volatile int lastError;
    volatile int lastJpegBytes;
    volatile long startAt;
    volatile long lastUsbAt;
    volatile long lastFrameAt;
    volatile long maxUsbGap;
    volatile long maxFrameGap;
    volatile long bytes;
    volatile boolean mux;
    volatile String src = "-";
    volatile String color = "-";
    volatile String err = "none";

    void reset() {
        recording = true;
        usbReads = usbEmpty = usbJpeg = usbNv21 = 0;
        jpegIn = nv21In = nv21Skip = encoded = dups = jpegFail = queueFail = muxFrames = 0;
        lastRead = maxRead = shutter = lastJpegBytes = 0;
        opens = drops = usbErrors = lastError = 0;
        startAt = SystemClock.elapsedRealtime();
        lastUsbAt = lastFrameAt = 0;
        maxUsbGap = maxFrameGap = 0;
        bytes = 0;
        mux = false;
        src = "-";
        err = "none";
    }

    void usb(int got) {
        usbReads++;
        lastRead = got;
        if (got > maxRead) maxRead = got;
        if (got <= 0) {
            usbEmpty++;
            if (got < 0 && got != -110) {
                usbErrors++;
                lastError = got;
            }
            return;
        }
        // Only real data counts. Timeouts used to hide a silent camera here.
        long now = SystemClock.elapsedRealtime();
        if (lastUsbAt > 0) {
            long gap = now - lastUsbAt;
            if (gap > maxUsbGap) maxUsbGap = gap;
        }
        lastUsbAt = now;
    }

    void frameIn(boolean nv21, int size) {
        long now = SystemClock.elapsedRealtime();
        if (lastFrameAt > 0) {
            long gap = now - lastFrameAt;
            if (gap > maxFrameGap) maxFrameGap = gap;
        }
        lastFrameAt = now;
        if (nv21) {
            nv21In++;
            src = "NV21";
        } else {
            jpegIn++;
            lastJpegBytes = size;
            if ("-".equals(src) || "JPEG".equals(src)) src = "JPEG";
        }
    }

    void fail(String message) {
        if (message != null && !message.isEmpty()) err = message;
        Log.e(TAG, err);
    }

    String snapshot() {
        long ms = Math.max(1, SystemClock.elapsedRealtime() - (startAt == 0 ? SystemClock.elapsedRealtime() : startAt));
        double sec = ms / 1000.0;
        int unique = Math.max(0, encoded - dups);
        String hint;
        if (!recording && encoded == 0) hint = "NO-ENCODE no frames reached encoder";
        else if (usbReads > 8 && usbJpeg + usbNv21 == 0) hint = "USB-STUCK packets come but no JPEG/NV21 assembled";
        else if (opens > 0) hint = "CAMERA-REOPENED " + opens + " times while recording";
        else if (drops > 4) hint = "PICTURES-LOST " + drops;
        else if (maxUsbGap > 400) hint = "USB-GAP camera/read pauses " + maxUsbGap + "ms";
        else if (unique / sec < 8 && maxFrameGap > 400) hint = "FRAME-GAP frames arrive " + maxFrameGap + "ms apart (slideshow)";
        else if (encoded > 8 && unique < encoded / 4) hint = "DUP-FRAMES encoder repeating same picture";
        else if (queueFail > 4) hint = "ENCODER-BUSY input buffers full";
        else if (jpegFail > 4) hint = "JPEG-DECODE failing";
        else if (nv21Skip > 4) hint = "NV21-SIZE mismatch skipped";
        else if (recording && ms > 1200 && muxFrames == 0) hint = "MUXER not writing yet";
        else if (unique / sec >= 12) hint = "OK unique fps " + round1(unique / sec);
        else if (encoded > 0) hint = "LOW-FPS unique " + round1(unique / sec) + "/s (need ~15+)";
        else hint = "WAITING first frame";

        String text = "REC 3.33 " + (recording ? "ON" : "OFF") + " " + (int) sec + "s"
            + "\nsrc=" + src + " color=" + color
            + "\nusb read=" + usbReads + " empty=" + usbEmpty + " jpeg=" + usbJpeg + " nv21=" + usbNv21
            + " lastPkt=" + lastRead + " maxPkt=" + maxRead + " btn=" + shutter + " usbGapMax=" + maxUsbGap + "ms"
            + "\nopens=" + opens + " drop=" + drops + " usbErr=" + usbErrors + " lastErr=" + lastError
            + "\nin jpeg=" + jpegIn + " nv21=" + nv21In + " skip=" + nv21Skip + " jpegBytes=" + lastJpegBytes
            + " frameGapMax=" + maxFrameGap + "ms"
            + "\nenc=" + encoded + " unique=" + unique + " dup=" + dups
            + " qFail=" + queueFail + " jpegFail=" + jpegFail
            + "\nmux=" + (mux ? "yes" : "no") + " muxFrames=" + muxFrames + " file=" + bytes
            + "\nfps in=" + round1((jpegIn + nv21In) / sec)
            + " enc=" + round1(encoded / sec)
            + " unique=" + round1(unique / sec)
            + "\nerr=" + err
            + "\nhint=" + hint;
        Log.i(TAG, text.replace("\n", " | "));
        return text;
    }

    private static String round1(double v) {
        return String.format(java.util.Locale.US, "%.1f", v);
    }
}

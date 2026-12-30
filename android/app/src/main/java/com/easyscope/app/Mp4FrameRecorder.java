package com.easyscope.app;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.os.SystemClock;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.nio.ByteBuffer;

/**
 * H.264 of the USB pictures. Each one keeps its real arrival time, so playback moves like the camera did.
 */
final class Mp4FrameRecorder {
    private static final int WIDTH = 640;
    private static final int HEIGHT = 480;
    /** Rate hint for the encoder. The camera sends up to about 20 pictures a second. */
    private static final int FPS = 20;
    private static final long HOLD_NS = 200_000_000L;
    private static final int Y_SIZE = WIDTH * HEIGHT;
    private static final int YUV_SIZE = Y_SIZE * 3 / 2;
    private static final int BITRATE = 3_000_000;

    private final Object lock = new Object();
    private final BitmapFactory.Options decodeOpts = new BitmapFactory.Options();
    private final byte[] pendingYuv = new byte[YUV_SIZE];
    private final byte[] workYuv = new byte[YUV_SIZE];
    private final int[] pixels = new int[Y_SIZE];
    private final byte[] rgb565 = new byte[Y_SIZE * 2];
    private final java.nio.ByteBuffer rgb565Buf = java.nio.ByteBuffer.wrap(rgb565);
    private volatile boolean running;
    private volatile boolean yuvReady;
    private volatile byte[] pendingJpeg;
    private Bitmap decodeBitmap;
    private byte[] lastJpeg;
    private File file;
    private Thread worker;
    private MediaCodec codec;
    private MediaMuxer muxer;
    private int track = -1;
    private boolean muxerStarted;
    private RecordProbe probe = new RecordProbe();

    Mp4FrameRecorder() {
        decodeOpts.inPreferredConfig = Bitmap.Config.RGB_565;
        decodeOpts.inMutable = true;
        decodeOpts.inDither = false;
        decodeOpts.inScaled = false;
        decodeOpts.inSampleSize = 1;
    }

    boolean isRunning() {
        return running;
    }

    void start(Context context, RecordProbe nextProbe) throws Exception {
        release();
        probe = nextProbe == null ? new RecordProbe() : nextProbe;
        if (context == null) throw new IllegalStateException("No Android context");
        file = new File(context.getCacheDir(), "easyscope-clip.mp4");
        if (file.exists()) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
        }
        codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC);
        configureEncoder(codec, probe);
        codec.start();
        muxer = new MediaMuxer(file.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
        track = -1;
        muxerStarted = false;
        pendingJpeg = null;
        lastJpeg = null;
        yuvReady = false;
        running = true;
        worker = new Thread(this::encodeLoop, "EasyScopeMp4");
        worker.setPriority(Thread.MAX_PRIORITY);
        worker.start();
    }

    void offerJpeg(byte[] jpeg) {
        if (!running || jpeg == null || jpeg.length < 800) return;
        int[] size = JpegFrames.sofSize(jpeg);
        if (size != null && (size[0] < 320 || size[1] < 240 || size[0] > 1280 || size[1] > 960)) return;
        pendingJpeg = jpeg;
        probe.frameIn(false, jpeg.length);
    }

    void offerNv21(byte[] nv21, int width, int height) {
        if (!running) return;
        if (nv21 == null || width != WIDTH || height != HEIGHT || nv21.length < YUV_SIZE) {
            probe.nv21Skip++;
            return;
        }
        synchronized (lock) {
            System.arraycopy(nv21, 0, pendingYuv, 0, YUV_SIZE);
            yuvReady = true;
            pendingJpeg = null;
        }
        probe.frameIn(true, nv21.length);
    }

    File stop() throws Exception {
        running = false;
        Thread thread = worker;
        worker = null;
        if (thread != null) {
            thread.join(3000);
        }
        Exception stopError = shutdownCodec(true);
        probe.recording = false;
        probe.bytes = file != null && file.exists() ? file.length() : 0;
        if (stopError != null) probe.fail(stopError.getMessage());
        if (file == null || !file.exists() || file.length() < 1000) {
            probe.fail(stopError != null ? stopError.getMessage() : "Video clip was empty");
            if (stopError != null) throw stopError;
            throw new IllegalStateException("Video clip was empty. " + probe.snapshot());
        }
        return file;
    }

    void release() {
        running = false;
        Thread thread = worker;
        worker = null;
        if (thread != null) {
            try { thread.join(400); } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }
        shutdownCodec(false);
        if (decodeBitmap != null && !decodeBitmap.isRecycled()) {
            try { decodeBitmap.recycle(); } catch (Throwable ignored) { /* */ }
        }
        decodeBitmap = null;
        file = null;
    }

    private void encodeLoop() {
        long startNs = 0;
        long lastNs = 0;
        long ptsUs = 0;
        boolean have = false;
        boolean waiting = false;
        while (running) {
            if (ingestLatest()) {
                have = true;
                waiting = true;
            }
            long nowNs = SystemClock.elapsedRealtimeNanos();
            // Repeat the last picture only when the camera is quiet, so the clip keeps its real length.
            boolean repeat = have && !waiting && nowNs - lastNs >= HOLD_NS;
            if (waiting || repeat) {
                if (startNs == 0) startNs = nowNs;
                long nextPts = Math.max(ptsUs + 1000, (nowNs - startNs) / 1000);
                if (submitYuv(workYuv, nextPts)) {
                    ptsUs = nextPts;
                    lastNs = nowNs;
                    probe.encoded++;
                    if (!waiting) probe.dups++;
                    waiting = false;
                } else {
                    probe.queueFail++;
                }
            }
            drain(false);
            try {
                Thread.sleep(3);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
                break;
            }
        }
        try {
            int eos = codec.dequeueInputBuffer(200_000);
            if (eos >= 0) {
                codec.queueInputBuffer(eos, 0, 0, ptsUs + 1000, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
            }
            drain(true);
        } catch (Throwable error) {
            probe.fail("encodeLoop " + error.getMessage());
        }
    }

    private boolean ingestLatest() {
        synchronized (lock) {
            if (yuvReady) {
                nv21ToNv12(pendingYuv, workYuv, WIDTH, HEIGHT);
                yuvReady = false;
                return true;
            }
        }
        byte[] jpeg = pendingJpeg;
        if (jpeg != null && jpeg != lastJpeg) {
            lastJpeg = jpeg;
            return encodeJpeg(jpeg);
        }
        return false;
    }

    private boolean encodeJpeg(byte[] jpeg) {
        decodeOpts.inBitmap = decodeBitmap != null && !decodeBitmap.isRecycled() ? decodeBitmap : null;
        Bitmap decoded = null;
        try {
            decoded = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.length, decodeOpts);
        } catch (IllegalArgumentException ignored) {
            decoded = null;
        }
        if (decoded == null) {
            decodeOpts.inBitmap = null;
            try {
                decoded = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.length, decodeOpts);
            } catch (Exception retry) {
                probe.jpegFail++;
                return false;
            }
        }
        if (decoded == null) {
            probe.jpegFail++;
            return false;
        }
        if (decoded.getWidth() < 320 || decoded.getHeight() < 240) {
            if (decoded != decodeBitmap) decoded.recycle();
            probe.jpegFail++;
            return false;
        }
        decodeBitmap = decoded;
        Bitmap scaled = decoded;
        if (decoded.getWidth() != WIDTH || decoded.getHeight() != HEIGHT) {
            scaled = Bitmap.createScaledBitmap(decoded, WIDTH, HEIGHT, true);
        }
        try {
            if (NativeUsb.loaded && scaled.getConfig() == Bitmap.Config.RGB_565) {
                rgb565Buf.clear();
                scaled.copyPixelsToBuffer(rgb565Buf);
                NativeUsb.rgb565ToNv12(rgb565, workYuv, WIDTH, HEIGHT);
            } else {
                scaled.getPixels(pixels, 0, WIDTH, 0, 0, WIDTH, HEIGHT);
                argbToNv12(pixels, workYuv, WIDTH, HEIGHT);
            }
            return true;
        } finally {
            if (scaled != decoded) scaled.recycle();
        }
    }

    private boolean submitYuv(byte[] nv12, long ptsUs) {
        int input = codec.dequeueInputBuffer(80_000);
        if (input < 0) return false;
        ByteBuffer buffer = codec.getInputBuffer(input);
        if (buffer == null) return false;
        buffer.clear();
        int size = Math.min(nv12.length, buffer.remaining());
        buffer.put(nv12, 0, size);
        codec.queueInputBuffer(input, 0, size, ptsUs, 0);
        drain(false);
        return true;
    }

    private void drain(boolean eos) {
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        int spins = 0;
        while (spins++ < 24) {
            int out = codec.dequeueOutputBuffer(info, eos ? 80_000 : 0);
            if (out == MediaCodec.INFO_TRY_AGAIN_LATER) {
                if (!eos) break;
                continue;
            }
            if (out == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                if (!muxerStarted) {
                    track = muxer.addTrack(codec.getOutputFormat());
                    muxer.start();
                    muxerStarted = true;
                }
                continue;
            }
            if (out < 0) continue;
            ByteBuffer buffer = codec.getOutputBuffer(out);
            if (buffer != null && info.size > 0 && muxerStarted && (info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0) {
                buffer.position(info.offset);
                buffer.limit(info.offset + info.size);
                muxer.writeSampleData(track, buffer, info);
                probe.mux = true;
                probe.muxFrames++;
            }
            codec.releaseOutputBuffer(out, false);
            if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break;
        }
    }

    private Exception shutdownCodec(boolean finish) {
        Exception error = null;
        try {
            if (muxer != null) {
                if (muxerStarted) muxer.stop();
                muxer.release();
            }
        } catch (Exception e) {
            error = e;
        }
        muxer = null;
        muxerStarted = false;
        try {
            if (codec != null) {
                codec.stop();
                codec.release();
            }
        } catch (Exception e) {
            if (error == null) error = e;
        }
        codec = null;
        return finish ? error : null;
    }

    private static void configureEncoder(MediaCodec codec, RecordProbe probe) throws Exception {
        int[] colors = new int[] {
            MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420SemiPlanar,
            MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible,
            MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Planar
        };
        Exception last = null;
        for (int color : colors) {
            try {
                MediaFormat format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, WIDTH, HEIGHT);
                format.setInteger(MediaFormat.KEY_COLOR_FORMAT, color);
                format.setInteger(MediaFormat.KEY_BIT_RATE, BITRATE);
                format.setInteger(MediaFormat.KEY_FRAME_RATE, FPS);
                format.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1);
                try {
                    format.setInteger(MediaFormat.KEY_BITRATE_MODE, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_VBR);
                } catch (Throwable ignored) {
                    /* Older OEM builds. */
                }
                codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
                probe.color = String.valueOf(color);
                return;
            } catch (Exception e) {
                last = e;
                try { codec.reset(); } catch (Exception ignored) { /* try next color */ }
            }
        }
        throw last == null ? new IllegalStateException("No H.264 encoder") : last;
    }

    private static void nv21ToNv12(byte[] nv21, byte[] nv12, int width, int height) {
        int ySize = width * height;
        System.arraycopy(nv21, 0, nv12, 0, ySize);
        for (int i = ySize; i < ySize * 3 / 2 - 1; i += 2) {
            nv12[i] = nv21[i + 1];
            nv12[i + 1] = nv21[i];
        }
    }

    private static void argbToNv12(int[] argb, byte[] out, int width, int height) {
        int yIndex = 0;
        int uvIndex = width * height;
        for (int row = 0; row < height; row++) {
            for (int col = 0; col < width; col++) {
                int c = argb[row * width + col];
                int r = (c >> 16) & 255;
                int g = (c >> 8) & 255;
                int b = c & 255;
                out[yIndex++] = (byte) ((77 * r + 150 * g + 29 * b) >> 8);
                if ((row & 1) == 0 && (col & 1) == 0) {
                    int u = ((-43 * r - 85 * g + 128 * b) >> 8) + 128;
                    int v = ((128 * r - 107 * g - 21 * b) >> 8) + 128;
                    if (u < 0) u = 0; else if (u > 255) u = 255;
                    if (v < 0) v = 0; else if (v > 255) v = 255;
                    out[uvIndex++] = (byte) u;
                    out[uvIndex++] = (byte) v;
                }
            }
        }
    }

    static byte[] readFile(File file) throws Exception {
        FileInputStream in = new FileInputStream(file);
        ByteArrayOutputStream out = new ByteArrayOutputStream((int) Math.max(1024, file.length()));
        byte[] buf = new byte[16 * 1024];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        in.close();
        return out.toByteArray();
    }
}

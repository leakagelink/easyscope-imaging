package com.easyscope.app;

import android.graphics.ImageFormat;
import android.graphics.Rect;
import android.graphics.YuvImage;
import android.hardware.usb.UsbConstants;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbEndpoint;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbManager;
import android.os.Process;
import android.os.SystemClock;
import android.util.Log;
import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * UseePlus 0x2CE3:0x3828. ColorOS blocks Java class controlTransfer, so START/INFO
 * go through USBDEVFS ioctl on the UsbManager file descriptor, the same path the
 * vendor app uses.
 *
 * One instance is one preview: start() once, stop() once. While it is active nothing else may open
 * the camera, because every open stops the picture for about a second.
 */
final class UseePlusCamera {
    interface Listener {
        void onJpeg(byte[] jpeg);
        void onNv21(byte[] nv21, int width, int height);
        void onStatus(String message);
        void onFailed(String message);
        void onShutter();
    }

    private static final String TAG = "EasyScopeUseePlus";
    private static final int WIDTH = 640;
    private static final int HEIGHT = 480;
    private static final int FRAME_BYTES = WIDTH * HEIGHT * 2;
    private static final byte[] START_PAYLOAD = repeat((byte) 0x30, 64);
    private static final byte[] INIT_BULK = new byte[] {(byte) 0xFF, 0x55, (byte) 0xFF, 0x55, (byte) 0xEE, 0x10};
    private static final byte[] START_BULK = new byte[] {(byte) 0xBB, (byte) 0xAA, 0x05, 0x00, 0x00};
    private static final int QUICK_MS = 180;
    private static final int READ_MS = 80;
    private static final int READ_BYTES = 1024;
    /** No first packet within this time: this open failed. */
    private static final int COLD_MS = 2600;
    /** A running stream went quiet: reopen the camera. */
    private static final int SILENT_MS = 1500;
    /** Packets arrive but no picture can be built from them: reopen the camera. */
    private static final int NO_PICTURE_MS = 3000;
    private static final int COLD_TRIES = 2;
    private static final int BACKOFF_MIN_MS = 300;
    private static final int BACKOFF_MAX_MS = 2400;
    private static final int ENODEV = -19;
    private static final int ETIMEDOUT = -110;
    private static volatile int lastVideoEp = 0x81;
    /** Held from open to close, so a new reader waits until the old one has let go of the camera. */
    private static final Object USB_LOCK = new Object();

    private final UsbManager usbManager;
    private final Listener listener;
    private volatile UsbDevice device;
    private volatile boolean stopped;
    private volatile boolean finished;
    private volatile boolean streaming;
    private volatile RecordProbe probe;
    private UsbDeviceConnection connection;
    private int fd = -1;
    private String status = "";
    private boolean everStreamed;
    private long lastPictureAt;
    private final List<UsbInterface> claimed = new ArrayList<>();
    private final HardwareShutter hidShutter = new HardwareShutter();
    private volatile long lastShutterAt;
    private long lastPreviewJpegAt;

    UseePlusCamera(UsbManager usbManager, Listener listener) {
        this.usbManager = usbManager;
        this.listener = listener;
    }

    static boolean matches(UsbDevice device) {
        if (device == null) return false;
        int vid = device.getVendorId();
        int pid = device.getProductId();
        if ((vid == 0x2CE3 && pid == 0x3828) || (vid == 0x0329 && pid == 0x2022) || (vid == 0x3301 && pid == 0x2001)) {
            return true;
        }
        for (int i = 0; i < device.getInterfaceCount(); i++) {
            UsbInterface iface = device.getInterface(i);
            if (iface.getInterfaceClass() == UsbConstants.USB_CLASS_VENDOR_SPEC && iface.getInterfaceSubclass() == 0xF0) {
                return true;
            }
        }
        return false;
    }

    static boolean isAttached(UsbManager manager, UsbDevice device) {
        if (manager == null || device == null) return false;
        UsbDevice now = manager.getDeviceList().get(device.getDeviceName());
        return now != null && now.getDeviceId() == device.getDeviceId();
    }

    void setProbe(RecordProbe next) {
        probe = next;
    }

    /** Video packets are arriving. */
    boolean isRunning() {
        return streaming && !stopped;
    }

    /** Opening, streaming or recovering this device. Opening it again would only interrupt it. */
    boolean isActiveFor(UsbDevice other) {
        UsbDevice mine = device;
        return mine != null && other != null && !stopped && !finished
            && mine.getDeviceId() == other.getDeviceId()
            && mine.getDeviceName().equals(other.getDeviceName());
    }

    void start(UsbDevice next) {
        if (device != null) return;
        device = next;
        Thread reader = new Thread(this::run, "EasyScopeUseePlus");
        reader.setPriority(Thread.MAX_PRIORITY);
        reader.start();
    }

    void stop() {
        stopped = true;
        hidShutter.stop();
    }

    private void run() {
        Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_DISPLAY);
        String failure;
        synchronized (USB_LOCK) {
            try {
                failure = streamUntilStopped();
            } catch (Throwable error) {
                Log.e(TAG, "reader crashed", error);
                failure = "USB reader: " + error;
            } finally {
                closeLocked();
            }
            finished = true;
        }
        if (failure != null && !stopped) listener.onFailed(failure);
    }

    private String streamUntilStopped() {
        if (device == null || usbManager == null) return "USB camera missing";
        int coldTries = 0;
        int backoff = BACKOFF_MIN_MS;
        while (!stopped) {
            long openedAt = SystemClock.elapsedRealtime();
            RecordProbe counter = probe;
            if (counter != null) counter.opens++;
            String why = open() ? readStream() : "USB openDevice returned null";
            closeLocked();
            if (stopped) return null;
            if (!isAttached(usbManager, device)) return "USB camera disconnected";
            if (!everStreamed && ++coldTries >= COLD_TRIES) return "No video. " + why + " " + status;
            if (SystemClock.elapsedRealtime() - openedAt > 10_000) backoff = BACKOFF_MIN_MS;
            Log.w(TAG, "reopening camera: " + why);
            listener.onStatus("UseePlus reopening: " + why);
            pause(backoff);
            backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
        }
        return null;
    }

    private boolean open() {
        connection = usbManager.openDevice(device);
        if (connection == null) return false;
        fd = connection.getFileDescriptor();
        claimAll(device);
        if (NativeUsb.loaded) {
            for (int i = 0; i < device.getInterfaceCount(); i++) {
                NativeUsb.claim(fd, device.getInterface(i).getId());
            }
            NativeUsb.setAlt(fd, 1, 1);
        }
        hidShutter.start(connection, HardwareShutter.shutterEndpoints(device), this::fireShutter);

        byte[] info = new byte[512];
        int infoLen = nativeOrJavaControl(0xA0, 0x00, 0x0005, 0, info, QUICK_MS);
        int started = nativeOrJavaControl(0x20, 0x01, 0x0005, 0, START_PAYLOAD, QUICK_MS);
        writeBulk(0x02, INIT_BULK);
        writeBulk(0x01, START_BULK);
        status = "native=" + NativeUsb.loaded + " fd=" + fd + " info=" + infoLen + " start=" + started
            + " " + ascii(info, Math.max(0, infoLen)) + " " + endpointDump(device);
        listener.onStatus("UseePlus " + status);
        return true;
    }

    /** Reads until stop() or until the stream is dead. Returns why it ended. */
    private String readStream() {
        UppAssembler assembler = new UppAssembler(new UppAssembler.Sink() {
            @Override
            public void onFrame(byte[] jpeg) {
                lastPictureAt = SystemClock.elapsedRealtime();
                RecordProbe counter = probe;
                if (counter != null) counter.usbJpeg++;
                listener.onJpeg(jpeg);
            }

            @Override
            public void onButton() {
                RecordProbe counter = probe;
                if (counter != null) counter.shutter++;
                fireShutter();
            }
        });
        byte[] chunk = new byte[READ_BYTES];
        byte[] yuyv = null;
        byte[] nv21 = null;
        int yuyvFill = 0;
        int dropped = 0;
        int seen = 0;
        int step = 0;
        boolean upp = false;
        int ep = lastVideoEp;
        long lastDataAt = SystemClock.elapsedRealtime();
        while (!stopped) {
            int got = readBulk(ep, chunk, chunk.length);
            long now = SystemClock.elapsedRealtime();
            RecordProbe counter = probe;
            if (counter != null) counter.usb(got);

            if (got <= 0) {
                if (got == ENODEV) return "device gone";
                long quiet = now - lastDataAt;
                if (streaming) {
                    if (quiet >= SILENT_MS) return "silent " + quiet + "ms lastRead=" + got;
                } else {
                    if (quiet >= COLD_MS) return "no packets lastRead=" + got;
                    if (step < 3 && quiet >= (step + 1) * 600L) {
                        step++;
                        // Ask again on the same endpoint first, then try the other one once.
                        if (step >= 2) ep = ep == 0x81 ? 0x82 : 0x81;
                        writeBulk(0x01, START_BULK);
                    }
                }
                // Hard errors return at once. Without a pause this loop would spin.
                if (got < 0 && got != ETIMEDOUT) pause(10);
                continue;
            }

            lastDataAt = now;
            if (!streaming) {
                streaming = true;
                everStreamed = true;
                lastVideoEp = ep;
                lastPictureAt = now;
            }
            if (seen < 3) {
                listener.onStatus("UseePlus read=" + got + " head=" + hexHead(chunk, got) + " " + status);
                seen++;
            }

            if (upp || UppAssembler.accepts(chunk, got)) {
                upp = true;
                assembler.feed(chunk, got);
                if (assembler.dropped() != dropped) {
                    if (counter != null) counter.drops += assembler.dropped() - dropped;
                    dropped = assembler.dropped();
                }
                if (now - lastPictureAt >= NO_PICTURE_MS) return "packets but no picture";
                continue;
            }

            if (got < 64 && (chunk[0] & 0xFF) == 0xDD) {
                fireShutter();
                continue;
            }
            if (yuyv == null) {
                yuyv = new byte[FRAME_BYTES];
                nv21 = new byte[WIDTH * HEIGHT * 3 / 2];
            }
            int copy = Math.min(got, FRAME_BYTES - yuyvFill);
            System.arraycopy(chunk, 0, yuyv, yuyvFill, copy);
            yuyvFill += copy;
            if (yuyvFill >= FRAME_BYTES) {
                yuyvFill = 0;
                emitYuyv(yuyv, nv21);
            }
        }
        return "stopped";
    }

    private static void pause(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
    }

    private void emitYuyv(byte[] frame, byte[] nv21) {
        boolean uyvy = ySmooth(frame, 1) > ySmooth(frame, 0) + 4;
        if (uyvy) uyvyToNv21(frame, nv21, WIDTH, HEIGHT);
        else yuyvToNv21(frame, nv21, WIDTH, HEIGHT);
        RecordProbe counter = probe;
        if (counter != null) counter.usbNv21++;
        listener.onNv21(nv21, WIDTH, HEIGHT);
        long now = SystemClock.elapsedRealtime();
        if (now - lastPreviewJpegAt < 200) return;
        lastPreviewJpegAt = now;
        ByteArrayOutputStream jpegOut = new ByteArrayOutputStream(48 * 1024);
        YuvImage yuv = new YuvImage(nv21, ImageFormat.NV21, WIDTH, HEIGHT, null);
        if (yuv.compressToJpeg(new Rect(0, 0, WIDTH, HEIGHT), 55, jpegOut)) {
            listener.onJpeg(jpegOut.toByteArray());
        }
    }

    private static String hexHead(byte[] data, int length) {
        StringBuilder out = new StringBuilder();
        int n = Math.min(12, length);
        for (int i = 0; i < n; i++) {
            if (i > 0) out.append(' ');
            out.append(String.format("%02x", data[i] & 0xFF));
        }
        return out.toString();
    }

    private static int ySmooth(byte[] frame, int yOffset) {
        int score = 0;
        int prev = frame[yOffset] & 0xFF;
        for (int i = yOffset + 16; i < Math.min(frame.length, 4096); i += 16) {
            int y = frame[i] & 0xFF;
            score += 32 - Math.min(32, Math.abs(y - prev));
            prev = y;
        }
        return score;
    }

    private int nativeOrJavaControl(int type, int request, int value, int index, byte[] data, int timeout) {
        if (NativeUsb.loaded && fd >= 0) {
            return NativeUsb.control(fd, type, request, value, index, data, timeout);
        }
        if (connection == null) return -1;
        return connection.controlTransfer(type, request, value, index, data, data == null ? 0 : data.length, timeout);
    }

    private int readBulk(int endpoint, byte[] buffer, int length) {
        if (NativeUsb.loaded && fd >= 0) {
            return NativeUsb.bulk(fd, endpoint, buffer, 0, length, READ_MS);
        }
        UsbEndpoint usbEp = findAddressByNumber(endpoint);
        if (connection != null && usbEp != null) {
            return connection.bulkTransfer(usbEp, buffer, length, READ_MS);
        }
        return -1;
    }

    private int writeBulk(int endpoint, byte[] data) {
        if (NativeUsb.loaded && fd >= 0) {
            int n = NativeUsb.bulk(fd, endpoint, data, 0, data.length, QUICK_MS);
            if (n >= 0) return n;
        }
        UsbEndpoint usbEp = findAddressByNumber(endpoint);
        if (connection != null && usbEp != null) {
            return connection.bulkTransfer(usbEp, data, data.length, QUICK_MS);
        }
        return -1;
    }

    private UsbEndpoint findAddressByNumber(int address) {
        return lastDeviceEndpoints == null ? null : lastDeviceEndpoints[address & 0xFF];
    }

    private UsbEndpoint[] lastDeviceEndpoints;

    private void fireShutter() {
        long now = SystemClock.elapsedRealtime();
        if (now - lastShutterAt < 600) return;
        lastShutterAt = now;
        listener.onShutter();
    }

    private void claimAll(UsbDevice device) {
        lastDeviceEndpoints = new UsbEndpoint[256];
        for (int i = 0; i < device.getInterfaceCount(); i++) {
            UsbInterface iface = device.getInterface(i);
            for (int e = 0; e < iface.getEndpointCount(); e++) {
                UsbEndpoint endpoint = iface.getEndpoint(e);
                lastDeviceEndpoints[endpoint.getAddress() & 0xFF] = endpoint;
            }
            try {
                if (connection.claimInterface(iface, true)) claimed.add(iface);
            } catch (Exception error) {
                Log.w(TAG, "claim failed", error);
            }
            if (iface.getId() == 1 && iface.getAlternateSetting() == 1) {
                try {
                    connection.setInterface(iface);
                } catch (Exception error) {
                    Log.w(TAG, "setInterface alt1", error);
                }
            }
        }
    }

    private void closeLocked() {
        streaming = false;
        hidShutter.stopAndWait(300);
        if (connection != null) {
            for (UsbInterface iface : claimed) {
                try {
                    connection.releaseInterface(iface);
                } catch (Exception ignored) {
                    /* Already released. */
                }
            }
            try {
                connection.close();
            } catch (Exception ignored) {
                /* Already closed. */
            }
        }
        claimed.clear();
        connection = null;
        fd = -1;
        lastDeviceEndpoints = null;
    }

    static String endpointDump(UsbDevice device) {
        StringBuilder out = new StringBuilder();
        for (int i = 0; i < device.getInterfaceCount(); i++) {
            UsbInterface iface = device.getInterface(i);
            out.append("i").append(iface.getId()).append("a").append(iface.getAlternateSetting()).append("p").append(iface.getInterfaceProtocol());
            for (int e = 0; e < iface.getEndpointCount(); e++) {
                out.append(" e").append(Integer.toHexString(iface.getEndpoint(e).getAddress()));
            }
            out.append(";");
        }
        return out.toString();
    }

    private static String ascii(byte[] data, int length) {
        if (data == null || length <= 0) return "";
        StringBuilder text = new StringBuilder();
        int limit = Math.min(length, 60);
        for (int i = 0; i < limit; i++) {
            char ch = (char) (data[i] & 0xFF);
            if (ch >= 32 && ch < 127) text.append(ch);
            else if (ch == 0) text.append(' ');
        }
        return text.toString().trim();
    }

    private static byte[] repeat(byte value, int count) {
        byte[] data = new byte[count];
        for (int i = 0; i < count; i++) data[i] = value;
        return data;
    }

    private static void uyvyToNv21(byte[] uyvy, byte[] nv21, int width, int height) {
        int yIndex = 0;
        int uvIndex = width * height;
        int src = 0;
        for (int row = 0; row < height; row++) {
            for (int col = 0; col < width; col += 2) {
                nv21[yIndex++] = uyvy[src + 1];
                nv21[yIndex++] = uyvy[src + 3];
                if ((row & 1) == 0) {
                    nv21[uvIndex++] = uyvy[src + 2];
                    nv21[uvIndex++] = uyvy[src];
                }
                src += 4;
            }
        }
    }

    private static void yuyvToNv21(byte[] yuyv, byte[] nv21, int width, int height) {
        int yIndex = 0;
        int uvIndex = width * height;
        int src = 0;
        for (int row = 0; row < height; row++) {
            for (int col = 0; col < width; col += 2) {
                nv21[yIndex++] = yuyv[src];
                nv21[yIndex++] = yuyv[src + 2];
                if ((row & 1) == 0) {
                    nv21[uvIndex++] = yuyv[src + 3];
                    nv21[uvIndex++] = yuyv[src + 1];
                }
                src += 4;
            }
        }
    }
}

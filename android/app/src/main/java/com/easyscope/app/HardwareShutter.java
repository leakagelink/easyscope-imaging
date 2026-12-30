package com.easyscope.app;

import android.hardware.usb.UsbConstants;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbEndpoint;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbRequest;
import android.os.Build;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

/** Watches the inline cable button over USB interrupt / short bulk IN. */
final class HardwareShutter {
    private final AtomicBoolean running = new AtomicBoolean(false);
    private volatile Thread watcher;

    static List<UsbEndpoint> shutterEndpoints(UsbDevice device) {
        List<UsbEndpoint> out = new ArrayList<>();
        if (device == null) return out;
        for (int i = 0; i < device.getInterfaceCount(); i++) {
            UsbInterface iface = device.getInterface(i);
            for (int e = 0; e < iface.getEndpointCount(); e++) {
                UsbEndpoint ep = iface.getEndpoint(e);
                if (ep.getDirection() != UsbConstants.USB_DIR_IN) continue;
                int addr = ep.getAddress() & 0xFF;
                if (addr == 0x81 || addr == 0x82) continue;
                boolean interrupt = ep.getType() == UsbConstants.USB_ENDPOINT_XFER_INT;
                boolean shortBulk = ep.getType() == UsbConstants.USB_ENDPOINT_XFER_BULK && ep.getMaxPacketSize() <= 64;
                if (interrupt || shortBulk) out.add(ep);
            }
        }
        return out;
    }

    void start(UsbDeviceConnection connection, List<UsbEndpoint> endpoints, Runnable onPress) {
        stop();
        if (connection == null || endpoints == null || endpoints.isEmpty() || onPress == null) return;
        running.set(true);
        List<UsbEndpoint> copy = new ArrayList<>(endpoints);
        Thread next = new Thread(() -> loop(connection, copy, onPress), "EasyScopeHid");
        next.setDaemon(true);
        watcher = next;
        next.start();
    }

    void stop() {
        running.set(false);
    }

    /** Call before closing the USB connection the watcher reads from. */
    void stopAndWait(long ms) {
        stop();
        Thread old = watcher;
        watcher = null;
        if (old == null || old == Thread.currentThread()) return;
        try {
            old.join(ms);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
    }

    private void loop(UsbDeviceConnection connection, List<UsbEndpoint> endpoints, Runnable onPress) {
        byte[] last = null;
        int lastN = 0;
        while (running.get()) {
            boolean any = false;
            for (UsbEndpoint ep : endpoints) {
                if (!running.get()) return;
                byte[] buf = new byte[Math.max(8, ep.getMaxPacketSize())];
                int n = readOnce(connection, ep, buf);
                if (n <= 0) continue;
                any = true;
                boolean changed = last == null || lastN != n || !same(buf, last, n);
                if (changed && last != null) onPress.run();
                last = java.util.Arrays.copyOf(buf, n);
                lastN = n;
            }
            if (!any) {
                try {
                    Thread.sleep(20);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                    return;
                }
            }
        }
    }

    private static int readOnce(UsbDeviceConnection connection, UsbEndpoint ep, byte[] buf) {
        UsbRequest request = new UsbRequest();
        try {
            if (request.initialize(connection, ep)) {
                ByteBuffer buffer = ByteBuffer.allocate(buf.length);
                boolean queued = Build.VERSION.SDK_INT >= 26
                    ? request.queue(buffer)
                    : request.queue(buffer, buf.length);
                if (queued) {
                    UsbRequest done = Build.VERSION.SDK_INT >= 26
                        ? connection.requestWait(80)
                        : connection.requestWait();
                    if (done != null) {
                        buffer.flip();
                        int n = Math.min(buffer.remaining(), buf.length);
                        if (n > 0) buffer.get(buf, 0, n);
                        return n;
                    }
                }
            }
        } catch (Exception ignored) {
            /* Fall through to bulkTransfer. */
        } finally {
            try { request.close(); } catch (Exception ignored) { /* ignore */ }
        }
        try {
            return connection.bulkTransfer(ep, buf, buf.length, 80);
        } catch (Exception ignored) {
            return -1;
        }
    }

    private static boolean same(byte[] a, byte[] b, int n) {
        if (a == null || b == null || a.length < n || b.length < n) return false;
        for (int i = 0; i < n; i++) if (a[i] != b[i]) return false;
        return true;
    }
}

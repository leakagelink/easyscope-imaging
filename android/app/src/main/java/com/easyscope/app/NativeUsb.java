package com.easyscope.app;

final class NativeUsb {
    static final boolean loaded;

    static {
        boolean ok = false;
        try {
            System.loadLibrary("easyscope_usb");
            ok = true;
        } catch (UnsatisfiedLinkError ignored) {
            /* Java USB path still runs. */
        }
        loaded = ok;
    }

    private NativeUsb() {}

    static native int control(int fd, int requestType, int request, int value, int index, byte[] buffer, int timeoutMs);

    static native int bulk(int fd, int endpoint, byte[] buffer, int offset, int length, int timeoutMs);

    static native int claim(int fd, int iface);

    static native int setAlt(int fd, int iface, int alt);

    static native void rgb565ToNv12(byte[] rgb565, byte[] nv12, int width, int height);
}

package com.easyscope.app;

/**
 * Rebuilds JPEG pictures from UseePlus USB packets. No Android classes, so it is unit tested on the PC.
 *
 * Packet: AA BB, cid, length (LE, excludes the first 5 bytes), frame id, camera, flags, 4 sensor bytes, JPEG data.
 * A picture ends at its JPEG end marker. A new start marker before that means the old picture was cut short.
 */
final class UppAssembler {
    interface Sink {
        void onFrame(byte[] jpeg);
        void onButton();
    }

    static final int HEADER = 12;
    static final int MAX_FRAME = 256 * 1024;
    private static final int MIN_FRAME = 800;

    private final Sink sink;
    private final byte[] acc = new byte[MAX_FRAME];
    private int fill;
    /** First index not yet checked for an end marker. */
    private int scanned;
    private boolean inFrame;
    private boolean buttonDown;
    private int lastFid = -1;
    private int dropped;

    UppAssembler(Sink sink) {
        this.sink = sink;
    }

    /** Pictures thrown away because their data was incomplete or too big. */
    int dropped() {
        return dropped;
    }

    static boolean accepts(byte[] data, int length) {
        return length >= 2 && (isMagic(data, 0) || isMarker(data, 0, 0xD8));
    }

    static boolean isMagic(byte[] data, int i) {
        int a = data[i] & 0xFF;
        int b = data[i + 1] & 0xFF;
        return (a == 0xAA && b == 0xBB) || (a == 0xBB && b == 0xAA);
    }

    void feed(byte[] data, int length) {
        int pos = 0;
        while (pos < length) {
            if (!isHeader(data, pos, length)) {
                payload(data, pos, length, false);
                return;
            }
            int end = packetEnd(data, pos, length);
            boolean pressed = (data[pos + 7] & 0x02) != 0;
            if (pressed && !buttonDown) sink.onButton();
            buttonDown = pressed;
            int fid = data[pos + 5] & 0xFF;
            boolean newFid = lastFid >= 0 && fid != lastFid;
            lastFid = fid;
            payload(data, pos + HEADER, end, newFid);
            pos = end;
        }
    }

    private void payload(byte[] data, int from, int to, boolean newFid) {
        if (from >= to) return;
        if (inFrame) {
            boolean startsPicture = from + 1 < to && isMarker(data, from, 0xD8);
            if (startsPicture || (newFid && indexOfMarker(data, from, to, 0xD8) >= 0)) {
                dropped++;
                clear();
            }
        }
        int size = to - from;
        if (fill + size > acc.length) {
            if (inFrame) dropped++;
            clear();
        }
        System.arraycopy(data, from, acc, fill, size);
        fill += size;
        drain();
    }

    private void drain() {
        while (true) {
            if (!inFrame) {
                int soi = indexOfMarker(acc, 0, fill, 0xD8);
                if (soi < 0) {
                    // Keep a trailing FF: the marker can be split across two packets.
                    boolean half = fill > 0 && (acc[fill - 1] & 0xFF) == 0xFF;
                    fill = half ? 1 : 0;
                    if (half) acc[0] = (byte) 0xFF;
                    return;
                }
                shift(soi);
                inFrame = true;
                scanned = 2;
            }
            int eoi = indexOfMarker(acc, scanned, fill, 0xD9);
            if (eoi < 0) {
                scanned = Math.max(2, fill - 1);
                return;
            }
            int end = eoi + 2;
            if (end >= MIN_FRAME) {
                byte[] jpeg = new byte[end];
                System.arraycopy(acc, 0, jpeg, 0, end);
                sink.onFrame(jpeg);
            } else {
                dropped++;
            }
            shift(end);
            inFrame = false;
            scanned = 0;
        }
    }

    private void shift(int count) {
        if (count <= 0) return;
        System.arraycopy(acc, count, acc, 0, fill - count);
        fill -= count;
    }

    private void clear() {
        fill = 0;
        scanned = 0;
        inFrame = false;
    }

    private static int packetEnd(byte[] data, int pos, int length) {
        int end = pos + 5 + declared(data, pos);
        if (end == length || (end < length && isHeader(data, end, length))) return end;
        for (int i = pos + HEADER; i + HEADER <= length; i++) {
            int cid = data[i + 2] & 0xFF;
            if ((cid == 7 || cid == 11) && isHeader(data, i, length)) return i;
        }
        return length;
    }

    private static boolean isHeader(byte[] data, int pos, int length) {
        if (pos + HEADER > length || !isMagic(data, pos)) return false;
        int size = declared(data, pos);
        return size >= 7 && size <= 2048;
    }

    private static int declared(byte[] data, int pos) {
        return (data[pos + 3] & 0xFF) | ((data[pos + 4] & 0xFF) << 8);
    }

    private static int indexOfMarker(byte[] data, int from, int to, int marker) {
        for (int i = from; i + 1 < to; i++) if (isMarker(data, i, marker)) return i;
        return -1;
    }

    private static boolean isMarker(byte[] data, int i, int marker) {
        return (data[i] & 0xFF) == 0xFF && (data[i + 1] & 0xFF) == marker;
    }
}

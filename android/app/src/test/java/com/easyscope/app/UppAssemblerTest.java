package com.easyscope.app;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Random;
import org.junit.Test;

public class UppAssemblerTest {
    private static final int PAYLOAD = 932;

    private final List<byte[]> frames = new ArrayList<>();
    private int buttons;
    private final UppAssembler assembler = new UppAssembler(new UppAssembler.Sink() {
        @Override public void onFrame(byte[] jpeg) { frames.add(jpeg); }
        @Override public void onButton() { buttons++; }
    });

    /** JPEG-shaped bytes: FF never appears in the body except stuffed as FF 00. */
    private static byte[] jpeg(int size, long seed) {
        byte[] out = new byte[size];
        new Random(seed).nextBytes(out);
        for (int i = 2; i < size - 2; i++) {
            if ((out[i] & 0xFF) == 0xFF) {
                if (i + 1 < size - 2) out[++i] = 0;
                else out[i] = 1;
            }
        }
        out[0] = (byte) 0xFF;
        out[1] = (byte) 0xD8;
        out[size - 2] = (byte) 0xFF;
        out[size - 1] = (byte) 0xD9;
        return out;
    }

    private static byte[] packet(int fid, int flags, byte[] src, int from, int size) {
        byte[] out = new byte[12 + size];
        int len = 7 + size;
        out[0] = (byte) 0xAA;
        out[1] = (byte) 0xBB;
        out[2] = 7;
        out[3] = (byte) len;
        out[4] = (byte) (len >> 8);
        out[5] = (byte) fid;
        out[7] = (byte) flags;
        System.arraycopy(src, from, out, 12, size);
        return out;
    }

    private static List<byte[]> packets(int fid, byte[] jpeg) {
        List<byte[]> out = new ArrayList<>();
        for (int at = 0; at < jpeg.length; at += PAYLOAD) {
            out.add(packet(fid, 0, jpeg, at, Math.min(PAYLOAD, jpeg.length - at)));
        }
        return out;
    }

    /** The app reuses one read buffer, so stale bytes sit after the valid length. */
    private final byte[] chunk = new byte[8192];

    private void read(byte[] data) {
        System.arraycopy(data, 0, chunk, 0, data.length);
        assembler.feed(chunk, data.length);
    }

    @Test
    public void keepsEveryFrameIncludingLargeOnes() {
        int[] sizes = {9000, 24000, 24577, 30000, 41000, 60000, 95000, 180000};
        List<byte[]> sent = new ArrayList<>();
        for (int i = 0; i < 400; i++) {
            byte[] jpeg = jpeg(sizes[i % sizes.length] + i, i);
            sent.add(jpeg);
            for (byte[] p : packets(i & 0xFF, jpeg)) read(p);
        }
        assertEquals(sent.size(), frames.size());
        for (int i = 0; i < sent.size(); i++) assertArrayEquals("frame " + i, sent.get(i), frames.get(i));
        assertEquals(0, assembler.dropped());
        assertEquals(0, buttons);
    }

    @Test
    public void markersSplitAcrossPackets() {
        // One byte of the end marker lands in the last packet.
        byte[] a = jpeg(PAYLOAD * 5 + 1, 1);
        byte[] b = jpeg(5000, 2);
        for (byte[] p : packets(1, a)) read(p);
        // Start marker split over two packets.
        read(packet(2, 0, b, 0, 1));
        for (int at = 1; at < b.length; at += PAYLOAD) {
            read(packet(2, 0, b, at, Math.min(PAYLOAD, b.length - at)));
        }
        assertEquals(2, frames.size());
        assertArrayEquals(a, frames.get(0));
        assertArrayEquals(b, frames.get(1));
    }

    @Test
    public void twoPacketsInOneRead() throws Exception {
        byte[] a = jpeg(7000, 3);
        byte[] b = jpeg(8000, 4);
        List<byte[]> all = packets(1, a);
        all.addAll(packets(2, b));
        for (int i = 0; i < all.size(); i += 2) {
            ByteArrayOutputStream joined = new ByteArrayOutputStream();
            joined.write(all.get(i));
            if (i + 1 < all.size()) joined.write(all.get(i + 1));
            read(joined.toByteArray());
        }
        assertEquals(2, frames.size());
        assertArrayEquals(a, frames.get(0));
        assertArrayEquals(b, frames.get(1));
    }

    @Test
    public void cutFrameIsDroppedAndNextOneSurvives() {
        byte[] cut = jpeg(30000, 5);
        byte[] next = jpeg(26000, 6);
        List<byte[]> p = packets(1, cut);
        for (int i = 0; i < 10; i++) read(p.get(i));
        for (byte[] q : packets(2, next)) read(q);
        assertEquals(1, frames.size());
        assertArrayEquals(next, frames.get(0));
        assertEquals(1, assembler.dropped());
    }

    @Test
    public void joiningMidFrameWaitsForTheNextStart() {
        List<byte[]> p = packets(1, jpeg(20000, 7));
        for (int i = 6; i < p.size(); i++) read(p.get(i));
        byte[] next = jpeg(20000, 8);
        for (byte[] q : packets(2, next)) read(q);
        assertEquals(1, frames.size());
        assertArrayEquals(next, frames.get(0));
    }

    @Test
    public void endlessFrameDoesNotBlockTheStream() {
        byte[] junk = jpeg(UppAssembler.MAX_FRAME + 50000, 9);
        for (byte[] p : packets(1, junk)) read(p);
        byte[] next = jpeg(15000, 10);
        for (byte[] q : packets(2, next)) read(q);
        assertArrayEquals(next, frames.get(frames.size() - 1));
        assertEquals(1, assembler.dropped());
    }

    @Test
    public void buttonFiresOncePerPress() {
        byte[] a = jpeg(6000, 11);
        for (int round = 0; round < 2; round++) {
            for (int i = 0; i < 4; i++) read(packet(1, 0x02, a, i * 900, 900));
            read(packet(1, 0, a, 3600, 900));
        }
        assertEquals(2, buttons);
    }
}

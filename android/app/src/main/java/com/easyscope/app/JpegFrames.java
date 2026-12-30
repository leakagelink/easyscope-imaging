package com.easyscope.app;

final class JpegFrames {
    static boolean hasSoi(byte[] data, int length) {
        return data != null && length >= 2 && (data[0] & 0xFF) == 0xFF && (data[1] & 0xFF) == 0xD8;
    }

    static int findEoi(byte[] data, int length) {
        if (data == null || length < 4) return -1;
        for (int i = length - 2; i >= 2; i--) {
            if ((data[i] & 0xFF) == 0xFF && (data[i + 1] & 0xFF) == 0xD9) return i + 2;
        }
        return -1;
    }

    static boolean complete(byte[] jpeg) {
        if (jpeg == null || jpeg.length < 800 || !hasSoi(jpeg, jpeg.length)) return false;
        if (findEoi(jpeg, jpeg.length) < 0) return false;
        int[] size = sofSize(jpeg);
        if (size == null) return jpeg.length > 2500;
        int width = size[0];
        int height = size[1];
        if (width < 160 || height < 160) return false;
        return height * 3 >= width;
    }

    static int[] sofSize(byte[] jpeg) {
        int i = 2;
        while (i + 9 < jpeg.length) {
            if ((jpeg[i] & 0xFF) != 0xFF) {
                i++;
                continue;
            }
            int marker = jpeg[i + 1] & 0xFF;
            if (marker == 0xD8 || marker == 0xD9 || marker == 0x01 || (marker >= 0xD0 && marker <= 0xD7)) {
                i += 2;
                continue;
            }
            if (i + 3 >= jpeg.length) break;
            int len = ((jpeg[i + 2] & 0xFF) << 8) | (jpeg[i + 3] & 0xFF);
            if (marker >= 0xC0 && marker <= 0xC3) {
                if (i + 8 >= jpeg.length) return null;
                int height = ((jpeg[i + 5] & 0xFF) << 8) | (jpeg[i + 6] & 0xFF);
                int width = ((jpeg[i + 7] & 0xFF) << 8) | (jpeg[i + 8] & 0xFF);
                return new int[] { width, height };
            }
            if (len < 2) break;
            i += 2 + len;
        }
        return null;
    }
}

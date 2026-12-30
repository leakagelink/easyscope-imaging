#include <errno.h>
#include <linux/usbdevice_fs.h>
#include <jni.h>
#include <stdint.h>
#include <string.h>
#include <sys/ioctl.h>
#include <unistd.h>
#include <android/log.h>

#define TAG "EasyScopeUsb"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, TAG, __VA_ARGS__)

static jint ioctl_or_errno(int result) {
    if (result >= 0) return result;
    return errno ? -errno : -1;
}

JNIEXPORT jint JNICALL
Java_com_easyscope_app_NativeUsb_control(JNIEnv *env, jclass cls, jint fd, jint requestType,
                                         jint request, jint value, jint index, jbyteArray buffer,
                                         jint timeoutMs) {
    (void)cls;
    if (fd < 0) return -EBADF;
    jbyte *bytes = NULL;
    jsize length = 0;
    if (buffer) {
        length = (*env)->GetArrayLength(env, buffer);
        bytes = (*env)->GetByteArrayElements(env, buffer, NULL);
        if (!bytes) return -ENOMEM;
    }
    struct usbdevfs_ctrltransfer transfer;
    memset(&transfer, 0, sizeof(transfer));
    transfer.bRequestType = (uint8_t)requestType;
    transfer.bRequest = (uint8_t)request;
    transfer.wValue = (uint16_t)value;
    transfer.wIndex = (uint16_t)index;
    transfer.wLength = (uint16_t)length;
    transfer.timeout = (unsigned int)timeoutMs;
    transfer.data = bytes;
    int result = ioctl(fd, USBDEVFS_CONTROL, &transfer);
    int out = result >= 0 ? (length > 0 ? length : 0) : ioctl_or_errno(result);
    LOGI("CONTROL type=0x%x req=0x%x value=0x%x index=%d len=%d -> %d errno=%d",
         requestType, request, value, index, length, result, result < 0 ? errno : 0);
    if (bytes) (*env)->ReleaseByteArrayElements(env, buffer, bytes, 0);
    return out;
}

JNIEXPORT jint JNICALL
Java_com_easyscope_app_NativeUsb_bulk(JNIEnv *env, jclass cls, jint fd, jint endpoint,
                                      jbyteArray buffer, jint offset, jint length, jint timeoutMs) {
    (void)cls;
    if (fd < 0 || !buffer || offset < 0 || length <= 0) return -EINVAL;
    jsize cap = (*env)->GetArrayLength(env, buffer);
    if (offset + length > cap) return -EINVAL;
    jbyte *bytes = (*env)->GetByteArrayElements(env, buffer, NULL);
    if (!bytes) return -ENOMEM;
    struct usbdevfs_bulktransfer transfer;
    memset(&transfer, 0, sizeof(transfer));
    transfer.ep = (unsigned int)endpoint;
    transfer.len = (unsigned int)length;
    transfer.timeout = (unsigned int)timeoutMs;
    transfer.data = bytes + offset;
    int result = ioctl(fd, USBDEVFS_BULK, &transfer);
    // 0 is a real zero-length packet. transfer.len is only the requested size, never the received size.
    int out = ioctl_or_errno(result);
    if (bytes) (*env)->ReleaseByteArrayElements(env, buffer, bytes, 0);
    return out;
}

JNIEXPORT jint JNICALL
Java_com_easyscope_app_NativeUsb_claim(JNIEnv *env, jclass cls, jint fd, jint iface) {
    (void)env;
    (void)cls;
    unsigned int number = (unsigned int)iface;
    int result = ioctl(fd, USBDEVFS_CLAIMINTERFACE, &number);
    return result >= 0 ? 0 : ioctl_or_errno(result);
}

JNIEXPORT jint JNICALL
Java_com_easyscope_app_NativeUsb_setAlt(JNIEnv *env, jclass cls, jint fd, jint iface, jint alt) {
    (void)env;
    (void)cls;
    struct usbdevfs_setinterface set;
    set.interface = (unsigned int)iface;
    set.altsetting = (unsigned int)alt;
    int result = ioctl(fd, USBDEVFS_SETINTERFACE, &set);
    return result >= 0 ? 0 : ioctl_or_errno(result);
}

JNIEXPORT void JNICALL
Java_com_easyscope_app_NativeUsb_rgb565ToNv12(JNIEnv *env, jclass cls, jbyteArray rgbArr,
                                             jbyteArray nv12Arr, jint width, jint height) {
    (void)cls;
    if (!rgbArr || !nv12Arr || width <= 0 || height <= 0) return;
    jsize rgbLen = (*env)->GetArrayLength(env, rgbArr);
    jsize nvLen = (*env)->GetArrayLength(env, nv12Arr);
    int pixels = width * height;
    if (rgbLen < pixels * 2 || nvLen < pixels * 3 / 2) return;
    jbyte *rgb = (*env)->GetByteArrayElements(env, rgbArr, NULL);
    jbyte *nv12 = (*env)->GetByteArrayElements(env, nv12Arr, NULL);
    if (!rgb || !nv12) {
        if (rgb) (*env)->ReleaseByteArrayElements(env, rgbArr, rgb, JNI_ABORT);
        if (nv12) (*env)->ReleaseByteArrayElements(env, nv12Arr, nv12, JNI_ABORT);
        return;
    }
    uint8_t *y = (uint8_t *)nv12;
    uint8_t *uv = y + pixels;
    uint8_t *src = (uint8_t *)rgb;
    int row, col;
    for (row = 0; row < height; row++) {
        for (col = 0; col < width; col++) {
            int i = (row * width + col) * 2;
            uint16_t p = (uint16_t)(src[i] | (src[i + 1] << 8));
            int r = (p >> 11) * 255 / 31;
            int g = ((p >> 5) & 63) * 255 / 63;
            int b = (p & 31) * 255 / 31;
            y[row * width + col] = (uint8_t)((77 * r + 150 * g + 29 * b) >> 8);
            if (((row | col) & 1) == 0) {
                int u = ((-43 * r - 85 * g + 128 * b) >> 8) + 128;
                int v = ((128 * r - 107 * g - 21 * b) >> 8) + 128;
                if (u < 0) u = 0; else if (u > 255) u = 255;
                if (v < 0) v = 0; else if (v > 255) v = 255;
                *uv++ = (uint8_t)u;
                *uv++ = (uint8_t)v;
            }
        }
    }
    (*env)->ReleaseByteArrayElements(env, rgbArr, rgb, JNI_ABORT);
    (*env)->ReleaseByteArrayElements(env, nv12Arr, nv12, 0);
}

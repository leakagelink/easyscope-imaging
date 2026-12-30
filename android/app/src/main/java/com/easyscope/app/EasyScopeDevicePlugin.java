package com.easyscope.app;

import android.Manifest;
import android.app.Activity;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.ImageFormat;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.SurfaceTexture;
import android.graphics.YuvImage;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.usb.UsbConstants;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbEndpoint;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbManager;
import android.media.Image;
import android.media.ImageReader;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.SystemClock;
import android.net.Uri;
import android.util.Base64;
import android.view.KeyEvent;
import android.view.Surface;
import android.view.View;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.herohan.uvcapp.CameraException;
import com.herohan.uvcapp.CameraHelper;
import com.herohan.uvcapp.ICameraHelper;
import com.serenegiant.usb.DeviceFilter;
import com.serenegiant.usb.IFrameCallback;
import com.serenegiant.usb.Size;
import com.serenegiant.usb.USBMonitor;
import com.serenegiant.usb.UVCCamera;
import com.serenegiant.usb.UVCControl;
import com.serenegiant.usb.UVCParam;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.nio.ByteBuffer;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Opens any attached UVC endoscope through USBMonitor + UVCCamera.
 * CameraHelper's built-in device_filter skips cheap scopes until USB permission
 * is granted, so this plugin talks to UsbManager and UVCCamera itself.
 */
@CapacitorPlugin(
    name = "EasyScopeDevice",
    permissions = { @Permission(strings = { Manifest.permission.CAMERA }, alias = "camera") }
)
public class EasyScopeDevicePlugin extends Plugin implements USBMonitor.OnDeviceConnectListener {
    private static final int TARGET_WIDTH = 1280;
    private static final int TARGET_HEIGHT = 720;
    private static final int PREVIEW_MAX_WIDTH = 640;
    private static final int CAMERA_REQUEST = 4101;

    private USBMonitor monitor;
    private UVCCamera camera;
    private HandlerThread usbThread;
    private Handler usbHandler;
    private HandlerThread encodeThread;
    private Handler encodeHandler;
    private HandlerThread recordThread;
    private Handler recordHandler;
    private SurfaceTexture previewTexture;
    private Surface previewSurface;
    private ImageReader previewReader;
    private USBMonitor.UsbControlBlock lastCtrl;
    private CameraDevice camera2;
    private CameraCaptureSession camera2Session;
    private ImageReader camera2Reader;
    private CameraHelper cameraHelper;
    private volatile UseePlusCamera useePlus;
    private UsbDevice heldDevice;
    private static UsbDevice bootDevice;
    private String lastError = "none";
    private PluginCall pendingStart;
    private boolean previewRequested;
    private boolean nv21Fallback;
    private volatile boolean gotJpeg;
    private int frameWidth = 640;
    private int frameHeight = 480;
    private long lastFrameAt;
    private long lastPreviewNotifyAt;
    private volatile long lastNv21At;
    private final AtomicBoolean encoding = new AtomicBoolean(false);
    private volatile byte[] latestPreviewJpeg;
    private final LivePreviewHost livePreview = new LivePreviewHost();
    private final ByteArrayOutputStream uvcJpegAcc = new ByteArrayOutputStream(128 * 1024);
    private final Mp4FrameRecorder mp4Recorder = new Mp4FrameRecorder();
    private final RecordProbe recordProbe = new RecordProbe();
    private final AtomicBoolean recordingFrame = new AtomicBoolean(false);
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private long lastShutterAt;
    private static EasyScopeDevicePlugin active;

    private final Runnable startTimeout = () -> {
        if (pendingStart == null) return;
        lastError = "USB camera did not open in time";
        pendingStart.reject("USB camera did not open. Tap OK on supercamera, then Try again.");
        pendingStart = null;
    };

    static void onUsbPermission(Intent intent) {
        EasyScopeDevicePlugin plugin = active;
        if (plugin == null || intent == null) return;
        plugin.mainHandler.post(() -> plugin.handleUsbPermission(intent));
    }

    static void onDeviceAttached(UsbDevice device) {
        if (device != null) bootDevice = device;
        EasyScopeDevicePlugin plugin = active;
        if (plugin == null) return;
        plugin.mainHandler.post(() -> plugin.takeAttached(device));
    }

    /** Hardware shutter on the endoscope cable. Returns true if the app consumed it. */
    static boolean onHardwareShutter() {
        EasyScopeDevicePlugin plugin = active;
        if (plugin == null) return false;
        if (!plugin.previewRequested && plugin.latestPreviewJpeg == null) return false;
        plugin.notifyShutter();
        return true;
    }

    static boolean isPreviewing() {
        return active != null && active.previewRequested;
    }

    static boolean consumeKey(KeyEvent event) {
        if (event == null || !isPreviewing()) return false;
        int action = event.getAction();
        if (action != KeyEvent.ACTION_DOWN && action != KeyEvent.ACTION_UP) return false;
        int code = event.getKeyCode();
        if (code == KeyEvent.KEYCODE_BACK || code == KeyEvent.KEYCODE_HOME
            || code == KeyEvent.KEYCODE_MENU || code == KeyEvent.KEYCODE_APP_SWITCH) {
            return false;
        }
        if (!isShutterKey(code) && code != KeyEvent.KEYCODE_UNKNOWN) return false;
        if (action == KeyEvent.ACTION_DOWN) onHardwareShutter();
        return true;
    }

    static boolean isShutterKey(int code) {
        return code == KeyEvent.KEYCODE_CAMERA
            || code == KeyEvent.KEYCODE_FOCUS
            || code == KeyEvent.KEYCODE_HEADSETHOOK
            || code == KeyEvent.KEYCODE_ENTER
            || code == KeyEvent.KEYCODE_NUMPAD_ENTER
            || code == KeyEvent.KEYCODE_DPAD_CENTER
            || code == KeyEvent.KEYCODE_BUTTON_A
            || code == KeyEvent.KEYCODE_BUTTON_B
            || code == KeyEvent.KEYCODE_BUTTON_L1
            || code == KeyEvent.KEYCODE_BUTTON_R1
            || code == KeyEvent.KEYCODE_BUTTON_SELECT
            || code == KeyEvent.KEYCODE_BUTTON_START
            || code == KeyEvent.KEYCODE_BUTTON_MODE
            || code == KeyEvent.KEYCODE_F1
            || code == KeyEvent.KEYCODE_SPACE
            || code == KeyEvent.KEYCODE_PAGE_DOWN
            || code == KeyEvent.KEYCODE_VOLUME_DOWN
            || code == KeyEvent.KEYCODE_VOLUME_UP
            || code == KeyEvent.KEYCODE_VOLUME_MUTE
            || code == KeyEvent.KEYCODE_MEDIA_PLAY
            || code == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
            || code == KeyEvent.KEYCODE_MEDIA_RECORD
            || code == KeyEvent.KEYCODE_STEM_PRIMARY;
    }

    private void notifyShutter() {
        long now = SystemClock.elapsedRealtime();
        if (now - lastShutterAt < 400) return;
        lastShutterAt = now;
        lastError = "Cable shutter";
        final byte[] jpeg = latestPreviewJpeg;
        if (jpeg != null && jpeg.length > 100) {
            Context context = getContext();
            Thread saver = new Thread(() -> {
                try {
                    if (context != null) AlbumStore.saveBytes(context, jpeg, "image/jpeg");
                } catch (Exception error) {
                    lastError = "Shutter save: " + error.getMessage();
                }
            }, "EasyScopeShutter");
            saver.start();
        }
        JSObject payload = new JSObject();
        if (jpeg != null) payload.put("jpeg", Base64.encodeToString(jpeg, Base64.NO_WRAP));
        mainHandler.post(() -> notifyListeners("shutter", payload));
    }

    @Override
    public void load() {
        active = this;
        ensureThreads();
        if (bootDevice != null) mainHandler.post(() -> takeAttached(bootDevice));
        mainHandler.post(this::bindWebViewKeys);
    }

    private void bindWebViewKeys() {
        try {
            WebView web = getBridge() != null ? getBridge().getWebView() : null;
            if (web == null) return;
            web.setOnKeyListener((View v, int keyCode, KeyEvent event) -> {
                if (event.getAction() == KeyEvent.ACTION_DOWN && isShutterKey(keyCode) && onHardwareShutter()) {
                    return true;
                }
                return false;
            });
        } catch (Exception ignored) {
            /* WebView not ready yet. */
        }
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        harvestActivityUsb();
        notifyDevices();
    }

    @PluginMethod
    public void requestAccess(PluginCall call) {
        Activity cameraActivity = getActivity();
        if (cameraActivity != null && ContextCompat.checkSelfPermission(cameraActivity, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(cameraActivity, new String[] { Manifest.permission.CAMERA }, CAMERA_REQUEST);
        }
        requestUsbAccess();
        JSObject ret = new JSObject();
        Activity activity = getActivity();
        boolean granted = activity != null && ContextCompat.checkSelfPermission(activity, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
        ret.put("camera", granted ? "granted" : "prompted");
        ret.put("devices", deviceArray());
        call.resolve(ret);
    }

    @PluginMethod
    public void ensurePermissions(PluginCall call) {
        if (getPermissionState("camera") == PermissionState.GRANTED) {
            JSObject ret = new JSObject();
            ret.put("camera", "granted");
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("camera", call, "cameraPermissionCallback");
    }

    @PermissionCallback
    private void cameraPermissionCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("camera", getPermissionState("camera") == PermissionState.GRANTED ? "granted" : "denied");
        call.resolve(ret);
        requestUsbAccess();
    }

    @PluginMethod
    public void listDevices(PluginCall call) {
        // Read-only: the Scan screen polls this every 4 s, also while recording.
        JSObject ret = new JSObject();
        ret.put("devices", deviceArray());
        call.resolve(ret);
    }

    @PluginMethod
    public void getDebug(PluginCall call) {
        // Read-only: polled together with listDevices.
        UsbManager usb = usbManager();
        Activity activity = getActivity();
        Intent intent = activity != null ? activity.getIntent() : null;
        JSObject ret = new JSObject();
        ret.put("plugin", "EasyScopeDevice");
        ret.put("managerCount", usb == null ? -1 : usb.getDeviceList().size());
        ret.put("listedCount", deviceArray().length());
        ret.put("held", describe(heldDevice));
        ret.put("previewRequested", previewRequested);
        ret.put("cameraOpen", cameraReady());
        ret.put("hasFrame", latestPreviewJpeg != null);
        ret.put("lastError", lastError == null ? "none" : lastError);
        ret.put("recordLog", recordProbe.snapshot());
        ret.put("ifaces", ifaceSummary(heldDevice));
        ret.put("intent", intent == null || intent.getAction() == null ? "none" : intent.getAction());
        ret.put("intentDevice", describe(readDevice(intent)));
        if (usb != null) {
            StringBuilder names = new StringBuilder();
            for (UsbDevice device : usb.getDeviceList().values()) {
                if (names.length() > 0) names.append(" | ");
                names.append(describe(device)).append(usb.hasPermission(device) ? " ALLOWED" : " NO-PERM");
            }
            ret.put("managerList", names.length() == 0 ? "empty" : names.toString());
        } else {
            ret.put("managerList", "no-usb-manager");
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void startPreview(PluginCall call) {
        previewRequested = true;
        livePreview.attach(getActivity());
        if (pendingStart != null && pendingStart != call) {
            pendingStart.reject("Preview restarted");
        }
        pendingStart = call;
        armStartTimeout();
        if (cameraReady()) {
            deliverStart();
            notifyDevices();
            return;
        }
        UsbDevice device = findDevice(call.getInt("deviceId"));
        if (device == null) device = heldDevice;
        if (device != null && UseePlusCamera.matches(device)) {
            connectDevice(device);
            return;
        }
        ensureMonitor();
        if (device != null) connectDevice(device);
        else requestUsbAccess();
    }

    @PluginMethod
    public void stopPreview(PluginCall call) {
        previewRequested = false;
        livePreview.detach();
        mainHandler.removeCallbacks(startTimeout);
        closeCamera();
        pendingStart = null;
        call.resolve();
    }

    /** Keeps the display awake while the camera screen is open, like the phone's own camera app. */
    @PluginMethod
    public void setKeepScreenOn(PluginCall call) {
        final boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        mainHandler.post(() -> {
            Activity activity = getActivity();
            if (activity != null) {
                int flag = android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON;
                if (on) activity.getWindow().addFlags(flag);
                else activity.getWindow().clearFlags(flag);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void capturePhoto(PluginCall call) {
        byte[] preview = latestPreviewJpeg;
        if (preview == null) {
            toast("Photo failed: no live frame");
            call.reject("USB camera is not previewing");
            return;
        }
        JSObject ret = new JSObject();
        ret.put("base64", Base64.encodeToString(preview, Base64.NO_WRAP));
        toast("Photo captured");
        call.resolve(ret);
    }

    @PluginMethod
    public void startVideoRecord(PluginCall call) {
        ensureThreads();
        Context context = getContext();
        if (context == null && getActivity() != null) context = getActivity();
        if (context == null || recordHandler == null) {
            call.reject("App is not ready to record.");
            return;
        }
        Context ctx = context;
        recordHandler.post(() -> {
            try {
                recordProbe.reset();
                mp4Recorder.start(ctx, recordProbe);
                lastError = recordProbe.snapshot();
                mainHandler.post(this::pushRecordLog);
                toast("Recording started");
                mainHandler.post(call::resolve);
            } catch (Exception e) {
                String message = e.getMessage() == null ? "Could not start video recording" : e.getMessage();
                lastError = "Record start: " + message;
                toast("Record failed: " + message);
                mainHandler.post(() -> call.reject(message));
            }
        });
    }

    @PluginMethod
    public void stopVideoRecord(PluginCall call) {
        ensureThreads();
        recordHandler.post(() -> {
            try {
                File file = mp4Recorder.stop();
                recordProbe.bytes = file != null && file.exists() ? file.length() : 0;
                String log = recordProbe.snapshot();
                lastError = log;
                if (file == null || !file.exists() || file.length() < 1000) {
                    mainHandler.post(() -> call.reject("Video clip was empty.\n" + log));
                    return;
                }
                JSObject ret = new JSObject();
                ret.put("base64", Base64.encodeToString(Mp4FrameRecorder.readFile(file), Base64.NO_WRAP));
                ret.put("mime", "video/mp4");
                ret.put("log", log);
                toast("Video saved");
                mainHandler.post(() -> call.resolve(ret));
            } catch (Exception e) {
                String message = e.getMessage() == null ? "Could not finish video" : e.getMessage();
                recordProbe.fail(message);
                String log = recordProbe.snapshot();
                lastError = log;
                mainHandler.post(() -> call.reject(message + "\n" + log));
            }
        });
    }

    @PluginMethod
    public void getRecordLog(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("text", recordProbe.snapshot());
        call.resolve(ret);
    }

    private void pushRecordLog() {
        JSObject payload = new JSObject();
        String text = recordProbe.snapshot();
        payload.put("text", text);
        lastError = text;
        notifyListeners("recordLog", payload);
        if (mp4Recorder.isRunning()) {
            mainHandler.postDelayed(this::pushRecordLog, 500);
        }
    }

    @PluginMethod
    public void saveToGallery(PluginCall call) {
        String b64 = call.getString("base64");
        String mime = call.getString("mime", "image/jpeg");
        if (b64 == null || b64.isEmpty()) {
            call.reject("Missing file data");
            return;
        }
        if (mime == null || mime.isEmpty()) mime = "image/jpeg";
        Context context = getContext();
        if (context == null) {
            call.reject("App is not ready to save.");
            return;
        }
        try {
            byte[] data = Base64.decode(b64, Base64.DEFAULT);
            Uri uri = AlbumStore.saveBytes(context, data, mime);
            JSObject ret = new JSObject();
            ret.put("uri", uri.toString());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(e.getMessage() == null ? "Could not save to phone gallery" : e.getMessage());
        }
    }

    @PluginMethod
    public void listAlbum(PluginCall call) {
        Context context = getContext();
        Thread thread = new Thread(() -> {
            try {
                JSObject ret = new JSObject();
                ret.put("items", AlbumStore.list(context));
                mainHandler.post(() -> call.resolve(ret));
            } catch (Exception e) {
                mainHandler.post(() -> call.reject(e.getMessage() == null ? "Could not open album" : e.getMessage()));
            }
        }, "EasyScopeAlbum");
        thread.start();
    }

    @PluginMethod
    public void readAlbumItem(PluginCall call) {
        String uri = call.getString("uri");
        if (uri == null || uri.isEmpty()) {
            call.reject("Missing album item");
            return;
        }
        ensureThreads();
        encodeHandler.post(() -> {
            try {
                JSObject ret = AlbumStore.read(getContext(), uri);
                mainHandler.post(() -> call.resolve(ret));
            } catch (Exception e) {
                mainHandler.post(() -> call.reject(e.getMessage() == null ? "Could not open file" : e.getMessage()));
            }
        });
    }

    @PluginMethod
    public void deleteAlbumItem(PluginCall call) {
        String uri = call.getString("uri");
        if (uri == null || uri.isEmpty()) {
            call.reject("Missing album item");
            return;
        }
        try {
            AlbumStore.delete(getContext(), uri);
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage() == null ? "Could not delete" : e.getMessage());
        }
    }

    @PluginMethod
    public void shareAlbumItem(PluginCall call) {
        String uri = call.getString("uri");
        if (uri == null || uri.isEmpty()) {
            call.reject("Missing album item");
            return;
        }
        try {
            AlbumStore.share(getContext(), uri);
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage() == null ? "Could not share" : e.getMessage());
        }
    }

    /** Share sheet (WhatsApp, email, ...). openFile only opens a viewer, which cannot send the file on. */
    @PluginMethod
    public void shareFile(PluginCall call) {
        String name = call.getString("fileName", "report.pdf");
        String b64 = call.getString("base64");
        String mime = call.getString("mime", "application/pdf");
        if (b64 == null || b64.isEmpty()) {
            call.reject("Missing file data");
            return;
        }
        if (name == null || name.isEmpty()) name = "report.pdf";
        name = name.replace("\\", "_").replace("/", "_");
        if (mime == null || mime.isEmpty()) mime = "application/pdf";
        try {
            File dir = new File(getContext().getCacheDir(), "share");
            if (!dir.exists() && !dir.mkdirs()) {
                call.reject("Could not create share folder");
                return;
            }
            File out = new File(dir, name);
            FileOutputStream fos = new FileOutputStream(out);
            fos.write(Base64.decode(b64, Base64.DEFAULT));
            fos.close();
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", out);
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType(mime);
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.putExtra(Intent.EXTRA_SUBJECT, name);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            send.setClipData(android.content.ClipData.newRawUri(name, uri));
            Intent chooser = Intent.createChooser(send, "Share report");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(chooser);
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage() == null ? "Could not share the file" : e.getMessage());
        }
    }

    @PluginMethod
    public void openFile(PluginCall call) {
        String name = call.getString("fileName", "report.pdf");
        String b64 = call.getString("base64");
        String mime = call.getString("mime", "application/pdf");
        if (b64 == null || b64.isEmpty()) {
            call.reject("Missing file data");
            return;
        }
        if (name == null || name.isEmpty()) name = "report.pdf";
        name = name.replace("\\", "_").replace("/", "_");
        try {
            File dir = new File(getContext().getCacheDir(), "share");
            if (!dir.exists() && !dir.mkdirs()) {
                call.reject("Could not create share folder");
                return;
            }
            File out = new File(dir, name);
            byte[] data = Base64.decode(b64, Base64.DEFAULT);
            FileOutputStream fos = new FileOutputStream(out);
            fos.write(data);
            fos.close();
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", out);
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, mime);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            java.util.List<ResolveInfo> res = getContext().getPackageManager().queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY);
            for (ResolveInfo info : res) {
                getContext().grantUriPermission(info.activityInfo.packageName, uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            }
            Activity act = getActivity();
            if (act == null) {
                call.reject("App is not ready");
                return;
            }
            act.startActivity(Intent.createChooser(intent, "Open"));
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage() == null ? "Could not open file" : e.getMessage());
        }
    }

    @Override
    public void onAttach(UsbDevice device) {
        android.util.Log.i("EasyScope", "USB attach " + describe(device));
        takeAttached(device);
    }

    @Override
    public void onDetach(UsbDevice device) {
        android.util.Log.i("EasyScope", "USB detach " + describe(device));
        lastCtrl = null;
        previewRequested = false;
        if (heldDevice != null && device != null && heldDevice.getDeviceId() == device.getDeviceId()) {
            heldDevice = null;
            bootDevice = null;
        }
        closeCamera();
        notifyDevices();
        if (pendingStart != null) {
            pendingStart.reject("USB camera disconnected");
            pendingStart = null;
        }
    }

    @Override
    public void onDeviceOpen(UsbDevice device, USBMonitor.UsbControlBlock ctrlBlock, boolean createNew) {
        android.util.Log.i("EasyScope", "USB open previewRequested=" + previewRequested + " " + describe(device) + " new=" + createNew);
        lastCtrl = ctrlBlock;
        notifyDevices();
        if (previewRequested) usbHandler.post(() -> startUvc(device, ctrlBlock));
    }

    @Override
    public void onDeviceClose(UsbDevice device, USBMonitor.UsbControlBlock ctrlBlock) {
        notifyDevices();
    }

    @Override
    public void onCancel(UsbDevice device) {
        android.util.Log.w("EasyScope", "USB cancel " + describe(device));
        UsbManager usb = usbManager();
        if (device != null && usb != null && usb.hasPermission(device)) {
            connectDevice(device);
            return;
        }
        if (pendingStart != null) {
            pendingStart.reject("USB permission denied");
            pendingStart = null;
        }
        notifyDevices();
    }

    @Override
    public void onError(UsbDevice device, USBMonitor.USBException error) {
        android.util.Log.e("EasyScope", "USB error " + describe(device), error);
        if (pendingStart != null) {
            pendingStart.reject(error != null && error.getMessage() != null ? error.getMessage() : "USB camera failed to open");
            pendingStart = null;
        }
    }

    @Override
    protected void handleOnDestroy() {
        previewRequested = false;
        mainHandler.removeCallbacks(startTimeout);
        if (active == this) active = null;
        closeCamera();
        if (monitor != null) {
            try {
                monitor.unregister();
                monitor.destroy();
            } catch (Exception ignored) {
                /* Monitor already gone. */
            }
            monitor = null;
        }
        if (usbThread != null) {
            usbThread.quitSafely();
            usbThread = null;
        }
        if (encodeThread != null) {
            encodeThread.quitSafely();
            encodeThread = null;
        }
    }

    private void requestCameraThenUsb() {
        Activity activity = getActivity();
        if (activity != null && ContextCompat.checkSelfPermission(activity, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(activity, new String[] { Manifest.permission.CAMERA }, CAMERA_REQUEST);
            mainHandler.postDelayed(this::requestUsbAccess, 800);
            return;
        }
        requestUsbAccess();
    }

    private void harvestActivityUsb() {
        Activity activity = getActivity();
        if (activity == null) return;
        UsbDevice device = readDevice(activity.getIntent());
        // The launch intent keeps its device even after that camera was unplugged.
        if (device != null && UseePlusCamera.isAttached(usbManager(), device)) takeAttached(device);
    }

    private void takeAttached(UsbDevice device) {
        if (device == null) return;
        heldDevice = device;
        bootDevice = device;
        lastError = "held " + describe(device);
        android.util.Log.i("EasyScope", "Held USB " + describe(device));
        notifyDevices();
        if (previewRequested) connectDevice(device);
    }

    private void requestUsbAccess() {
        UsbManager usb = usbManager();
        boolean found = false;
        if (usb != null) {
            for (UsbDevice device : usb.getDeviceList().values()) {
                if (shouldOpen(device)) {
                    found = true;
                    connectDevice(device);
                }
            }
        }
        if (!found && heldDevice != null) connectDevice(heldDevice);
        notifyDevices();
    }

    private void connectDevice(UsbDevice device) {
        if (device == null || !shouldOpen(device)) return;
        android.util.Log.i("EasyScope", "Request USB previewRequested=" + previewRequested + " " + describe(device));
        mainHandler.post(() -> askUsbPermission(device));
        notifyDevices();
    }

    private void askUsbPermission(UsbDevice device) {
        UsbManager usb = usbManager();
        Activity activity = getActivity();
        Context context = activity != null ? activity : getContext();
        if (device == null || usb == null || context == null) return;
        if (usb.hasPermission(device)) {
            lastError = "USB allowed " + describe(device) + " ifaces=" + ifaceSummary(device);
            if (previewRequested) {
                if (UseePlusCamera.matches(device)) startUseePlus(device);
                else openGrantedDevice(device);
            }
            return;
        }
        try {
            lastError = "asking USB permission " + describe(device);
            Intent intent = new Intent(context, MainActivity.class);
            intent.setAction("com.easyscope.app.USB_PERMISSION");
            intent.putExtra(UsbManager.EXTRA_DEVICE, device);
            int flags = PendingIntent.FLAG_MUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
            // ColorOS/Realme often ignores USB permission broadcasts; Activity PendingIntent shows the dialog.
            PendingIntent pi = PendingIntent.getActivity(context, device.getDeviceId(), intent, flags);
            usb.requestPermission(device, pi);
        } catch (Exception error) {
            android.util.Log.e("EasyScope", "UsbManager.requestPermission failed", error);
            if (monitor != null) monitor.requestPermission(device);
        }
    }

    private void handleUsbPermission(Intent intent) {
        UsbDevice device = readDevice(intent);
        boolean granted = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false);
        UsbManager usb = usbManager();
        if (!granted && device != null && usb != null && usb.hasPermission(device)) granted = true;
        android.util.Log.i("EasyScope", "permission granted=" + granted + " " + describe(device));
        if (granted && device != null) {
            lastError = "USB permission granted " + describe(device);
            connectDevice(device);
        }
        else if (!granted && pendingStart != null) {
            pendingStart.reject("USB permission denied");
            pendingStart = null;
        }
        notifyDevices();
    }

    private void openGrantedDevice(UsbDevice device) {
        ensureMonitor();
        if (lastCtrl != null) {
            try {
                lastCtrl.close();
            } catch (Exception ignored) {
                /* Previous USB handle already closed. */
            }
            lastCtrl = null;
        }
        if (monitor != null) monitor.requestPermission(device);
    }

    private synchronized void startUseePlus(UsbDevice device) {
        UseePlusCamera current = useePlus;
        // Already opening, streaming or recovering. A second open would freeze the picture.
        if (current != null && current.isActiveFor(device)) return;
        ensureThreads();
        if (monitor != null) {
            try {
                monitor.unregister();
            } catch (Exception ignored) {
                /* Monitor may already be unregistered. */
            }
        }
        if (lastCtrl != null) {
            try {
                lastCtrl.close();
            } catch (Exception ignored) {
                /* Previous UVC handle already closed. */
            }
            lastCtrl = null;
        }
        lastError = "Opening UseePlus protocol " + describe(device) + " " + UseePlusCamera.endpointDump(device);
        if (current != null) current.stop();
        UseePlusCamera next = new UseePlusCamera(usbManager(), new UseePlusCamera.Listener() {
                @Override
                public void onJpeg(byte[] jpeg) {
                    frameWidth = 640;
                    frameHeight = 480;
                    emitJpeg(jpeg);
                }

                @Override
                public void onNv21(byte[] nv21, int width, int height) {
                    lastNv21At = android.os.SystemClock.elapsedRealtime();
                    if (mp4Recorder.isRunning()) mp4Recorder.offerNv21(nv21, width, height);
                }

                @Override
                public void onStatus(String message) {
                    if (!mp4Recorder.isRunning()) lastError = message;
                }

                @Override
                public void onFailed(String message) {
                    lastError = message;
                    mainHandler.post(() -> useePlusFailed(device, message));
                }

                @Override
                public void onShutter() {
                    notifyShutter();
                }
            });
        next.setProbe(recordProbe);
        useePlus = next;
        next.start(device);
    }

    private void useePlusFailed(UsbDevice device, String message) {
        mainHandler.removeCallbacks(startTimeout);
        if (pendingStart != null) {
            pendingStart.reject(message);
            pendingStart = null;
        }
        if (!UseePlusCamera.isAttached(usbManager(), device)) {
            if (heldDevice != null && heldDevice.getDeviceId() == device.getDeviceId()) heldDevice = null;
            if (bootDevice != null && bootDevice.getDeviceId() == device.getDeviceId()) bootDevice = null;
            notifyDevices();
            return;
        }
        // Still plugged in: try again while the Scan screen is open.
        mainHandler.postDelayed(() -> {
            if (previewRequested && UseePlusCamera.isAttached(usbManager(), device)) connectDevice(device);
        }, 2000);
    }

    private synchronized void stopUseePlus() {
        UseePlusCamera current = useePlus;
        useePlus = null;
        if (current != null) current.stop();
    }

    private boolean cameraReady() {
        return (camera != null && camera.isOpened())
            || (cameraHelper != null && cameraHelper.isCameraOpened())
            || (useePlus != null && useePlus.isRunning());
    }

    private void startUvc(UsbDevice device, USBMonitor.UsbControlBlock ctrlBlock) {
        if (!previewRequested || ctrlBlock == null) return;
        if (UseePlusCamera.matches(device)) {
            startUseePlus(device);
            return;
        }
        if (camera != null && camera.isOpened()) {
            deliverStart();
            return;
        }
        destroyCameraOnly();
        claimVideoInterfaces(device, ctrlBlock);
        int fd = -1;
        try {
            fd = ctrlBlock.getFileDescriptor();
        } catch (Exception ignored) {
            /* Connection may already be closed. */
        }
        lastError = "UVC fd=" + fd + " ifaces=" + ifaceSummary(device);
        android.util.Log.i("EasyScope", lastError + " " + describe(device));
        int[] quirkSets = new int[] { 0, UVCCamera.UVC_QUIRK_FIX_BANDWIDTH, UVCCamera.getRecommendedPlatformQuirks() };
        for (int quirks : quirkSets) {
            int reused = openUvcReuseFd(ctrlBlock, quirks);
            lastError = "UVC reuse fd=" + fd + " quirks=" + quirks + " result=" + reused + " ifaces=" + ifaceSummary(device);
            android.util.Log.i("EasyScope", lastError);
            if (reused == 0 && camera != null && camera.isOpened()) {
                beginPreview();
                return;
            }
            destroyCameraKeepUsb();
        }
        try {
            ctrlBlock.close();
        } catch (Exception ignored) {
            /* Connection may already be closed. */
        }
        lastCtrl = null;
        SystemClock.sleep(300);
        for (int quirks : quirkSets) {
            try {
                UVCParam param = new UVCParam();
                param.setQuirks(quirks);
                camera = new UVCCamera(param);
                int opened = camera.open(ctrlBlock);
                lastError = "UVCCamera.open=" + opened + " quirks=" + quirks + " ifaces=" + ifaceSummary(device);
                android.util.Log.i("EasyScope", lastError + " " + describe(device));
                if (opened != 0 && !camera.isOpened()) {
                    throw new IllegalStateException("USB camera open failed (" + opened + ")");
                }
                beginPreview();
                return;
            } catch (Exception error) {
                android.util.Log.e("EasyScope", "UVC open quirks=" + quirks + " failed", error);
                lastError = "UVC open failed (" + error.getMessage() + ") quirks=" + quirks + " ifaces=" + ifaceSummary(device);
                destroyCameraOnly();
            }
        }
        mainHandler.post(this::startCamera2);
    }

    private void beginPreview() {
        applyPreviewSize();
        attachPreviewSurface();
        gotJpeg = false;
        nv21Fallback = false;
        uvcJpegAcc.reset();
        camera.setFrameCallback(rawCallback, UVCCamera.PIXEL_FORMAT_RAW);
        camera.startPreview();
        lastError = "UVC preview " + frameWidth + "x" + frameHeight;
        deliverStart();
        notifyDevices();
        mainHandler.postDelayed(() -> {
            if (camera != null && !gotJpeg) camera.setFrameCallback(nv21Callback, UVCCamera.PIXEL_FORMAT_NV21);
        }, 800);
    }

    private int openUvcReuseFd(USBMonitor.UsbControlBlock ctrlBlock, int quirks) {
        try {
            UVCParam param = new UVCParam();
            param.setQuirks(quirks);
            camera = new UVCCamera(param);
            Field ctrlField = UVCCamera.class.getDeclaredField("mCtrlBlock");
            ctrlField.setAccessible(true);
            ctrlField.set(camera, ctrlBlock);
            Field ptrField = UVCCamera.class.getDeclaredField("mNativePtr");
            ptrField.setAccessible(true);
            long ptr = ptrField.getLong(camera);
            Method nativeConnect = UVCCamera.class.getDeclaredMethod("nativeConnect", long.class, int.class, int.class);
            nativeConnect.setAccessible(true);
            int result = (Integer) nativeConnect.invoke(camera, ptr, ctrlBlock.getFileDescriptor(), quirks);
            if (result != 0) {
                ctrlField.set(camera, null);
                return result;
            }
            Method formats = UVCCamera.class.getDeclaredMethod("updateSupportedFormats");
            formats.setAccessible(true);
            formats.invoke(camera);
            Method nativeGetControl = UVCCamera.class.getDeclaredMethod("nativeGetControl", long.class);
            nativeGetControl.setAccessible(true);
            long controlPtr = (Long) nativeGetControl.invoke(camera, ptr);
            Field controlField = UVCCamera.class.getDeclaredField("mControl");
            controlField.setAccessible(true);
            controlField.set(camera, new UVCControl(controlPtr));
            return 0;
        } catch (Exception error) {
            android.util.Log.e("EasyScope", "reuse-fd UVC failed", error);
            lastError = "reuse-fd failed: " + error.getMessage();
            return -1;
        }
    }

    private void claimVideoInterfaces(UsbDevice device, USBMonitor.UsbControlBlock ctrlBlock) {
        try {
            UsbDeviceConnection connection = ctrlBlock.getConnection();
            if (device == null || connection == null) return;
            for (int i = 0; i < device.getInterfaceCount(); i++) {
                UsbInterface iface = device.getInterface(i);
                int kind = iface.getInterfaceClass();
                boolean hidLike = kind == UsbConstants.USB_CLASS_HID || kind == UsbConstants.USB_CLASS_VENDOR_SPEC;
                if (kind == UsbConstants.USB_CLASS_VIDEO || hidLike) {
                    connection.claimInterface(iface, true);
                }
            }
            watchHidShutter(device, connection);
        } catch (Exception error) {
            android.util.Log.w("EasyScope", "claimInterface failed", error);
        }
    }

    private final HardwareShutter hidShutter = new HardwareShutter();
    private volatile boolean hidWatching;

    private void watchHidShutter(UsbDevice device, UsbDeviceConnection connection) {
        hidWatching = true;
        hidShutter.start(connection, HardwareShutter.shutterEndpoints(device), this::notifyShutter);
    }

    private void destroyCameraKeepUsb() {
        if (camera == null) return;
        try {
            Field ctrlField = UVCCamera.class.getDeclaredField("mCtrlBlock");
            ctrlField.setAccessible(true);
            ctrlField.set(camera, null);
        } catch (Exception ignored) {
            /* Fall through to destroy. */
        }
        try {
            camera.destroy(false);
        } catch (Exception ignored) {
            /* Camera already gone. */
        }
        camera = null;
    }

    private void destroyCameraOnly() {
        if (camera == null) return;
        try {
            camera.close(false);
            camera.destroy(false);
        } catch (Exception ignored) {
            /* Camera already closed. */
        }
        camera = null;
    }

    private void startCameraHelper(UsbDevice device) {
        if (device == null) {
            mainHandler.post(this::startCamera2);
            return;
        }
        try {
            if (monitor != null) {
                try {
                    monitor.unregister();
                } catch (Exception ignored) {
                    /* Monitor may already be unregistered. */
                }
            }
            if (cameraHelper != null) {
                cameraHelper.releaseAll();
                cameraHelper = null;
            }
            cameraHelper = new CameraHelper();
            cameraHelper.setStateCallback(new ICameraHelper.StateCallback() {
                @Override
                public void onAttach(UsbDevice attached) {
                    if (previewRequested) cameraHelper.selectDevice(attached);
                }

                @Override
                public void onDeviceOpen(UsbDevice opened, boolean createNew) {
                    lastError = "CameraHelper USB open, opening UVC " + describe(opened);
                    try {
                        UVCParam param = new UVCParam();
                        param.setQuirks(UVCCamera.UVC_QUIRK_FIX_BANDWIDTH);
                        cameraHelper.openCamera(param);
                    } catch (Exception error) {
                        lastError = "openCamera(param) failed: " + error.getMessage();
                        try {
                            cameraHelper.openCamera();
                        } catch (Exception fallback) {
                            lastError = "openCamera failed: " + fallback.getMessage();
                            mainHandler.post(() -> startCamera2());
                        }
                    }
                }

                @Override
                public void onCameraOpen(UsbDevice opened) {
                    try {
                        cameraHelper.setFrameCallback(rawCallback, UVCCamera.PIXEL_FORMAT_RAW);
                        previewTexture = Build.VERSION.SDK_INT >= 26 ? new SurfaceTexture(false) : new SurfaceTexture(0);
                        previewTexture.setDefaultBufferSize(640, 480);
                        cameraHelper.addSurface(new Surface(previewTexture), false);
                        cameraHelper.startPreview();
                        lastError = "CameraHelper preview " + describe(opened);
                        deliverStart();
                        notifyDevices();
                    } catch (Exception error) {
                        lastError = "CameraHelper preview failed: " + error.getMessage();
                        mainHandler.post(() -> startCamera2());
                    }
                }

                @Override
                public void onCameraClose(UsbDevice closed) {
                    /* CameraHelper closed. */
                }

                @Override
                public void onDeviceClose(UsbDevice closed) {
                    /* USB handle closed. */
                }

                @Override
                public void onDetach(UsbDevice detached) {
                    /* Unplugged. */
                }

                @Override
                public void onCancel(UsbDevice cancelled) {
                    failStart("USB permission denied");
                }

                @Override
                public void onError(UsbDevice errored, CameraException error) {
                    lastError = "CameraHelper error: " + (error != null ? error.getMessage() : "unknown");
                    mainHandler.post(() -> startCamera2());
                }
            });
            cameraHelper.registerCallback();
            cameraHelper.selectDevice(device);
        } catch (Exception error) {
            lastError = "CameraHelper init failed: " + error.getMessage();
            mainHandler.post(this::startCamera2);
        }
    }

    private void startCamera2() {
        Activity activity = getActivity();
        if (activity == null) {
            failStart("USB video did not start. " + lastError);
            return;
        }
        if (ContextCompat.checkSelfPermission(activity, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            failStart("Allow Camera permission, then Try again. " + lastError);
            return;
        }
        CameraManager manager = (CameraManager) activity.getSystemService(Context.CAMERA_SERVICE);
        if (manager == null) {
            failStart("USB video did not start. " + lastError);
            return;
        }
        try {
            String id = pickExternalCamera(manager);
            if (id == null) {
                failStart("USB video did not start. " + lastError + ". Force-stop Inskam/UseePlus, unplug, plug again, then Try again.");
                return;
            }
            lastError = "Camera2 open id=" + id;
            camera2Reader = ImageReader.newInstance(1280, 720, ImageFormat.JPEG, 2);
            camera2Reader.setOnImageAvailableListener(reader -> {
                try (Image image = reader.acquireLatestImage()) {
                    if (image == null || image.getPlanes().length == 0) return;
                    ByteBuffer buffer = image.getPlanes()[0].getBuffer();
                    byte[] jpeg = new byte[buffer.remaining()];
                    buffer.get(jpeg);
                    emitJpeg(jpeg);
                } catch (Exception ignored) {
                    /* Drop a bad Camera2 frame. */
                }
            }, encodeHandler);
            manager.openCamera(id, new CameraDevice.StateCallback() {
                @Override
                public void onOpened(CameraDevice device) {
                    camera2 = device;
                    try {
                        Surface surface = camera2Reader.getSurface();
                        device.createCaptureSession(Collections.singletonList(surface), new CameraCaptureSession.StateCallback() {
                            @Override
                            public void onConfigured(CameraCaptureSession session) {
                                camera2Session = session;
                                try {
                                    CaptureRequest.Builder builder = device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
                                    builder.addTarget(surface);
                                    session.setRepeatingRequest(builder.build(), null, usbHandler);
                                    lastError = "Camera2 preview id=" + id;
                                    deliverStart();
                                    notifyDevices();
                                } catch (Exception error) {
                                    failStart("Camera2 preview failed: " + error.getMessage());
                                }
                            }

                            @Override
                            public void onConfigureFailed(CameraCaptureSession session) {
                                failStart("Camera2 configure failed for camera " + id);
                            }
                        }, usbHandler);
                    } catch (Exception error) {
                        failStart("Camera2 session failed: " + error.getMessage());
                    }
                }

                @Override
                public void onDisconnected(CameraDevice device) {
                    closeCamera2();
                }

                @Override
                public void onError(CameraDevice device, int error) {
                    failStart("Camera2 error " + error + " on camera " + id);
                }
            }, usbHandler);
        } catch (SecurityException error) {
            failStart("Allow Camera permission, then Try again.");
        } catch (Exception error) {
            failStart("USB video did not start. " + lastError + " Camera2: " + error.getMessage());
        }
    }

    private String pickExternalCamera(CameraManager manager) throws CameraAccessException {
        String extra = null;
        String[] ids = manager.getCameraIdList();
        StringBuilder summary = new StringBuilder("Camera2 ids=");
        for (String id : ids) {
            Integer facing = manager.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING);
            summary.append(id).append(":").append(facing).append(" ");
            if (facing != null && facing == CameraCharacteristics.LENS_FACING_EXTERNAL) return id;
            if (facing == null || (facing != CameraCharacteristics.LENS_FACING_BACK && facing != CameraCharacteristics.LENS_FACING_FRONT)) {
                extra = id;
            }
        }
        lastError = summary.toString().trim();
        if (extra != null) return extra;
        return ids.length > 2 ? ids[ids.length - 1] : null;
    }

    private void applyPreviewSize() {
        Size preferred = chooseSize(camera.getSupportedSizeList());
        if (preferred == null) {
            camera.setPreviewSize(640, 480, UVCCamera.FRAME_FORMAT_MJPEG);
            frameWidth = 640;
            frameHeight = 480;
            return;
        }
        frameWidth = preferred.width;
        frameHeight = preferred.height;
        try {
            camera.setPreviewSize(preferred.width, preferred.height, preferred.type);
        } catch (Exception error) {
            android.util.Log.w("EasyScope", "setPreviewSize typed failed", error);
            camera.setPreviewSize(preferred.width, preferred.height, UVCCamera.FRAME_FORMAT_MJPEG);
        }
    }

    private void attachPreviewSurface() {
        releaseSurface();
        int width = Math.max(320, frameWidth);
        int height = Math.max(240, frameHeight);
        try {
            previewTexture = Build.VERSION.SDK_INT >= 26 ? new SurfaceTexture(false) : new SurfaceTexture(0);
            previewTexture.setDefaultBufferSize(width, height);
            camera.setPreviewTexture(previewTexture);
            android.util.Log.i("EasyScope", "Preview SurfaceTexture " + width + "x" + height);
            return;
        } catch (Exception error) {
            android.util.Log.w("EasyScope", "setPreviewTexture failed", error);
        }
        try {
            previewReader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2);
            previewSurface = previewReader.getSurface();
            camera.setPreviewDisplay(previewSurface);
        } catch (Exception error) {
            android.util.Log.w("EasyScope", "ImageReader preview failed", error);
        }
    }

    private void closeCamera() {
        // Now, not on usbHandler: a late stop would hit the camera opened by the next startPreview.
        stopUseePlus();
        livePreview.detach();
        if (usbHandler != null && Looper.myLooper() != usbHandler.getLooper()) {
            usbHandler.post(this::closeCameraLocked);
            return;
        }
        closeCameraLocked();
    }

    private void closeCameraLocked() {
        hidWatching = false;
        hidShutter.stop();
        mp4Recorder.release();
        if (cameraHelper != null) {
            try {
                cameraHelper.closeCamera();
                cameraHelper.releaseAll();
            } catch (Exception ignored) {
                /* Helper already released. */
            }
            cameraHelper = null;
        }
        closeCamera2();
        if (camera != null) {
            try {
                camera.setFrameCallback(null, UVCCamera.PIXEL_FORMAT_RAW);
                camera.stopPreview();
                camera.close(false);
                camera.destroy(false);
            } catch (Exception ignored) {
                /* Camera already closed. */
            }
            camera = null;
        }
        releaseSurface();
    }

    private void closeCamera2() {
        try {
            if (camera2Session != null) camera2Session.close();
        } catch (Exception ignored) {
            /* Session already closed. */
        }
        camera2Session = null;
        try {
            if (camera2 != null) camera2.close();
        } catch (Exception ignored) {
            /* Camera2 already closed. */
        }
        camera2 = null;
        if (camera2Reader != null) {
            camera2Reader.close();
            camera2Reader = null;
        }
    }

    private void releaseSurface() {
        if (previewSurface != null) {
            previewSurface.release();
            previewSurface = null;
        }
        if (previewTexture != null) {
            previewTexture.release();
            previewTexture = null;
        }
        if (previewReader != null) {
            previewReader.close();
            previewReader = null;
        }
    }

    private void ensureThreads() {
        if (usbThread == null) {
            usbThread = new HandlerThread("EasyScopeUsb");
            usbThread.start();
            usbHandler = new Handler(usbThread.getLooper());
        }
        if (encodeThread == null) {
            encodeThread = new HandlerThread("EasyScopeUvc");
            encodeThread.start();
            encodeHandler = new Handler(encodeThread.getLooper());
        }
        if (recordThread == null) {
            recordThread = new HandlerThread("EasyScopeRecord");
            recordThread.start();
            recordHandler = new Handler(recordThread.getLooper());
        }
    }

    private void ensureMonitor() {
        Context context = getActivity() != null ? getActivity() : getContext();
        if (context == null) return;
        ensureThreads();
        if (monitor == null) {
            monitor = new USBMonitor(context, this, usbHandler);
            monitor.setDeviceFilter(new DeviceFilter(-1, -1, -1, -1, -1, null, null, null));
        }
        try {
            monitor.register();
        } catch (Exception error) {
            android.util.Log.w("EasyScope", "USBMonitor register", error);
        }
        android.util.Log.i("EasyScope", "USBMonitor registered devices=" + monitor.getDeviceList().size());
    }

    private final IFrameCallback nv21Callback = frame -> {
        if (frame == null || encodeHandler == null) return;
        ByteBuffer buffer = frame.duplicate();
        int length = buffer.remaining();
        if (length <= 0) return;
        byte[] nv21 = new byte[length];
        buffer.get(nv21);
        encodeHandler.post(() -> emitNv21(nv21));
    };

    private final IFrameCallback rawCallback = frame -> {
        if (frame == null) return;
        ByteBuffer buffer = frame.duplicate();
        int length = buffer.remaining();
        if (length < 2) return;
        byte[] data = new byte[length];
        buffer.get(data);
        int soi = indexOfSoi(data, length);
        if (soi < 0 && uvcJpegAcc.size() == 0) {
            if (nv21Fallback) return;
            nv21Fallback = true;
            mainHandler.post(() -> {
                if (camera != null && !gotJpeg) camera.setFrameCallback(nv21Callback, UVCCamera.PIXEL_FORMAT_NV21);
            });
            return;
        }
        if (soi >= 0 && uvcJpegAcc.size() > 0) uvcJpegAcc.reset();
        if (soi >= 0) uvcJpegAcc.write(data, soi, length - soi);
        else uvcJpegAcc.write(data, 0, length);
        if (uvcJpegAcc.size() > 400000) uvcJpegAcc.reset();
        byte[] acc = uvcJpegAcc.toByteArray();
        int eoi = JpegFrames.findEoi(acc, acc.length);
        if (eoi < 0) return;
        byte[] jpeg = new byte[eoi];
        System.arraycopy(acc, 0, jpeg, 0, eoi);
        uvcJpegAcc.reset();
        if (eoi < acc.length) uvcJpegAcc.write(acc, eoi, acc.length - eoi);
        if (!JpegFrames.complete(jpeg)) return;
        gotJpeg = true;
        if (encodeHandler != null) encodeHandler.post(() -> emitJpegFrame(jpeg));
    };

    private static int indexOfSoi(byte[] data, int length) {
        int max = Math.min(length - 1, 32);
        for (int i = 0; i < max; i++) {
            if ((data[i] & 0xFF) == 0xFF && (data[i + 1] & 0xFF) == 0xD8) return i;
        }
        return -1;
    }

    private void emitNv21(byte[] nv21) {
        int expected = frameWidth * frameHeight * 3 / 2;
        if (nv21.length < expected || frameWidth <= 0 || frameHeight <= 0) return;
        lastNv21At = android.os.SystemClock.elapsedRealtime();
        boolean recording = mp4Recorder.isRunning();
        if (recording) mp4Recorder.offerNv21(nv21, frameWidth, frameHeight);
        long minGap = recording ? 450 : 66;
        long now = lastNv21At;
        if (now - lastFrameAt < minGap || !encoding.compareAndSet(false, true)) return;
        lastFrameAt = now;
        try {
            YuvImage yuv = new YuvImage(nv21, ImageFormat.NV21, frameWidth, frameHeight, null);
            ByteArrayOutputStream full = new ByteArrayOutputStream();
            yuv.compressToJpeg(new Rect(0, 0, frameWidth, frameHeight), 55, full);
            emitJpeg(full.toByteArray());
        } catch (Exception ignored) {
            /* Drop a bad frame. */
        } finally {
            encoding.set(false);
        }
    }

    private void emitJpegFrame(byte[] jpeg) {
        long now = android.os.SystemClock.elapsedRealtime();
        boolean recording = mp4Recorder.isRunning();
        long minGap = recording ? 20 : 50;
        if (now - lastFrameAt < minGap) return;
        lastFrameAt = now;
        emitJpeg(jpeg);
    }

    private byte[] scaleJpeg(byte[] jpeg, int quality) {
        Bitmap decoded = android.graphics.BitmapFactory.decodeByteArray(jpeg, 0, jpeg.length);
        if (decoded == null) return jpeg;
        byte[] scaled = compressScaled(decoded, quality);
        decoded.recycle();
        return scaled == null ? jpeg : scaled;
    }

    private byte[] compressScaled(Bitmap source, int quality) {
        int targetW = Math.min(PREVIEW_MAX_WIDTH, source.getWidth());
        int targetH = Math.max(1, Math.round(source.getHeight() * (targetW / (float) source.getWidth())));
        Bitmap scaled = targetW == source.getWidth() ? source : Bitmap.createScaledBitmap(source, targetW, targetH, true);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        scaled.compress(Bitmap.CompressFormat.JPEG, quality, out);
        if (scaled != source) scaled.recycle();
        return out.toByteArray();
    }

    private void emitJpeg(byte[] jpeg) {
        if (jpeg == null || jpeg.length < 800 || !JpegFrames.hasSoi(jpeg, jpeg.length)) return;
        latestPreviewJpeg = jpeg;
        deliverStart();
        boolean recording = mp4Recorder.isRunning();
        livePreview.setBusy(recording);
        long now = android.os.SystemClock.elapsedRealtime();
        boolean haveNv21 = now - lastNv21At < 250;
        if (recording && !haveNv21) {
            mp4Recorder.offerJpeg(jpeg);
        }
        long previewGap = recording ? 40 : 50;
        if (now - lastPreviewNotifyAt < previewGap) return;
        lastPreviewNotifyAt = now;
        mainHandler.post(() -> livePreview.offerJpeg(jpeg));
    }

    @PluginMethod
    public void setPreviewLook(PluginCall call) {
        Double zoom = call.getDouble("zoom", 1d);
        Double bright = call.getDouble("brightness", 1d);
        livePreview.setLook(
            call.getInt("rotate", 0),
            Boolean.TRUE.equals(call.getBoolean("mirror", false)),
            zoom == null ? 1f : zoom.floatValue(),
            bright == null ? 1f : bright.floatValue(),
            Boolean.TRUE.equals(call.getBoolean("grayscale", false)),
            Boolean.TRUE.equals(call.getBoolean("frozen", false))
        );
        call.resolve();
    }

    private static boolean sameBytes(byte[] a, byte[] b, int n) {
        if (a == null || b == null || a.length < n || b.length < n) return false;
        for (int i = 0; i < n; i++) if (a[i] != b[i]) return false;
        return true;
    }

    private static boolean isZeroBytes(byte[] data, int length) {
        for (int i = 0; i < length; i++) if (data[i] != 0) return false;
        return true;
    }

    private void toast(String message) {
        Activity activity = getActivity();
        Context context = activity != null ? activity : getContext();
        if (context == null || message == null) return;
        mainHandler.post(() -> Toast.makeText(context, message, Toast.LENGTH_SHORT).show());
    }

    private void deliverStart() {
        PluginCall call = pendingStart;
        if (call == null) return;
        pendingStart = null;
        mainHandler.removeCallbacks(startTimeout);
        mainHandler.post(call::resolve);
    }

    private void failStart(String message) {
        lastError = message;
        mainHandler.removeCallbacks(startTimeout);
        stopUseePlus();
        livePreview.detach();
        closeCameraLocked();
        if (pendingStart != null) {
            pendingStart.reject(message);
            pendingStart = null;
        }
    }

    private void armStartTimeout() {
        mainHandler.removeCallbacks(startTimeout);
        mainHandler.postDelayed(startTimeout, 8000);
    }

    private UsbManager usbManager() {
        if (getContext() == null) return null;
        return (UsbManager) getContext().getSystemService(Context.USB_SERVICE);
    }

    private UsbDevice readDevice(Intent intent) {
        if (intent == null) return null;
        if (Build.VERSION.SDK_INT >= 33) return intent.getParcelableExtra(UsbManager.EXTRA_DEVICE, UsbDevice.class);
        return intent.getParcelableExtra(UsbManager.EXTRA_DEVICE);
    }

    private boolean shouldOpen(UsbDevice device) {
        if (device == null) return false;
        int deviceClass = device.getDeviceClass();
        if (deviceClass == UsbConstants.USB_CLASS_HUB || deviceClass == UsbConstants.USB_CLASS_HID) return false;
        String name = device.getProductName();
        return name == null || !name.toLowerCase(java.util.Locale.US).matches(".*(hub|keyboard|mouse).*");
    }

    private boolean looksLikeCamera(UsbDevice device) {
        int deviceClass = device.getDeviceClass();
        if (deviceClass == UsbConstants.USB_CLASS_VIDEO
            || deviceClass == UsbConstants.USB_CLASS_MISC
            || deviceClass == UsbConstants.USB_CLASS_VENDOR_SPEC
            || deviceClass == 0) return true;
        for (int i = 0; i < device.getInterfaceCount(); i++) {
            int cls = device.getInterface(i).getInterfaceClass();
            if (cls == UsbConstants.USB_CLASS_VIDEO
                || cls == UsbConstants.USB_CLASS_MISC
                || cls == UsbConstants.USB_CLASS_VENDOR_SPEC) return true;
        }
        return false;
    }

    private String describe(UsbDevice device) {
        if (device == null) return "none";
        String name = device.getProductName();
        return (name == null ? "unnamed" : name) + " vid=" + device.getVendorId() + " pid=" + device.getProductId() + " class=" + device.getDeviceClass();
    }

    private String ifaceSummary(UsbDevice device) {
        if (device == null) return "none";
        StringBuilder summary = new StringBuilder();
        for (int i = 0; i < device.getInterfaceCount(); i++) {
            UsbInterface iface = device.getInterface(i);
            if (summary.length() > 0) summary.append(",");
            summary.append(iface.getId()).append("/c").append(iface.getInterfaceClass()).append(".").append(iface.getInterfaceSubclass());
        }
        return summary.length() == 0 ? "0" : summary.toString();
    }

    private UsbDevice findDevice(Integer deviceId) {
        UsbManager usb = usbManager();
        if (heldDevice != null && (deviceId == null || heldDevice.getDeviceId() == deviceId)) return heldDevice;
        if (usb == null) return heldDevice;
        UsbDevice fallback = heldDevice;
        for (UsbDevice device : usb.getDeviceList().values()) {
            if (deviceId != null && device.getDeviceId() == deviceId) return device;
            if (looksLikeCamera(device)) return device;
            if (fallback == null && shouldOpen(device)) fallback = device;
        }
        return fallback;
    }

    private JSObject deviceJson(UsbDevice device, UsbManager usb) {
        JSObject item = new JSObject();
        String name = device.getProductName();
        boolean allowed = usb != null && usb.hasPermission(device);
        item.put("deviceId", device.getDeviceId());
        item.put("deviceName", device.getDeviceName());
        item.put("productName", name == null || name.isEmpty() ? (allowed ? "USB endoscope" : "supercamera — tap Allow") : name);
        item.put("vendorId", device.getVendorId());
        item.put("productId", device.getProductId());
        item.put("permission", allowed);
        return item;
    }

    private JSArray deviceArray() {
        JSArray array = new JSArray();
        UsbManager usb = usbManager();
        java.util.HashSet<Integer> seen = new java.util.HashSet<>();
        if (heldDevice != null) {
            array.put(deviceJson(heldDevice, usb));
            seen.add(heldDevice.getDeviceId());
        }
        if (usb == null) return array;
        for (UsbDevice device : usb.getDeviceList().values()) {
            if (!shouldOpen(device) || seen.contains(device.getDeviceId())) continue;
            array.put(deviceJson(device, usb));
        }
        return array;
    }

    private void notifyDevices() {
        JSObject payload = new JSObject();
        payload.put("devices", deviceArray());
        notifyListeners("devicesChanged", payload);
    }

    private Size chooseSize(List<Size> sizes) {
        if (sizes == null || sizes.isEmpty()) return null;
        Size best = null;
        long bestScore = Long.MAX_VALUE;
        for (Size size : sizes) {
            if (size.width < 320 || size.height < 240) continue;
            long score = size.width + size.height;
            score += Math.abs(size.width - 640) + Math.abs(size.height - 480);
            if (size.width > 1280) score += 4000;
            if (size.type == UVCCamera.FRAME_FORMAT_MJPEG) score -= 20000;
            if (score < bestScore) {
                bestScore = score;
                best = size;
            }
        }
        return best;
    }
}

package com.easyscope.app;

import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.ColorMatrix;
import android.graphics.ColorMatrixColorFilter;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import java.util.concurrent.atomic.AtomicBoolean;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.ImageView;

/** Draws USB frames above the WebView. Touches are forwarded so Photo/Video still work. */
final class LivePreviewHost {
    private final Handler main = new Handler(Looper.getMainLooper());
    private ImageView view;
    private WebView web;
    private Bitmap showing;
    private Bitmap pendingRecycle;
    private volatile boolean frozen;
    private volatile boolean visible;
    private volatile boolean busy;
    private long lastAcceptAt;
    private final AtomicBoolean posted = new AtomicBoolean(false);
    private int rotate;
    private boolean mirror;
    private float zoom = 1f;
    private float brightness = 1f;
    private boolean grayscale;

    void attach(Activity activity) {
        if (activity == null) return;
        main.post(() -> {
            WebView nextWeb = findWebView(activity.getWindow().getDecorView());
            if (nextWeb == null) return;
            web = nextWeb;
            ViewGroup parent = (ViewGroup) nextWeb.getParent();
            if (parent == null) return;
            if (view == null) {
                view = new ImageView(activity) {
                    @Override
                    public boolean dispatchTouchEvent(MotionEvent event) {
                        return false;
                    }

                    @Override
                    public boolean onTouchEvent(MotionEvent event) {
                        return false;
                    }
                };
                view.setScaleType(ImageView.ScaleType.FIT_CENTER);
                view.setBackgroundColor(Color.TRANSPARENT);
                view.setClickable(false);
                view.setLongClickable(false);
                view.setFocusable(false);
                view.setFocusableInTouchMode(false);
                view.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
                parent.addView(view, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                ));
            } else if (view.getParent() != parent) {
                if (view.getParent() instanceof ViewGroup) {
                    ((ViewGroup) view.getParent()).removeView(view);
                }
                parent.addView(view, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                ));
            }
            view.bringToFront();
            view.setVisibility(View.INVISIBLE);
            visible = true;
            applyLookLocked();
        });
    }

    void detach() {
        main.post(() -> {
            visible = false;
            if (view != null) {
                view.setImageBitmap(null);
                view.setVisibility(View.GONE);
            }
            recycleQuiet(showing);
            recycleQuiet(pendingRecycle);
            showing = null;
            pendingRecycle = null;
        });
    }

    void setBusy(boolean value) {
        busy = value;
    }

    void setLook(int rotateDeg, boolean mirrorX, float zoomVal, float bright, boolean gray, boolean freeze) {
        rotate = rotateDeg;
        mirror = mirrorX;
        zoom = Math.max(1f, zoomVal);
        brightness = bright;
        grayscale = gray;
        frozen = freeze;
        main.post(this::applyLookLocked);
    }

    void offerJpeg(byte[] jpeg) {
        if (frozen || jpeg == null || !JpegFrames.complete(jpeg)) return;
        long now = SystemClock.elapsedRealtime();
        if (now - lastAcceptAt < (busy ? 40 : 50)) return;
        if (!posted.compareAndSet(false, true)) return;
        lastAcceptAt = now;
        Bitmap decoded;
        try {
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inPreferredConfig = Bitmap.Config.RGB_565;
            decoded = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.length, opts);
        } catch (Throwable ignored) {
            posted.set(false);
            return;
        }
        if (decoded == null) {
            posted.set(false);
            return;
        }
        main.post(() -> {
            try {
                if (!visible || view == null || frozen) {
                    recycleQuiet(decoded);
                    return;
                }
                view.setImageBitmap(decoded);
                view.setVisibility(View.VISIBLE);
                recycleQuiet(pendingRecycle);
                pendingRecycle = showing;
                showing = decoded;
            } finally {
                posted.set(false);
            }
        });
    }

    private static void recycleQuiet(Bitmap bitmap) {
        if (bitmap == null || bitmap.isRecycled()) return;
        try {
            bitmap.recycle();
        } catch (Throwable ignored) {
            /* Already gone. */
        }
    }

    private void applyLookLocked() {
        if (view == null) return;
        view.setRotation(rotate);
        float s = zoom;
        view.setScaleX(mirror ? -s : s);
        view.setScaleY(s);
        ColorMatrix matrix = new ColorMatrix();
        if (grayscale) matrix.setSaturation(0f);
        ColorMatrix bright = new ColorMatrix(new float[] {
            brightness, 0, 0, 0, 0,
            0, brightness, 0, 0, 0,
            0, 0, brightness, 0, 0,
            0, 0, 0, 1, 0
        });
        matrix.postConcat(bright);
        view.setColorFilter(new ColorMatrixColorFilter(matrix));
    }

    private static WebView findWebView(View root) {
        if (root instanceof WebView) return (WebView) root;
        if (root instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) root;
            for (int i = 0; i < group.getChildCount(); i++) {
                WebView found = findWebView(group.getChildAt(i));
                if (found != null) return found;
            }
        }
        return null;
    }
}

package com.easyscope.app;

import android.content.Intent;
import android.graphics.Color;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbManager;
import android.media.AudioManager;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.KeyEvent;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private MediaSession shutterSession;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        SplashScreen.installSplashScreen(this);
        registerPlugin(EasyScopeDevicePlugin.class);
        registerPlugin(SavedLoginPlugin.class);
        super.onCreate(savedInstanceState);
        try {
            setVolumeControlStream(AudioManager.STREAM_MUSIC);
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().setBackgroundColor(Color.TRANSPARENT);
            }
        } catch (Throwable error) {
            Log.w("EasyScope", "webview setup", error);
        }
        startShutterSession();
        try {
            deliverUsbAttach(getIntent());
        } catch (Throwable error) {
            Log.w("EasyScope", "usb attach", error);
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        setVolumeControlStream(AudioManager.STREAM_MUSIC);
        startShutterSession();
    }

    @Override
    public void onPause() {
        if (shutterSession != null) shutterSession.setActive(false);
        super.onPause();
    }

    @Override
    public void onDestroy() {
        if (shutterSession != null) {
            shutterSession.setActive(false);
            shutterSession.release();
            shutterSession = null;
        }
        super.onDestroy();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        deliverUsbAttach(intent);
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (EasyScopeDevicePlugin.consumeKey(event)) return true;
        return super.dispatchKeyEvent(event);
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (EasyScopeDevicePlugin.consumeKey(event)) return true;
        return super.onKeyDown(keyCode, event);
    }

    @Override
    public boolean onKeyUp(int keyCode, KeyEvent event) {
        if (EasyScopeDevicePlugin.consumeKey(event)) return true;
        return super.onKeyUp(keyCode, event);
    }

    private void startShutterSession() {
        try {
            if (shutterSession == null) {
                shutterSession = new MediaSession(this, "EasyScopeShutter");
                shutterSession.setCallback(new MediaSession.Callback() {
                    @Override
                    public boolean onMediaButtonEvent(Intent mediaButtonIntent) {
                        try {
                            KeyEvent event = mediaButtonIntent.getParcelableExtra(Intent.EXTRA_KEY_EVENT);
                            if (event != null) EasyScopeDevicePlugin.consumeKey(event);
                        } catch (Throwable ignored) {
                            /* A bad media button must not close the app. */
                        }
                        return true;
                    }

                    @Override
                    public void onPlay() {
                        EasyScopeDevicePlugin.onHardwareShutter();
                    }

                    @Override
                    public void onPause() {
                        EasyScopeDevicePlugin.onHardwareShutter();
                    }
                });
                shutterSession.setPlaybackState(new PlaybackState.Builder()
                    .setActions(
                        PlaybackState.ACTION_PLAY
                            | PlaybackState.ACTION_PAUSE
                            | PlaybackState.ACTION_PLAY_PAUSE
                            | PlaybackState.ACTION_STOP
                    )
                    .setState(PlaybackState.STATE_PLAYING, 0, 1f)
                    .build());
            }
            shutterSession.setActive(true);
        } catch (Throwable error) {
            Log.w("EasyScope", "shutter session", error);
        }
    }

    private void deliverUsbAttach(Intent intent) {
        if (intent == null) return;
        if ("com.easyscope.app.USB_PERMISSION".equals(intent.getAction())) {
            EasyScopeDevicePlugin.onUsbPermission(intent);
        }
        UsbDevice device = Build.VERSION.SDK_INT >= 33
            ? intent.getParcelableExtra(UsbManager.EXTRA_DEVICE, UsbDevice.class)
            : intent.getParcelableExtra(UsbManager.EXTRA_DEVICE);
        if (device != null) EasyScopeDevicePlugin.onDeviceAttached(device);
    }
}

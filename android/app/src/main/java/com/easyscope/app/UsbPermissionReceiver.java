package com.easyscope.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Receives the system result of UsbManager.requestPermission. */
public class UsbPermissionReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        EasyScopeDevicePlugin.onUsbPermission(intent);
    }
}

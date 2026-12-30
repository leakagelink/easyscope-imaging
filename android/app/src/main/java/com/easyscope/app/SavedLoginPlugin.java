package com.easyscope.app;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import android.util.Log;
import android.webkit.JavascriptInterface;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Keeps one saved login on this phone, encrypted with a key held by the Android Keystore.
 * The file lives in no-backup storage. Calls use a direct JavaScript interface because
 * Capacitor writes plugin call data to the log in debug builds.
 */
@CapacitorPlugin(name = "SavedLogin")
public class SavedLoginPlugin extends Plugin {
    private static final String TAG = "SavedLogin";
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "hanscope_saved_login";
    private static final String CIPHER = "AES/GCM/NoPadding";

    private AtomicFile file;

    @Override
    public void load() {
        Context context = getContext().getApplicationContext();
        file = new AtomicFile(new File(context.getNoBackupFilesDir(), "saved_login.bin"));
        getBridge().getWebView().addJavascriptInterface(this, "HanScopeSavedLogin");
    }

    @JavascriptInterface
    public synchronized String read() {
        if (!file.getBaseFile().exists()) return "";
        try {
            byte[] data = file.readFully();
            int ivLength = data[0] & 0xff;
            Cipher cipher = Cipher.getInstance(CIPHER);
            cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, data, 1, ivLength));
            byte[] plain = cipher.doFinal(data, 1 + ivLength, data.length - 1 - ivLength);
            return new String(plain, StandardCharsets.UTF_8);
        } catch (Exception error) {
            Log.w(TAG, "Saved login could not be read: " + error.getClass().getSimpleName());
            clear();
            return "";
        }
    }

    @JavascriptInterface
    public synchronized boolean write(String value) {
        if (value == null || value.isEmpty()) return false;
        FileOutputStream out = null;
        try {
            Cipher cipher = Cipher.getInstance(CIPHER);
            cipher.init(Cipher.ENCRYPT_MODE, key());
            byte[] iv = cipher.getIV();
            byte[] sealed = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            out = file.startWrite();
            out.write(iv.length);
            out.write(iv);
            out.write(sealed);
            file.finishWrite(out);
            return true;
        } catch (Exception error) {
            if (out != null) file.failWrite(out);
            Log.w(TAG, "Saved login could not be written: " + error.getClass().getSimpleName());
            return false;
        }
    }

    @JavascriptInterface
    public synchronized void clear() {
        try {
            file.delete();
        } catch (Exception error) {
            Log.w(TAG, "Saved login could not be cleared: " + error.getClass().getSimpleName());
        }
    }

    private SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance(KEYSTORE);
        store.load(null);
        if (store.containsAlias(KEY_ALIAS)) {
            return (SecretKey) store.getKey(KEY_ALIAS, null);
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        generator.init(new KeyGenParameterSpec.Builder(
                KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build());
        return generator.generateKey();
    }
}

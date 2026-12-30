package com.easyscope.app;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.LinkedHashSet;

final class AlbumStore {
    private static final String PREFS = "easyscope-album";
    private static final String KEY = "uris";

    static Uri saveBytes(Context context, byte[] data, String mime) throws Exception {
        if (context == null || data == null || data.length < 32) throw new IllegalStateException("Nothing to save");
        if (mime == null || mime.isEmpty()) mime = "image/jpeg";
        boolean video = mime.startsWith("video/");
        ContentResolver resolver = context.getContentResolver();
        String name = "hanscope-" + System.currentTimeMillis() + (video ? ".mp4" : ".jpg");
        ContentValues values = new ContentValues();
        Uri collection;
        if (video) {
            values.put(MediaStore.Video.Media.DISPLAY_NAME, name);
            values.put(MediaStore.Video.Media.MIME_TYPE, mime);
            if (Build.VERSION.SDK_INT >= 29) {
                values.put(MediaStore.Video.Media.RELATIVE_PATH, Environment.DIRECTORY_MOVIES + "/HanScope");
                values.put(MediaStore.Video.Media.IS_PENDING, 1);
            }
            collection = MediaStore.Video.Media.EXTERNAL_CONTENT_URI;
        } else {
            values.put(MediaStore.Images.Media.DISPLAY_NAME, name);
            values.put(MediaStore.Images.Media.MIME_TYPE, mime.contains("png") ? "image/png" : "image/jpeg");
            if (Build.VERSION.SDK_INT >= 29) {
                values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/HanScope");
                values.put(MediaStore.Images.Media.IS_PENDING, 1);
            }
            collection = MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
        }
        Uri uri = resolver.insert(collection, values);
        if (uri == null) throw new IllegalStateException("Phone gallery did not accept the file");
        OutputStream out = resolver.openOutputStream(uri);
        if (out == null) throw new IllegalStateException("Could not write to phone gallery");
        out.write(data);
        out.close();
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues done = new ContentValues();
            if (video) done.put(MediaStore.Video.Media.IS_PENDING, 0);
            else done.put(MediaStore.Images.Media.IS_PENDING, 0);
            resolver.update(uri, done, null, null);
        }
        remember(context, uri);
        return uri;
    }

    static void remember(Context context, Uri uri) {
        if (context == null || uri == null) return;
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        LinkedHashSet<String> set = new LinkedHashSet<>(prefs.getStringSet(KEY, new LinkedHashSet<>()));
        set.add(uri.toString());
        prefs.edit().putStringSet(KEY, set).apply();
    }

    static JSArray list(Context context) throws Exception {
        JSArray items = new JSArray();
        if (context == null) return items;
        LinkedHashSet<String> seen = new LinkedHashSet<>();
        query(context, MediaStore.Images.Media.EXTERNAL_CONTENT_URI, false, seen, items);
        query(context, MediaStore.Video.Media.EXTERNAL_CONTENT_URI, true, seen, items);
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        LinkedHashSet<String> remembered = new LinkedHashSet<>(prefs.getStringSet(KEY, new LinkedHashSet<>()));
        LinkedHashSet<String> gone = new LinkedHashSet<>();
        for (String raw : remembered) {
            if (seen.contains(raw)) continue;
            Uri uri = Uri.parse(raw);
            JSObject item = fromUri(context, uri);
            if (item != null) {
                seen.add(raw);
                items.put(item);
            } else if (isGone(context, uri)) {
                gone.add(raw);
            }
        }
        if (!gone.isEmpty()) {
            LinkedHashSet<String> keep = new LinkedHashSet<>(prefs.getStringSet(KEY, new LinkedHashSet<>()));
            keep.removeAll(gone);
            prefs.edit().putStringSet(KEY, keep).apply();
        }
        return items;
    }

    /** True only when the gallery confirms the file no longer exists. */
    private static boolean isGone(Context context, Uri uri) {
        try (Cursor cursor = context.getContentResolver().query(uri, new String[] { MediaStore.MediaColumns._ID }, null, null, null)) {
            return cursor != null && cursor.getCount() == 0;
        } catch (Exception ignored) {
            return false;
        }
    }

    static JSObject read(Context context, String uriString) throws Exception {
        Uri uri = Uri.parse(uriString);
        String mime = mimeOf(context, uri);
        boolean video = mime.startsWith("video/");
        File dir = new File(context.getCacheDir(), "album");
        if (!dir.exists() && !dir.mkdirs()) throw new IllegalStateException("Could not open album cache");
        File out = new File(dir, "item-" + Math.abs(uriString.hashCode()) + (video ? ".mp4" : ".jpg"));
        try (InputStream in = context.getContentResolver().openInputStream(uri);
             OutputStream os = new FileOutputStream(out)) {
            if (in == null) throw new IllegalStateException("File is missing");
            byte[] buf = new byte[16 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
        }
        JSObject ret = new JSObject();
        ret.put("path", out.getAbsolutePath());
        ret.put("mime", mime);
        return ret;
    }

    static void delete(Context context, String uriString) {
        Uri uri = Uri.parse(uriString);
        try {
            context.getContentResolver().delete(uri, null, null);
        } catch (Exception ignored) {
            /* File may already be gone. */
        }
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        LinkedHashSet<String> set = new LinkedHashSet<>(prefs.getStringSet(KEY, new LinkedHashSet<>()));
        set.remove(uriString);
        prefs.edit().putStringSet(KEY, set).apply();
    }

    static void share(Context context, String uriString) throws Exception {
        JSObject file = read(context, uriString);
        File out = new File(file.getString("path"));
        Uri share = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", out);
        Intent intent = new Intent(Intent.ACTION_SEND);
        intent.setType(file.getString("mime"));
        intent.putExtra(Intent.EXTRA_STREAM, share);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        Intent chooser = Intent.createChooser(intent, "Share");
        chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        context.startActivity(chooser);
    }

    private static void query(Context context, Uri collection, boolean video, LinkedHashSet<String> seen, JSArray items) {
        String[] projection = video
            ? new String[] { MediaStore.Video.Media._ID, MediaStore.Video.Media.DISPLAY_NAME, MediaStore.Video.Media.DATE_ADDED, MediaStore.Video.Media.DURATION, MediaStore.Video.Media.MIME_TYPE }
            : new String[] { MediaStore.Images.Media._ID, MediaStore.Images.Media.DISPLAY_NAME, MediaStore.Images.Media.DATE_ADDED, MediaStore.Images.Media.MIME_TYPE };
        // Files saved before the rename to HanScope still carry the EasyScope name.
        String sel = MediaStore.MediaColumns.DISPLAY_NAME + " LIKE ? OR " + MediaStore.MediaColumns.DISPLAY_NAME + " LIKE ?";
        String[] args = { "hanscope-%", "easyscope-%" };
        if (Build.VERSION.SDK_INT >= 29) {
            sel += " OR " + MediaStore.MediaColumns.RELATIVE_PATH + " LIKE ? OR " + MediaStore.MediaColumns.RELATIVE_PATH + " LIKE ?";
            args = new String[] { "hanscope-%", "easyscope-%", "%HanScope%", "%EasyScope%" };
        }
        try (Cursor cursor = context.getContentResolver().query(collection, projection, sel, args, MediaStore.MediaColumns.DATE_ADDED + " DESC")) {
            if (cursor == null) return;
            while (cursor.moveToNext()) {
                long id = cursor.getLong(0);
                Uri uri = Uri.withAppendedPath(collection, String.valueOf(id));
                String key = uri.toString();
                if (!seen.add(key)) continue;
                String name = cursor.getString(1);
                long added = capturedAt(name, cursor.getLong(2) * 1000L);
                String mime = video ? cursor.getString(4) : cursor.getString(3);
                if (mime == null || mime.isEmpty()) mime = video ? "video/mp4" : "image/jpeg";
                long duration = video ? cursor.getLong(3) : 0;
                JSObject item = new JSObject();
                item.put("id", key);
                item.put("name", name == null ? "" : name);
                item.put("mime", mime);
                item.put("createdAt", added);
                item.put("durationMs", duration);
                item.put("thumb", thumb(context, uri, video));
                items.put(item);
                if (items.length() >= 400) return;
            }
        } catch (Exception ignored) {
            /* Keep listing remembered URIs if MediaStore query is blocked. */
        }
    }

    /** The file name carries the capture time in milliseconds, which pairs it with the account copy. */
    private static long capturedAt(String name, long fallback) {
        if (name == null) return fallback;
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("^(?:hanscope|easyscope)-(\\d{13})").matcher(name);
        return m.find() ? Long.parseLong(m.group(1)) : fallback;
    }

    /** Remembered files outside the name search. Files deleted elsewhere return null so no blank tile shows. */
    private static JSObject fromUri(Context context, Uri uri) {
        try {
            String mime = mimeOf(context, uri);
            boolean video = mime.startsWith("video/");
            String[] projection = video
                ? new String[] { MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.DATE_ADDED, MediaStore.Video.Media.DURATION }
                : new String[] { MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.DATE_ADDED };
            String name;
            long added;
            long duration = 0;
            try (Cursor cursor = context.getContentResolver().query(uri, projection, null, null, null)) {
                if (cursor == null || !cursor.moveToFirst()) return null;
                name = cursor.getString(0);
                added = cursor.getLong(1) * 1000L;
                if (video) duration = cursor.getLong(2);
            }
            String preview = thumb(context, uri, video);
            if (preview.isEmpty()) {
                try (InputStream in = context.getContentResolver().openInputStream(uri)) {
                    if (in == null || in.read() < 0) return null;
                }
            }
            JSObject item = new JSObject();
            item.put("id", uri.toString());
            item.put("name", name == null ? "" : name);
            item.put("mime", mime);
            item.put("createdAt", capturedAt(name, added));
            item.put("durationMs", duration);
            item.put("thumb", preview);
            return item;
        } catch (Exception ignored) {
            return null;
        }
    }

    private static String mimeOf(Context context, Uri uri) {
        String mime = context.getContentResolver().getType(uri);
        if (mime != null && !mime.isEmpty()) return mime;
        String path = uri.toString();
        return path.contains("video") || path.endsWith(".mp4") ? "video/mp4" : "image/jpeg";
    }

    private static String thumb(Context context, Uri uri, boolean video) {
        Bitmap bmp = null;
        try {
            if (video) {
                MediaMetadataRetriever retriever = new MediaMetadataRetriever();
                try {
                    retriever.setDataSource(context, uri);
                    bmp = retriever.getFrameAtTime(0);
                } finally {
                    retriever.release();
                }
            } else {
                BitmapFactory.Options opts = new BitmapFactory.Options();
                opts.inJustDecodeBounds = true;
                try (InputStream in = context.getContentResolver().openInputStream(uri)) {
                    BitmapFactory.decodeStream(in, null, opts);
                }
                int sample = 1;
                while (opts.outWidth / (sample * 2) >= 240) sample *= 2;
                opts.inJustDecodeBounds = false;
                opts.inSampleSize = sample;
                try (InputStream in = context.getContentResolver().openInputStream(uri)) {
                    bmp = BitmapFactory.decodeStream(in, null, opts);
                }
            }
            if (bmp == null) return "";
            int w = 240;
            int h = Math.max(1, Math.round(bmp.getHeight() * (w / (float) Math.max(1, bmp.getWidth()))));
            Bitmap scaled = Bitmap.createScaledBitmap(bmp, w, h, true);
            if (scaled != bmp) bmp.recycle();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            scaled.compress(Bitmap.CompressFormat.JPEG, 70, out);
            scaled.recycle();
            return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
        } catch (Exception ignored) {
            if (bmp != null) bmp.recycle();
            return "";
        }
    }
}

package dev.tropis.app;

import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.util.Log;
import androidx.annotation.RequiresApi;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

/**
 * Hands the web app what ended an earlier run, as `crash` events it reports
 * with its own telemetry (src/lib/native.ts). A process that is going down
 * cannot send anything itself.
 *
 * An uncaught exception is written to a file, with its stack. A crash in
 * native code (the web view, a library) leaves this process no time for that:
 * Android 11 and later remember that it happened, and by which signal.
 */
@CapacitorPlugin(name = "CrashReports")
public class CrashReportsPlugin extends Plugin {

    private static final String TAG = "CrashReports";
    private static final String FILE = "last-crash.json";
    /** A stack is a few KB; anything longer is not worth the upload. */
    private static final int MAX_STACK = 16 * 1024;
    private static boolean installed;

    /** Keeps every uncaught exception from now on, then lets the app end as before. */
    static synchronized void install(Context context) {
        if (installed) return; // an activity can be created again
        installed = true;
        File file = file(context);
        Thread.UncaughtExceptionHandler previous = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((thread, error) -> {
            try (FileOutputStream out = new FileOutputStream(file)) {
                JSObject crash = report(error.getClass().getName(), stack(error), System.currentTimeMillis());
                out.write(crash.toString().getBytes(StandardCharsets.UTF_8));
            } catch (Throwable failed) {
                Log.w(TAG, "The crash could not be kept", failed);
            }
            if (previous != null) previous.uncaughtException(thread, error);
        });
    }

    @Override
    public void load() {
        File file = file(getContext());
        if (file.exists()) {
            try {
                send(new JSObject(read(file)));
            } catch (Exception e) {
                Log.w(TAG, "The report of a crash could not be read", e);
            }
            file.delete();
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) sendNativeCrashes();
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private void sendNativeCrashes() {
        Context context = getContext();
        SharedPreferences seen = context.getSharedPreferences(TAG, Context.MODE_PRIVATE);
        long until = seen.getLong("until", 0);
        long newest = until;
        ActivityManager manager = context.getSystemService(ActivityManager.class);
        for (ApplicationExitInfo exit : manager.getHistoricalProcessExitReasons(null, 0, 0)) {
            newest = Math.max(newest, exit.getTimestamp());
            if (exit.getTimestamp() <= until) continue;
            if (exit.getReason() != ApplicationExitInfo.REASON_CRASH_NATIVE) continue;
            // The web view's own processes are listed as well.
            if (!context.getPackageName().equals(exit.getProcessName())) continue;
            send(report("signal " + exit.getStatus(), "", exit.getTimestamp()));
        }
        seen.edit().putLong("until", newest).apply();
    }

    private void send(JSObject crash) {
        // Kept until the web app has loaded and listens.
        notifyListeners("crash", crash, true);
    }

    private static JSObject report(String type, String stack, long at) {
        return new JSObject().put("type", type).put("stack", stack).put("at", at);
    }

    /** Where it happened. The messages are left out: they can hold user data. */
    static String stack(Throwable error) {
        StringBuilder stack = new StringBuilder();
        // A chain of causes may be a circle.
        for (int depth = 0; error != null && depth < 8; depth++, error = error.getCause()) {
            stack.append(depth == 0 ? "" : "Caused by: ").append(error.getClass().getName()).append('\n');
            for (StackTraceElement frame : error.getStackTrace()) {
                stack.append("    at ").append(frame).append('\n');
                if (stack.length() > MAX_STACK) return stack.substring(0, MAX_STACK);
            }
        }
        return stack.toString();
    }

    private static File file(Context context) {
        return new File(context.getNoBackupFilesDir(), FILE);
    }

    private static String read(File file) throws IOException {
        byte[] bytes = new byte[(int) file.length()];
        try (FileInputStream in = new FileInputStream(file)) {
            int length = in.read(bytes);
            return new String(bytes, 0, Math.max(length, 0), StandardCharsets.UTF_8);
        }
    }
}

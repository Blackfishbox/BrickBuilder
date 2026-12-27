package brickbuilder.blackfishbox.de;

import android.content.res.Configuration;
import android.os.Handler;
import android.os.Looper;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.View;
import android.widget.Toast;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.view.ViewCompat;
import com.getcapacitor.BridgeActivity;
import java.lang.ref.WeakReference;

public class MainActivity extends BridgeActivity {
    private static final long EXIT_SAVE_TIMEOUT_MS = 30_000;
    private static final long EXIT_SAVE_POLL_MS = 250;
    private static WeakReference<MainActivity> running = new WeakReference<>(null);
    private View insetContent;
    private final BackPressGate backPressGate = new BackPressGate();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private Toast exitToast;
    private boolean exitSavePending;
    private long exitSaveStartedAt;
    private boolean exitInEnglish;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(PdfExportPlugin.class);
        registerPlugin(IOFileOpenPlugin.class);
        registerPlugin(ModelSoundPlugin.class);
        super.onCreate(savedInstanceState);
        running = new WeakReference<>(this);
        SeasonalAppIcon.refresh(this);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                if (exitSavePending) return;
                // A cancelable event lets the web UI dismiss its top layer first.
                // Do not navigate WebView history or terminate during startup.
                if (getBridge() == null || getBridge().getWebView() == null) return;
                getBridge().getWebView().evaluateJavascript(
                    "(() => { if (document.readyState === 'loading') return 'handled';" +
                    " const event = new Event('brickbuilder:android-back', {cancelable:true});" +
                    " if (!window.dispatchEvent(event)) return 'handled';" +
                    " return document.documentElement.lang === 'en' ? 'en' : 'de'; })()",
                    result -> {
                        if ("\"handled\"".equals(result) || result == null || "null".equals(result)) {
                            backPressGate.reset();
                            if (exitToast != null) exitToast.cancel();
                            return;
                        }
                        if (backPressGate.shouldExit(SystemClock.elapsedRealtime())) {
                            if (exitToast != null) exitToast.cancel();
                            saveBeforeExit("\"en\"".equals(result));
                        } else {
                            if (exitToast != null) exitToast.cancel();
                            exitToast = Toast.makeText(MainActivity.this,
                                "\"en\"".equals(result) ? "Press back again to exit BrickBuilder"
                                    : "Zum Beenden von BrickBuilder erneut Zurück drücken",
                                Toast.LENGTH_SHORT);
                            exitToast.show();
                        }
                    });
            }
        });
        insetContent = findViewById(android.R.id.content);
        NativeInsets.install(getWindow(), insetContent);
    }

    /** Task of the live app window, or -1 when none exists. */
    static int runningTaskId() {
        MainActivity activity = running.get();
        return activity == null || activity.isFinishing() || activity.isDestroyed() ? -1 : activity.getTaskId();
    }

    @Override
    public void onDestroy() {
        if (running.get() == this) running.clear();
        super.onDestroy();
    }

    private void saveBeforeExit(boolean english) {
        WebView webView = getBridge() == null ? null : getBridge().getWebView();
        if (webView == null) {
            showExitSaveFailure(english);
            return;
        }

        exitSavePending = true;
        exitInEnglish = english;
        exitSaveStartedAt = SystemClock.elapsedRealtime();
        backPressGate.reset();
        exitToast = Toast.makeText(this,
            english ? "Saving the project before exit…" : "Projekt wird vor dem Beenden gespeichert…",
            Toast.LENGTH_LONG);
        exitToast.show();
        webView.evaluateJavascript(
            "(() => {" +
            " window.__brickbuilderExitSaveStatus = 'pending';" +
            " window.dispatchEvent(new CustomEvent('brickbuilder:android-before-exit', {detail: {" +
            "  saved: () => { window.__brickbuilderExitSaveStatus = 'saved'; }," +
            "  failed: () => { window.__brickbuilderExitSaveStatus = 'failed'; }" +
            " }}));" +
            " return window.__brickbuilderExitSaveStatus;" +
            "})()",
            status -> pollExitSave(webView, status));
    }

    private void pollExitSave(WebView webView, String status) {
        if (!exitSavePending) return;
        if ("\"saved\"".equals(status)) {
            exitSavePending = false;
            backPressGate.reset();
            if (exitToast != null) exitToast.cancel();
            finishAndRemoveTask();
            return;
        }
        if ("\"failed\"".equals(status) ||
            SystemClock.elapsedRealtime() - exitSaveStartedAt >= EXIT_SAVE_TIMEOUT_MS) {
            showExitSaveFailure(exitInEnglish);
            return;
        }

        mainHandler.postDelayed(() -> webView.evaluateJavascript(
            "window.__brickbuilderExitSaveStatus || 'pending'",
            nextStatus -> pollExitSave(webView, nextStatus)), EXIT_SAVE_POLL_MS);
    }

    private void showExitSaveFailure(boolean english) {
        exitSavePending = false;
        backPressGate.reset();
        if (exitToast != null) exitToast.cancel();
        exitToast = Toast.makeText(this,
            english
                ? "Could not save the project. BrickBuilder stays open; please try again."
                : "Projekt konnte nicht gespeichert werden. BrickBuilder bleibt geöffnet; bitte erneut versuchen.",
            Toast.LENGTH_LONG);
        exitToast.show();
    }

    @Override
    public void onConfigurationChanged(Configuration configuration) {
        super.onConfigurationChanged(configuration);
        requestContentInsets();
    }

    @Override
    public void onPause() {
        backPressGate.reset();
        if (exitToast != null) exitToast.cancel();
        super.onPause();
    }

    @Override
    public void onResume() {
        super.onResume();
        SeasonalAppIcon.refresh(this);
        requestContentInsets();
    }

    private void requestContentInsets() {
        if (insetContent != null) {
            insetContent.post(() -> ViewCompat.requestApplyInsets(insetContent));
        }
    }
}

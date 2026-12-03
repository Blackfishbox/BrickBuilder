package brickbuilder.blackfishbox.de;

import android.content.res.Configuration;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.View;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.core.view.ViewCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private View insetContent;
    private final BackPressGate backPressGate = new BackPressGate();
    private Toast exitToast;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(PdfExportPlugin.class);
        registerPlugin(IOFileOpenPlugin.class);
        registerPlugin(ModelSoundPlugin.class);
        super.onCreate(savedInstanceState);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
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
                            finish();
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
        requestContentInsets();
    }

    private void requestContentInsets() {
        if (insetContent != null) {
            insetContent.post(() -> ViewCompat.requestApplyInsets(insetContent));
        }
    }
}

package brickbuilder.blackfishbox.de;

import android.app.Activity;
import android.app.ActivityManager;
import android.content.Intent;
import android.os.Bundle;

/**
 * Invisible notification target. Starting MainActivity directly does not match the
 * launcher alias that owns the running task, so Android would create a second
 * instance and reload the web app. Bring the existing task forward instead.
 */
public final class NotificationOpenActivity extends Activity {
    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        int task = MainActivity.runningTaskId();
        if (task >= 0) {
            ((ActivityManager) getSystemService(ACTIVITY_SERVICE)).moveTaskToFront(task, 0);
        } else {
            Intent launch = getPackageManager().getLaunchIntentForPackage(getPackageName());
            if (launch != null) startActivity(launch);
        }
        finish();
    }
}

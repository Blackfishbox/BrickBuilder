package brickbuilder.blackfishbox.de;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import java.util.Calendar;

final class SeasonalAppIcon {
    private static final int ALARM_REQUEST_CODE = 31230;

    private SeasonalAppIcon() {}

    static boolean isSeasonalDate(int month, int day) {
        return month == Calendar.DECEMBER && day >= 1 && day <= 30;
    }

    static void refresh(Context context) {
        Context applicationContext = context.getApplicationContext();
        Calendar now = Calendar.getInstance();
        boolean seasonal = isSeasonalDate(
            now.get(Calendar.MONTH),
            now.get(Calendar.DAY_OF_MONTH)
        );

        setEnabled(applicationContext, ".DefaultMainActivity", !seasonal, true);
        setEnabled(applicationContext, ".SeasonalMainActivity", seasonal, false);
        scheduleNextRefresh(applicationContext, now);
    }

    private static void setEnabled(
        Context context,
        String aliasName,
        boolean enabled,
        boolean manifestDefault
    ) {
        PackageManager packageManager = context.getPackageManager();
        ComponentName component = new ComponentName(
            context.getPackageName(),
            context.getPackageName() + aliasName
        );
        int state = packageManager.getComponentEnabledSetting(component);
        boolean currentlyEnabled = state == PackageManager.COMPONENT_ENABLED_STATE_ENABLED
            || (state == PackageManager.COMPONENT_ENABLED_STATE_DEFAULT && manifestDefault);
        if (currentlyEnabled != enabled) {
            packageManager.setComponentEnabledSetting(
                component,
                enabled
                    ? PackageManager.COMPONENT_ENABLED_STATE_ENABLED
                    : PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                PackageManager.DONT_KILL_APP
            );
        }
    }

    private static void scheduleNextRefresh(Context context, Calendar now) {
        AlarmManager alarmManager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (alarmManager == null) return;

        Calendar nextMidnight = (Calendar) now.clone();
        nextMidnight.add(Calendar.DAY_OF_MONTH, 1);
        nextMidnight.set(Calendar.HOUR_OF_DAY, 0);
        nextMidnight.set(Calendar.MINUTE, 0);
        nextMidnight.set(Calendar.SECOND, 10);
        nextMidnight.set(Calendar.MILLISECOND, 0);

        Intent intent = new Intent(context, SeasonalAppIconReceiver.class)
            .setAction(SeasonalAppIconReceiver.ACTION_REFRESH);
        PendingIntent pendingIntent = PendingIntent.getBroadcast(
            context,
            ALARM_REQUEST_CODE,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        alarmManager.setAndAllowWhileIdle(
            AlarmManager.RTC_WAKEUP,
            nextMidnight.getTimeInMillis(),
            pendingIntent
        );
    }
}

package brickbuilder.blackfishbox.de;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public final class SeasonalAppIconReceiver extends BroadcastReceiver {
    static final String ACTION_REFRESH = "brickbuilder.blackfishbox.de.REFRESH_SEASONAL_ICON";

    @Override
    public void onReceive(Context context, Intent intent) {
        SeasonalAppIcon.refresh(context);
    }
}

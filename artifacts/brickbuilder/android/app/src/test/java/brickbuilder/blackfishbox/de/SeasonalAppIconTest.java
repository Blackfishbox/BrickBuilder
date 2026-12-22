package brickbuilder.blackfishbox.de;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.Calendar;
import org.junit.Test;

public class SeasonalAppIconTest {
    @Test public void seasonIncludesDecemberFirstThroughThirtiethEveryYear() {
        assertTrue(SeasonalAppIcon.isSeasonalDate(Calendar.DECEMBER, 1));
        assertTrue(SeasonalAppIcon.isSeasonalDate(Calendar.DECEMBER, 30));
        assertTrue(SeasonalAppIcon.isSeasonalDate(Calendar.DECEMBER, 12));
    }

    @Test public void originalIconRemainsActiveOutsideSeason() {
        assertFalse(SeasonalAppIcon.isSeasonalDate(Calendar.NOVEMBER, 30));
        assertFalse(SeasonalAppIcon.isSeasonalDate(Calendar.DECEMBER, 31));
        assertFalse(SeasonalAppIcon.isSeasonalDate(Calendar.JANUARY, 1));
    }
}

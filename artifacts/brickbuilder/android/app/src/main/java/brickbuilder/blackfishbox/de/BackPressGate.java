package brickbuilder.blackfishbox.de;

/** A consumed UI dismissal must never count as the first request to exit. */
final class BackPressGate {
    static final long WINDOW_MS = 2000;
    private long firstPress = -1;

    boolean shouldExit(long now) {
        if (firstPress >= 0 && now >= firstPress && now - firstPress < WINDOW_MS) {
            reset();
            return true;
        }
        firstPress = now;
        return false;
    }

    void reset() {
        firstPress = -1;
    }
}

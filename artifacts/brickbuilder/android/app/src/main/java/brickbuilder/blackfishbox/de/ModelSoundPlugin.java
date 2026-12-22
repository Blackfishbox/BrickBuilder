package brickbuilder.blackfishbox.de;

import android.content.res.AssetManager;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;

@CapacitorPlugin(name = "ModelSound")
public final class ModelSoundPlugin extends Plugin {
    private MediaPlayer player;
    private boolean prepared;
    private boolean loading;
    private boolean pendingPlay;
    private File cachedSound;
    private final List<PluginCall> waitingCalls = new ArrayList<>();

    @PluginMethod
    public void preload(PluginCall call) {
        getActivity().runOnUiThread(() -> prepareIfNeeded(call, false));
    }

    @PluginMethod
    public void play(PluginCall call) {
        getActivity().runOnUiThread(() -> prepareIfNeeded(call, true));
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            pendingPlay = false;
            if (player != null && prepared) {
                try {
                    if (player.isPlaying()) player.pause();
                    player.seekTo(0);
                } catch (IllegalStateException error) {
                    fail(call, error);
                    return;
                }
            }
            call.resolve();
        });
    }

    private void prepareIfNeeded(PluginCall call, boolean playWhenReady) {
        if (playWhenReady) pendingPlay = true;
        if (prepared && player != null) {
            try {
                if (playWhenReady) startFromBeginning();
                call.resolve();
            } catch (IllegalStateException error) {
                fail(call, error);
            }
            return;
        }

        waitingCalls.add(call);
        if (loading) return;
        loading = true;
        try {
            player = new MediaPlayer();
            player.setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build());
            player.setDataSource(soundFile().getAbsolutePath());
            player.setOnPreparedListener(mediaPlayer -> {
                prepared = true;
                loading = false;
                try {
                    if (pendingPlay) startFromBeginning();
                    resolveWaitingCalls();
                } catch (IllegalStateException error) {
                    failWaitingCalls(error);
                    releasePlayer();
                }
            });
            player.setOnErrorListener((mediaPlayer, what, extra) -> {
                failWaitingCalls(new IOException("Android could not decode the model loading sound."));
                releasePlayer();
                return true;
            });
            player.prepareAsync();
        } catch (Exception error) {
            failWaitingCalls(error);
            releasePlayer();
        }
    }

    private File soundFile() throws IOException {
        if (cachedSound != null && cachedSound.isFile() && cachedSound.length() > 0) return cachedSound;
        File destination = new File(getContext().getCacheDir(), "model-loaded.wav");
        File temporary = new File(getContext().getCacheDir(), "model-loaded.wav.tmp");
        AssetManager assets = getContext().getAssets();
        try (InputStream input = assets.open("public/audio/model-loaded.wav");
             FileOutputStream output = new FileOutputStream(temporary)) {
            byte[] buffer = new byte[16 * 1024];
            int length;
            while ((length = input.read(buffer)) != -1) output.write(buffer, 0, length);
        }
        if (destination.exists() && !destination.delete()) {
            throw new IOException("Could not replace the cached model loading sound.");
        }
        if (!temporary.renameTo(destination)) {
            throw new IOException("Could not cache the model loading sound.");
        }
        cachedSound = destination;
        return destination;
    }

    private void startFromBeginning() {
        if (player == null || !prepared) return;
        if (player.isPlaying()) player.pause();
        player.seekTo(0);
        player.start();
        pendingPlay = false;
    }

    private void resolveWaitingCalls() {
        for (PluginCall call : waitingCalls) call.resolve();
        waitingCalls.clear();
    }

    private void fail(PluginCall call, Exception error) {
        call.reject("The model loading sound could not be played.", error);
    }

    private void failWaitingCalls(Exception error) {
        for (PluginCall call : waitingCalls) fail(call, error);
        waitingCalls.clear();
    }

    private void releasePlayer() {
        if (player != null) {
            player.release();
            player = null;
        }
        prepared = false;
        loading = false;
        pendingPlay = false;
    }

    @Override
    protected void handleOnDestroy() {
        releasePlayer();
        super.handleOnDestroy();
    }
}

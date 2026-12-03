"""Exercise the native exit window without requiring an emulator or Android SDK."""
import pathlib
import shutil
import subprocess
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
JAVA = ROOT / "artifacts/brickbuilder-mobile/android/app/src/main/java/brickbuilder/blackfishbox/de"


class BackNavigationTest(unittest.TestCase):
    def test_native_exit_window_and_consumed_press_reset(self):
        self.assertIsNotNone(shutil.which("javac"), "JDK is required for Android navigation checks")
        with tempfile.TemporaryDirectory() as directory:
            output = pathlib.Path(directory)
            harness = output / "BackPressGateTest.java"
            harness.write_text("""
package brickbuilder.blackfishbox.de;
public class BackPressGateTest {
    static void check(boolean value) { if (!value) throw new AssertionError(); }
    public static void main(String[] args) {
        BackPressGate gate = new BackPressGate();
        check(!gate.shouldExit(0));
        check(gate.shouldExit(1000));
        check(!gate.shouldExit(2000));
        check(!gate.shouldExit(4000)); // At the boundary, prompt again.
        check(gate.shouldExit(4001));
        check(!gate.shouldExit(5000));
        gate.reset(); // Closing help/menu or leaving the activity resets the sequence.
        check(!gate.shouldExit(5001));
        check(gate.shouldExit(6000));
    }
}
""", encoding="utf-8")
            subprocess.run(["javac", "-d", str(output), str(JAVA / "BackPressGate.java"), str(harness)], check=True)
            subprocess.run(["java", "-cp", str(output), "brickbuilder.blackfishbox.de.BackPressGateTest"], check=True)

    def test_activity_routes_back_through_web_ui_and_uses_native_toast(self):
        activity = (JAVA / "MainActivity.java").read_text(encoding="utf-8")
        self.assertIn("getOnBackPressedDispatcher().addCallback", activity)
        self.assertIn("brickbuilder:android-back", activity)
        self.assertIn("cancelable:true", activity)
        self.assertIn("Toast.LENGTH_SHORT", activity)
        self.assertIn("SystemClock.elapsedRealtime()", activity)
        self.assertIn('document.documentElement.lang', activity)
        self.assertIn("backPressGate.reset()", activity)


if __name__ == "__main__":
    unittest.main()

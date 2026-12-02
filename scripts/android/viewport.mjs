/**
 * Keep the Android WebView inside the system bars and cutouts. NativeInsets
 * owns system-bar padding; viewport-fit=cover would extend the viewport beneath
 * those insets and make the available workspace geometry inconsistent.
 */
export function renderAndroidViewport(html) {
  const marker = "viewport-fit=cover";
  if (html.split(marker).length !== 2) {
    throw new Error("Expected exactly one viewport-fit=cover in the Android HTML.");
  }
  return html.replace(marker, "viewport-fit=contain");
}

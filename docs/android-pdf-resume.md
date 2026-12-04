# Resuming Android instruction PDF exports

Normal and Studio-layout instruction PDF exports retain completed render work
in the application's private **Data** directory, not Android's evictable cache
directory. Closing the app, force-stopping it or losing its process does not
intentionally discard that work. Uninstalling the app or clearing its data does.
The data stays on the device; Android backup is disabled for the application.

## Automatic reuse

Start the export again for the same model. Compatible rendered model images,
part thumbnails and callout images are read from disk rather than rendered again.
This preserves their original pixels and resolution. Vector text, page layout,
licensing appendices and the final PDF container are rebuilt, not flattened into
page screenshots. Progress can stay at its saved value during this reconstruction.

Models are separated by their stable project IDs, not their displayed names.
Compatibility also includes model and instruction content, original Studio ZIP
content, geometry packages, normal versus Studio layout, language, highlighting,
fading, branding, the page-limit policy and the installed application build.
Project save timestamps do not invalidate otherwise identical work.

Changing incompatible inputs starts a separate render variant without deleting
old completed work. A successful save clears all variants for that model, never
the cache of another model. There is no automatic age-based eviction.

## Saving and starting over

Android instruction PDFs use the system **Save as** document picker. Only a
successful destination write, including closing its stream, confirms the save.
An ordinary share chooser cannot provide this guarantee and is not used to
decide whether to discard render work. Cancelling the picker or a write failure
retains the render cache.

When saved render work exists for the current model, the instruction view offers
a checkbox to start the next export from scratch. It is unchecked by default
and hidden when no cache exists. Choosing it discards that model's render cache
when the next export starts.

Each image is written in bounded bridge chunks to a unique temporary file and
renamed only after completion. Completed work is committed before its progress
is reported. Interrupted temporary files and invalid image records are not
reused; earlier committed records remain available on storage errors.

## Verification

Automated coverage includes a real PDF reconstruction after an interrupted
render, fresh cache instances, model/settings isolation, atomic-write failures,
cancellation, duplicate requests, native-save outcomes and restart controls.
The native picker and process-death behavior still require installed-device
verification:

1. Begin a multi-page export and wait for several pages to complete.
2. Force-stop BrickBuilder, reopen the same project and export with unchanged
   settings. Check that previous render work is reused and missing work completes.
3. Cancel **Save as**, then export again. The cache must remain available.
4. Save the PDF successfully. The restart checkbox must disappear, and the next
   export must render from scratch.
5. Interrupt exports of two different projects. Saving one must leave the
   other's work untouched.
6. Select the restart checkbox and export. Confirm that rendering starts fresh.

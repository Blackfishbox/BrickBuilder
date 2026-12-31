# BrickBuilder application icon

The transparent PNGs use the user-supplied BrickBuilder logo. The source artwork
already contains alpha transparency, which is preserved in every generated size.
This is not a trademark clearance or an assertion of affiliation.

- `brickbuilder-512.png`: 512 × 512 RGBA master for the generated Android icon variants.
- `brickbuilder-192.png`: 192 × 192 version of the same artwork.

The PWA manifest and browser icons use the copies in `public/app-icons/`, because
some web servers reserve the `/icons/` path. This folder is therefore not part of
the offline precache. Seasonal variants follow the same sizes.

Android launcher foregrounds are generated from the same master in each density
folder. Adaptive launcher backgrounds are transparent, and the foreground keeps
padding for launcher masks. Some launchers may still apply their own icon styling.

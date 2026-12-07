# Cobalt Theodolite — G0910

Physics · Easy · Team T174

Set inside deep-crust cobalt mines, this 2D physics challenge has players sight
transit scopes across cobalt-alloy theodolite stations.

## Play

Open `index.html` in a browser, or serve the folder statically:

```
python -m http.server 8000
```

Controls: drag inside the scope to swing the transit, scroll to change elevation,
or use the arrow keys (`Shift` = coarse). `Space` restarts after a round.

## Rules

- Six cobalt seams must be logged before the 120-second survey window closes.
- Put a seam inside the centre reticle and hold it there for about 1.2 seconds.
- The transit drifts constantly, so the crosshair has to be corrected while holding.
- Each sighting scores 120–300 points depending on how centred it was.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | HUD, scope canvas, sighting log |
| `styles.css` | Scope chrome and readouts |
| `game.js` | Azimuth/elevation camera, hold-to-lock logic, rendering |

## Implementation notes

- The world is drawn relative to the transit's azimuth/elevation, so panning is
  a camera offset rather than moving the target.
- Azimuth wrapping uses a degree-based `wrap180`, keeping the reticle coherent
  across the 0°/360° seam.

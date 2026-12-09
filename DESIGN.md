# Dungeon Map — Line Styling

## Route overlay

Draw route lines on the Canvas 2D overlay with round caps and joins. Widths and dash lengths are in CSS pixels. Draw contiguous segments of the same style as one path so the dash pattern stays continuous. Paint lower runs first so upper routes cross over them.

| Line | Color | Width | Dash pattern |
| --- | --- | --- | --- |
| Main route | Mauve `C.mauve` `#cba6f7` over crust `C.crust` `#11111b` | 3.5 over 7 | Solid |
| BRD lower route | Sapphire `C.sapph` `#74c7ec` over crust `#11111b` | 3.5 over 7 | Solid |
| Side route | Lavender `C.lav` `#b4befe` | 2 | `[6, 5]` |
| Gap or break | Overlay 2 `C.o2` `#9399b2` | 2.5 | `[0.5, 6]` |
| Lava | Peach `C.peach` `#fab387` | 2.5 | `[2, 6]` |
| Faded floor or area | Mauve `#cba6f7` | 2 | Solid |
| Selected route leg | Mauve `#cba6f7` with a same-color shadow, blur 8 | 4.5 | Solid |
| Focused stop’s spawn leader | Flamingo `C.flamingo` `#f2cdcd` | 1.2 | `[3, 3]` |

## Visibility and emphasis

- With a floor or area selected, widen the main and BRD lower strokes to 5 px over a 10 px casing. Apply the same dash pattern to both passes.
- For main and lower runs under another level or crossing, use `[5, 5]` dashes at 55% of base opacity. For those runs occluded by geometry, use `[3, 5]` at 35%. Side routes use 70% of base opacity and keep their dash pattern when occluded, with the same additional 35% multiplier.
- Skip hidden runs. Faded runs use the ghost opacity, which defaults to 35% with a 250 ms floor or area fade. Stop focus sets the base route opacity to 25%. In BRD the focused stop’s level stays at full base opacity.
- In BRD, draw filled triangles in the line color on visible main, lower, and side runs. Place the first arrow 26 px along each run and repeat every 78 px. Draw the selected leg after the route runs at full opacity.
- Draw spawn leaders only for the focused stop when spawn points are enabled and the spawn marker is more than 16 px from the stop marker. These lines show name-based associations with Classic reference markers.

See [the route renderer](src/main.ts#L492), [spawn leaders](src/main.ts#L666), and [direction arrows](src/main.ts#L769).

## Debug viewer

Use a Three.js `LineBasicMaterial` with white `#ffffff` for the main route, magenta `#ff66ff` for side routes, and orange `#ff8800` for gaps. Gaps take precedence. Enable depth testing by default and disable it in X-ray mode. See [the debug route renderer](src/debug.ts#L44).

## Build check

`npm run build` runs the [route style check](build/check-route-style.ts) after bundling. It randomly samples 10% of the route segments per bundled map, rounding up, and compares the route renderer’s Canvas stroke commands with the table above. Fixed cases cover occlusion, fading, and floor or area emphasis on every build, including builds with no exported maps.

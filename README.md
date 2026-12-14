# Home Assistant Snow Detection

This small program will, at a configurable interval, download a static image from a given camera URL that's capable of producing static images.

It'll then mask a configurable area from the downloaded image and analyze that area for the presence or absence of snow.

It'll then report back to HA (**Home Assistant**) whether snow is present or not via an API call to update a configurable `input_boolean` entity (`on` or `off`).


## How to Setup & Run

1. Create a new `input_boolean` entity in HA -> Devices & Services -> Helpers ->  Toggle (note its ID)
2. Copy the `setenv.template.sh` file to `setenv.sh`
3. Edit the contents of `setenv.sh` to have it match your environment specifics
4. Source the `setenv.sh` file to setup your environment variables
5. Run the app using `node index.js`
      or optionally use the `docker.sh` script to build Docker image + container


## How Detection Works

Each pixel inside the polygon counts as snow when its brightness is at least `SNOW_RELATIVE_BRIGHTNESS` times the scene's white level (the brightest 5% of the frame, i.e. the surrounding snow) and at least `SNOW_MIN_BRIGHTNESS`. Because the threshold follows the scene, the same values work in daylight, porch-lit night and IR night vision.

Snow is reported when at least `SNOW_RATIO_THRESHOLD` of the polygon's pixels count as snow and, if `SNOW_REFERENCE_POLYGON_POINTS` is set, the median brightness of that reference area (open ground beside the observed area, which gets snow whenever it does) is at least `SNOW_REFERENCE_MIN_RATIO` times the observed area's median. Snow on the observed area can't be brighter than the snow next to it, whereas a wet surface reflecting the sky is brighter than bare ground, and the reported state only changes after `SNOW_CONFIRMATION_CHECKS` consecutive checks agree.


## Validating Threshold Changes

With `SNAPSHOT_LOGGING_ENABLED="true"` the app saves every snapshot. To re-run detection over saved snapshots (no camera access, no HA update) and see what each one would have reported:

```
source setenv.sh
SNAPSHOT_LOGGING_ENABLED=false node replay.js ./snapshots
```

#!/bin/bash

# should be run using `source setenv.sh` so that the environment variables are set in the current shell session

echo Setting environment variables for Docker container

# app behavior configuration
export SNAPSHOT_LOGGING_ENABLED="false"
export DRY_RUN_SKIP_HA_UPDATE="false"
export SNAPSHOT_DIR="./snapshots"

# configuration for camera feed serving static image snapshots
export SNAPSHOT_URL="http://<camera ip address>/cgi-bin/snapshot.cgi?channel=3"
export SNAPSHOT_URL_USERNAME="<camera username>"
export SNAPSHOT_URL_PASSWORD="<camera password>"

# polygon points around the observed area for snow detection, in the format of [[x1,y1],[x2,y2],...]
# order matters (clockwise from top-left corner)
export POLYGON_POINTS="[[438,324],[636,230],[650,250],[644,268],[468,390]]"

# a pixel counts as snow when its brightness is at least SNOW_RELATIVE_BRIGHTNESS x the scene's white level
# (brightest 5% of the frame, i.e. the surrounding snow) AND at least SNOW_MIN_BRIGHTNESS (0-255)
# being relative to the scene, the same values work in daylight, porch-lit night and IR night vision
export SNOW_RELATIVE_BRIGHTNESS="0.6"
export SNOW_MIN_BRIGHTNESS="90"

# optional polygon over open ground next to the observed area, under the same sky (gravel bed between planters and mat);
# snow is only reported when the observed area is not bluer than it by more than SNOW_REFERENCE_MAX_BLUE_SHIFT, which
# rejects a wet mat mirroring the sky (snow takes the colour of the light falling on both areas) (unset to disable)
export SNOW_REFERENCE_POLYGON_POINTS="[[445,275],[600,220],[600,234],[445,292]]"
export SNOW_REFERENCE_MAX_BLUE_SHIFT="0.10"

# value between 0-1, the minimum ratio of bright pixels to total pixels in the observed area to consider snow presence
export SNOW_RATIO_THRESHOLD="0.12"

# number of consecutive checks that must agree before the reported snow state changes (filters out one-off readings)
export SNOW_CONFIRMATION_CHECKS="2"

# number of minutes to check for snow presence and update Home Assistant state
export CHECK_INTERVAL_MINUTES=15

# configuration for Home Assistant API
export HA_URL="http://<ha ip address>:8123"
export HA_TOKEN="<ha long lived access token>"
export HA_ENTITY_ID="input_boolean.<ha entity id to update>"

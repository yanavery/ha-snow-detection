import sharp from  "sharp";
import path from "path";
import fs from "fs/promises";
import { pathToFileURL } from "url";
import DigestClient from "digest-fetch";

const VERSION = "0.0.9";

// Application configuration
const SNAPSHOT_LOGGING_ENABLED = process.env.SNAPSHOT_LOGGING_ENABLED === "true";
const DRY_RUN_SKIP_HA_UPDATE = process.env.DRY_RUN_SKIP_HA_UPDATE === "true";

// Local snapshot storage directory (for debugging and historical reference)
const SNAPSHOT_DIR = process.env.SNAPSHOT_DIR;

// Camera configuration
const SNAPSHOT_URL = process.env.SNAPSHOT_URL;
const SNAPSHOT_URL_USERNAME = process.env.SNAPSHOT_URL_USERNAME;
const SNAPSHOT_URL_PASSWORD = process.env.SNAPSHOT_URL_PASSWORD;

// Polygon points to observe for snow presence (order matters, clockwise from top-left corner)
const POLYGON_POINTS = JSON.parse(process.env.POLYGON_POINTS);

// Snow detection thresholds
// A pixel counts as snow when it is at least SNOW_RELATIVE_BRIGHTNESS times the scene's white level (the 95th
// percentile brightness of the whole frame, i.e. the surrounding snow / brightest surfaces) AND at least
// SNOW_MIN_BRIGHTNESS. Being relative, the same values work in daylight, porch-lit night and IR night vision.
const SNOW_RELATIVE_BRIGHTNESS = Number(process.env.SNOW_RELATIVE_BRIGHTNESS ?? 0.6); // 0-1
const SNOW_MIN_BRIGHTNESS = Number(process.env.SNOW_MIN_BRIGHTNESS ?? 90); // 0-255, guards against very dark scenes
const SNOW_RATIO_THRESHOLD = Number(process.env.SNOW_RATIO_THRESHOLD ?? 0.12); // 0.12 = 12%

// Optional polygon over open ground next to the observed area, under the same sky (e.g. the gravel bed beside the
// mat). Snow is only reported when the observed area is not bluer than this area by more than
// SNOW_REFERENCE_MAX_BLUE_SHIFT: snow takes the colour of the light falling on both areas, whereas a wet surface
// mirrors the sky and turns markedly bluer. Colourless (IR) frames always pass. Leave unset to disable.
const SNOW_REFERENCE_POLYGON_POINTS = process.env.SNOW_REFERENCE_POLYGON_POINTS ? JSON.parse(process.env.SNOW_REFERENCE_POLYGON_POINTS) : null;
const SNOW_REFERENCE_MAX_BLUE_SHIFT = Number(process.env.SNOW_REFERENCE_MAX_BLUE_SHIFT ?? 0.10);

// Number of consecutive checks that must agree before the reported state flips (filters out one-off readings)
const SNOW_CONFIRMATION_CHECKS = Number(process.env.SNOW_CONFIRMATION_CHECKS ?? 2);

// Percentile of the frame's brightness used as the scene's white level
const WHITE_LEVEL_PERCENTILE = 0.95;

// Home Assistant configuration
const HA_URL = process.env.HA_URL;
const HA_TOKEN = process.env.HA_TOKEN;
const HA_ENTITY_ID = process.env.HA_ENTITY_ID;

// Frequency of snow check and HA refresh (in minutes)
const CHECK_INTERVAL_MINUTES = process.env.CHECK_INTERVAL_MINUTES;

/**
 * Build SVG polygon mask
 */
function buildMaskSVG(width, height, points) {
  const pointsStr = points.map(p => `${p[0]},${p[1]}`).join(" ");
  return `
    <svg width="${width}" height="${height}">
      <polygon points="${pointsStr}" fill="white"/>
    </svg>
  `;
}

/**
 * Retrieve snapshot image from camera feed
 */
async function retrieveSnapshot() {
  console.log(`Fetching snapshot from '${SNAPSHOT_URL}'`);

  const client = new DigestClient(SNAPSHOT_URL_USERNAME, SNAPSHOT_URL_PASSWORD);

  try {
    const res = await client.fetch(SNAPSHOT_URL);

    if (!res.ok) {
      throw new Error(`Snapshot retrieval failed: ${res.status} ${res.statusText}`);
    }

    const snapshot = Buffer.from(await res.arrayBuffer());
    return sharp(snapshot);

  } catch (err) {
    console.error("Snapshot retrieval failed:", err.message);
    throw err;
  }
}

/**
 * Create snapshot folder
 */
async function createSnapshotFolder() {
  if (!SNAPSHOT_LOGGING_ENABLED) return;

  await fs.mkdir(SNAPSHOT_DIR, { recursive: true });

  console.log(`Retrieved snapshots will be stored to '${SNAPSHOT_DIR}'`);
}

/**
 * Save image to disk using time stamped filename
 */
async function saveImage(img, type, timestamp) {
  if (!SNAPSHOT_LOGGING_ENABLED) return;

  const imagePath = path.join(SNAPSHOT_DIR, `${timestamp}-${type}.jpg`);

  console.log(`Saving ${type} image to '${imagePath}'`);

  const jpegBuffer = await img.jpeg().toBuffer();
  await fs.writeFile(imagePath, jpegBuffer);
}

/**
 * Create mask image from polygon points
 */
async function createMaskImage(width, height, points) {
  console.log(`Creating ${width}x${height} mask image from polygon points`);

  return sharp(Buffer.from(buildMaskSVG(width, height, points)))
    .resize(width, height)
    .grayscale();
}

/**
 * Average blue tint of the pixels inside the given mask: (blue - red) relative to the pixel's brightness.
 * 0 for neutral (and IR) pixels, positive when bluish, negative when warm.
 */
function calculateBlueTint(colorBuffer, channels, maskBuffer) {
  if (channels < 3) return 0;

  let total = 0;
  let count = 0;
  for (let i = 0; i < maskBuffer.length; i++) {
    if (maskBuffer[i] > 0) {
      const r = colorBuffer[i * channels];
      const g = colorBuffer[i * channels + 1];
      const b = colorBuffer[i * channels + 2];
      total += (b - r) / Math.max((r + g + b) / 3, 1);
      count++;
    }
  }
  return count > 0 ? total / count : 0;
}

/**
 * Determine the scene's white level: the brightness reached by the brightest few percent of the frame.
 * When snow is on the ground this is the snow around the observed area, whatever the lighting
 * (daylight, porch light or IR night vision), so snow on the observed area is expected near this level.
 */
function calculateWhiteLevel(grayBuffer) {
  const histogram = new Array(256).fill(0);
  for (const gray of grayBuffer) histogram[gray]++;

  const target = grayBuffer.length * WHITE_LEVEL_PERCENTILE;
  let cumulative = 0;
  for (let level = 0; level < 256; level++) {
    cumulative += histogram[level];
    if (cumulative >= target) return level;
  }
  return 255;
}

async function calculateBrightnessData(grayBuffer, imgMask, width, height, brightnessThreshold) {
  console.log("Calculating brightness data");

  const maskBuffer = await imgMask.raw().toBuffer();

  if (grayBuffer.length !== maskBuffer.length) {
    throw new Error(
      `Buffer size mismatch in debug image: grayBuffer=${grayBuffer.length}, maskBuffer=${maskBuffer.length}`
    );
  }

  const outBuffer = Buffer.alloc(width * height * 3);

  let grandTotal = 0;
  let total = 0;
  let bright = 0;

  for (let i = 0; i < grayBuffer.length; i++) {
    grandTotal++;

    const gray = grayBuffer[i];
    const mask = maskBuffer[i];

    const outIndex = i * 3;

    // Only count pixels inside the mask
    if (mask > 0) {
      total++;

      if (gray >= brightnessThreshold) {
        bright++;

        // paint red
        outBuffer[outIndex] = 255;
        outBuffer[outIndex + 1] = 0;
        outBuffer[outIndex + 2] = 0;
        continue;
      }
    }

    // default: grayscale pixel
    outBuffer[outIndex] = gray;
    outBuffer[outIndex + 1] = gray;
    outBuffer[outIndex + 2] = gray;
  }

  const imgBright = sharp(outBuffer, {
    raw: {
      width,
      height,
      channels: 3,
    },
  });

  return {
    imgBright,
    grandTotal,
    totalWithinMask: total,
    brightWithinMask: bright,
  };
}

/**
 * Create greyscale version of given image
 */
async function createGreyscaleImage(img) {
  console.log(`Creating greyscale image from snapshot`);

  return img.clone().grayscale();
}

/**
 * Update Home Assistant entity with snow detection result
 */
async function updateHA(snowDetected) {
  if (DRY_RUN_SKIP_HA_UPDATE) return;

  const url = `${HA_URL}/api/states/${HA_ENTITY_ID}`;

  console.log(`Updating HA @ '${url}' ===> ${snowDetected ? "on" : "off"}`);

  const payload = {
    state: snowDetected ? "on" : "off",
  };

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${HA_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`HA update failed: ${res.status} ${res.statusText} - ${text}`);
    }
  } catch (err) {
    console.error("HA update failed:", err.message);
    throw err;
  }
}

/**
 * Analyze a snapshot for snow presence within the masked area (single reading, not yet confirmed)
 */
export async function analyzeSnapshot(imgSnaphot, timestamp) {
  const metadata = await imgSnaphot.metadata();

  const imgGrey = await createGreyscaleImage(imgSnaphot);
  await saveImage(imgGrey.clone(), 'greyscale', timestamp);

  const imgMask = await createMaskImage(metadata.width, metadata.height, POLYGON_POINTS);
  await saveImage(imgMask.clone(), 'mask', timestamp);

  const grayBuffer = await imgGrey.clone().raw().toBuffer();

  const whiteLevel = calculateWhiteLevel(grayBuffer);
  const effectiveThreshold = Math.max(SNOW_MIN_BRIGHTNESS, Math.round(whiteLevel * SNOW_RELATIVE_BRIGHTNESS));
  console.log(`Scene white level=${whiteLevel} ===> snow brightness threshold=${effectiveThreshold}`);

  const brightData = await calculateBrightnessData(
    grayBuffer,
    imgMask,
    metadata.width,
    metadata.height,
    effectiveThreshold
  );
  await saveImage(brightData.imgBright.clone(), "bright", timestamp);

  const ratio = brightData.totalWithinMask > 0 ? brightData.brightWithinMask / brightData.totalWithinMask : 0;
  console.log(`Pixel count total='${brightData.grandTotal}' totalWithinMask='${brightData.totalWithinMask}' brightWithinMask=${brightData.brightWithinMask} ratio='${ratio.toFixed(4)}'`);

  let blueShift = null;
  if (SNOW_REFERENCE_POLYGON_POINTS) {
    const { data: colorBuffer, info } = await imgSnaphot.clone().removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const imgReferenceMask = await createMaskImage(metadata.width, metadata.height, SNOW_REFERENCE_POLYGON_POINTS);
    const observedTint = calculateBlueTint(colorBuffer, info.channels, await imgMask.clone().raw().toBuffer());
    const referenceTint = calculateBlueTint(colorBuffer, info.channels, await imgReferenceMask.raw().toBuffer());
    blueShift = observedTint - referenceTint;
    console.log(`Observed area tint=${observedTint.toFixed(3)} reference area tint=${referenceTint.toFixed(3)} ===> blueShift='${blueShift.toFixed(3)}' (max ${SNOW_REFERENCE_MAX_BLUE_SHIFT})`);
  }

  const snowDetected = ratio >= SNOW_RATIO_THRESHOLD && (blueShift === null || blueShift <= SNOW_REFERENCE_MAX_BLUE_SHIFT);
  console.log(`Bright pixel threshold='${SNOW_RATIO_THRESHOLD}' ===> snowDetected = ${snowDetected}`);

  return { whiteLevel, effectiveThreshold, ratio, blueShift, snowDetected };
}

/**
 * Only flip the reported state once SNOW_CONFIRMATION_CHECKS consecutive readings agree on the new state
 */
let confirmedSnow = false;
let disagreeingChecks = 0;

export function confirmSnow(snowDetected) {
  if (snowDetected === confirmedSnow) {
    disagreeingChecks = 0;
  } else if (++disagreeingChecks >= SNOW_CONFIRMATION_CHECKS) {
    confirmedSnow = snowDetected;
    disagreeingChecks = 0;
  }

  console.log(`Confirmation: reading=${snowDetected} (${disagreeingChecks}/${SNOW_CONFIRMATION_CHECKS} towards change) ===> confirmedSnow = ${confirmedSnow}`);
  return confirmedSnow;
}

/**
 * Check for snow in the masked image and update Home Assistant with result
 */
async function checkSnow() {
  console.log("Snow detection begin");

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");

  try {
    const imgSnaphot = await retrieveSnapshot();
    await saveImage(imgSnaphot.clone(), 'snapshot', timestamp);

    const { snowDetected } = await analyzeSnapshot(imgSnaphot, timestamp);

    await updateHA(confirmSnow(snowDetected));
  } catch (err) {
    console.error("checkSnow failed:", err.message);
  }

  console.log("Snow detection complete");
}

async function main() {
  console.log(`Snow Detection v${VERSION} starting ...`);
  console.log(`Snow presence will be checked every ${CHECK_INTERVAL_MINUTES} minute(s)`);
  console.log(`Snow brightness: ${SNOW_RELATIVE_BRIGHTNESS} x scene white level (min ${SNOW_MIN_BRIGHTNESS}), Snow ratio threshold: ${SNOW_RATIO_THRESHOLD}, Confirmation checks: ${SNOW_CONFIRMATION_CHECKS}`);
  console.log(`Polygon points: ${JSON.stringify(POLYGON_POINTS)}`);
  console.log(`Reference polygon points: ${SNOW_REFERENCE_POLYGON_POINTS ? JSON.stringify(SNOW_REFERENCE_POLYGON_POINTS) : "none (reference check disabled)"}, max blue shift: ${SNOW_REFERENCE_MAX_BLUE_SHIFT}`);

  await createSnapshotFolder();
  await checkSnow();

  setInterval(checkSnow, CHECK_INTERVAL_MINUTES * 60 * 1000);
}

// Only start the polling loop when run directly (not when imported, e.g. by replay.js)
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}

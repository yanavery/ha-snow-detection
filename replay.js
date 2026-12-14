import sharp from "sharp";
import path from "path";
import fs from "fs/promises";
import { analyzeSnapshot, confirmSnow } from "./index.js";

// Re-run snow detection over previously saved snapshots (no camera, no HA update) to validate threshold changes.
// Usage: source setenv.sh && SNAPSHOT_LOGGING_ENABLED=false node replay.js <snapshot folder>

const dir = process.argv[2];

if (!dir) {
  console.error("Usage: node replay.js <snapshot folder>");
  process.exit(1);
}

const files = (await fs.readdir(dir)).filter(f => f.endsWith("-snapshot.jpg")).sort();
const results = [];

// Silence the per-step logging of the detection code, only the summary table matters here
const log = console.log;
console.log = () => {};

for (const file of files) {
  const timestamp = file.replace("-snapshot.jpg", "");
  const reading = await analyzeSnapshot(sharp(path.join(dir, file)), timestamp);
  results.push({ timestamp, ...reading, confirmed: confirmSnow(reading.snowDetected) });
}

console.log = log;

console.log("timestamp                  white  thresh   ratio  refRatio  reading  confirmed");
for (const r of results) {
  console.log(
    `${r.timestamp.padEnd(26)} ${String(r.whiteLevel).padStart(5)} ${String(r.effectiveThreshold).padStart(7)} ${r.ratio.toFixed(4).padStart(7)}  ${(r.referenceRatio === null ? "-" : r.referenceRatio.toFixed(2)).padStart(8)}  ${String(r.snowDetected).padEnd(7)}  ${r.confirmed ? "ON" : "off"}`
  );
}

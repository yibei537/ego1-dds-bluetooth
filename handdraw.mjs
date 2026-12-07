export const POINTS = 256;

export function interpolateStroke(points, from, to) {
  const count = Math.abs(to.index - from.index);
  const direction = Math.sign(to.index - from.index);
  if (count === 0) {
    points[to.index] = to.level;
    return;
  }
  for (let step = 0; step <= count; step++) {
    points[from.index + direction * step] =
      from.level + (to.level - from.level) * step / count;
  }
}

export function digitize(points) {
  const first = points.findIndex(Number.isFinite);
  let last = points.length - 1;
  while (last >= 0 && !Number.isFinite(points[last])) last--;
  if (first < 0 || first === last) throw new Error("请沿横轴画出一段波形。");
  const complete = points.slice();
  complete.fill(points[first], 0, first);
  complete.fill(points[last], last + 1);
  let left = first;
  for (let right = first + 1; right <= last; right++) {
    if (!Number.isFinite(complete[right])) continue;
    for (let i = left + 1; i < right; i++) {
      complete[i] = complete[left] + (complete[right] - complete[left]) * (i - left) / (right - left);
    }
    left = right;
  }
  const min = Math.min(...complete);
  const span = Math.max(...complete) - min;
  return Uint8Array.from(complete, value => span === 0 ? 128 : Math.round((value - min) * 255 / span));
}

function crc16(samples) {
  let crc = 0xffff;
  for (const value of samples) {
    crc ^= value << 8;
    for (let i = 0; i < 8; i++) {
      crc = ((crc << 1) ^ ((crc & 0x8000) ? 0x1021 : 0)) & 0xffff;
    }
  }
  return crc;
}

function hex(value, width) {
  return value.toString(16).toUpperCase().padStart(width, "0");
}

export function drawingFrames(samples) {
  if (!(samples instanceof Uint8Array) || samples.length !== POINTS) {
    throw new RangeError("需要一个 256 点的完整周期。");
  }
  const frames = ["\nU\n"];
  for (let i = 0; i < samples.length; i += 4) {
    frames.push("Q" + hex(i / 4, 2) + Array.from(samples.slice(i, i + 4), v => hex(v, 2)).join("") + "\n");
  }
  frames.push("X" + hex(crc16(samples), 4) + "\n");
  return frames;
}


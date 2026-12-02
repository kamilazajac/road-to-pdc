import { alignSmallShift } from "./alignment.js";

const levelsPerBand = 32;
const maxExposureShift = 42;
const changeThreshold = 84;

function median(values) {
  const sorted = values.sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function exposureMaps(before, after) {
  const { width, height, data } = before;
  const bands = Array.from({ length: 3 }, () =>
    Array.from({ length: 256 / levelsPerBand }, () => ({ levels: [], shifts: [] }))
  );
  // Sample the frame on a staggered grid to avoid consistently sampling wires.
  for (let y = 0; y < height; y += 4) {
    for (let x = (y / 4) % 4; x < width; x += 4) {
      const offset = (y * width + x) * 4;
      for (let channel = 0; channel < 3; channel++) {
        const index = offset + channel;
        const level = data[index];
        const band = bands[channel][Math.floor(level / levelsPerBand)];
        band.levels.push(level);
        band.shifts.push(after.data[index] - level);
      }
    }
  }
  return bands.map(channelBands => {
    const anchors = channelBands
      .filter(({ levels }) => levels.length >= 24)
      .map(({ levels, shifts }) => ({
        level: median(levels),
        shift: Math.max(-maxExposureShift, Math.min(maxExposureShift, median(shifts)))
      }));
    return Uint8Array.from({ length: 256 }, (_, level) => {
      if (!anchors.length) return level;
      const right = anchors.findIndex(anchor => anchor.level >= level);
      let shift;
      if (right < 0) shift = anchors.at(-1).shift;
      else if (right === 0) shift = anchors[0].shift;
      else {
        const a = anchors[right - 1];
        const b = anchors[right];
        shift = a.shift + (b.shift - a.shift) * (level - a.level) / (b.level - a.level);
      }
      return Math.max(0, Math.min(255, Math.round(level + shift)));
    });
  });
}

function findComponents(mask, width, height) {
  const found = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start]) continue;
    const region = [start];
    mask[start] = 0;
    for (let index = 0; index < region.length; index++) {
      const current = region[index];
      const x = current % width;
      const y = Math.floor(current / width);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
          const neighbor = current + dx + dy * width;
          if (!mask[neighbor]) continue;
          mask[neighbor] = 0;
          region.push(neighbor);
        }
      }
    }
    if (region.length >= 24) found.push(region);
  }
  return found.sort((a, b) => b.length - a.length);
}

function tipGeometry(region, width, height) {
  const points = region.map(index => [index % width, Math.floor(index / width)]);
  const count = points.length;
  const cx = points.reduce((sum, [x]) => sum + x, 0) / count;
  const cy = points.reduce((sum, [, y]) => sum + y, 0) / count;
  let xx = 0, yy = 0, xy = 0;
  for (const [x, y] of points) {
    xx += (x - cx) ** 2;
    yy += (y - cy) ** 2;
    xy += (x - cx) * (y - cy);
  }
  const spread = Math.hypot(xx - yy, 2 * xy);
  if (spread < 0.6 * (xx + yy)) return null;
  const angle = 0.5 * Math.atan2(2 * xy, xx - yy);
  const ux = Math.cos(angle);
  const uy = Math.sin(angle);
  const axis = points.map(([x, y]) => (x - cx) * ux + (y - cy) * uy);
  let low = Infinity;
  let high = -Infinity;
  for (const value of axis) {
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  const length = high - low;
  if (length < Math.max(width, height) * 0.035) return null;
  const endSize = length * 0.25;
  const first = axis.filter(value => value <= low + endSize).length;
  const last = axis.filter(value => value >= high - endSize).length;
  if (Math.max(first, last) < 1.5 * Math.min(first, last)) return null;

  // The flight generally fills more of its quarter than the tip does.
  const atStart = first < last;
  const edge = points.filter((_, i) => atStart ? axis[i] <= low + 1.5 : axis[i] >= high - 1.5);
  const x = edge.reduce((sum, [value]) => sum + value, 0) / edge.length;
  const y = edge.reduce((sum, [, value]) => sum + value, 0) / edge.length;
  if (x < 2 || x > width - 3 || y < 2 || y > height - 3) return null;
  const direction = atStart ? -1 : 1;
  return { x, y, ux: ux * direction, uy: uy * direction, length };
}

function normalizedTip({ x, y }, width, height) {
  return [(x + 0.5) / width, (y + 0.5) / height];
}

function followThinTip(tip, before, after, [red, green, blue], fragmented = false) {
  const { width, height } = before;
  const reach = fragmented
    ? Math.min(18, Math.floor(tip.length * 0.19), Math.ceil(Math.max(width, height) * 0.025))
    : Math.min(12, Math.floor(tip.length * 0.12), Math.ceil(Math.max(width, height) * 0.016));
  const band = fragmented ? 3 : 0;
  let endpoint = tip;
  let distanceFound = 0;
  let supported = 0;
  let gaps = 0;
  for (let distance = 1; distance <= reach; distance++) {
    const axisX = tip.x + tip.ux * distance;
    const axisY = tip.y + tip.uy * distance;
    let best = null;
    for (let side = -band; side <= band; side++) {
      const x = Math.round(axisX - tip.uy * side);
      const y = Math.round(axisY + tip.ux * side);
      if (x < 2 || x > width - 3 || y < 2 || y > height - 3) continue;
      const i = (y * width + x) * 4;
      const difference = Math.abs(red[before.data[i]] - after.data[i]) +
        Math.abs(green[before.data[i + 1]] - after.data[i + 1]) +
        Math.abs(blue[before.data[i + 2]] - after.data[i + 2]);
      const score = Math.min(120, difference) - 5 * Math.abs(side);
      if (difference >= 54 && (!best || score > best.score)) best = { x, y, score };
    }
    // A metal tip can be much less distinct than the barrel or broken by a wire.
    if (!best) {
      if (++gaps > (fragmented ? 2 : 1)) break;
      continue;
    }
    gaps = 0;
    supported++;
    distanceFound = distance;
    endpoint = fragmented ? best : { x: axisX, y: axisY };
  }
  return supported >= 3 && supported >= distanceFound * 0.7
    ? normalizedTip(endpoint, width, height)
    : null;
}

function detectAfterAlignment(before, after, maps) {
  const aligned = alignSmallShift(before, after, maps);
  if (!aligned) return null;
  const { width, height } = before;
  const mask = new Uint8Array(width * height);
  let changed = 0;
  for (let y = 8; y < height - 8; y++) {
    for (let x = 8; x < width - 8; x++) {
      const i = y * width + x;
      const current = i * 4;
      let minimum = Infinity;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const j = (i + dx + dy * width) * 4;
          const difference = Math.abs(aligned[j] - after.data[current]) +
            Math.abs(aligned[j + 1] - after.data[current + 1]) +
            Math.abs(aligned[j + 2] - after.data[current + 2]);
          minimum = Math.min(minimum, difference);
        }
      }
      if (minimum < changeThreshold) continue;
      mask[i] = 1;
      changed++;
    }
  }
  if (changed > mask.length * 0.04) return null;
  const [main, other, ...fragments] = findComponents(mask, width, height);
  if (!main || (other && other.length >= main.length * 0.28)) return null;
  const tip = tipGeometry(main, width, height);
  if (!tip) return null;

  // Recover a disconnected tip only if a small fragment continues the same axis.
  const continuations = [other, ...fragments].filter(Boolean).map(region => {
    const alignedPoints = region.map(i => [i % width, Math.floor(i / width)]).filter(([x, y]) => {
      const dx = x - tip.x;
      const dy = y - tip.y;
      const forward = dx * tip.ux + dy * tip.uy;
      return forward > 2 && forward < tip.length * 0.28 && Math.abs(dx * tip.uy - dy * tip.ux) < 4;
    });
    return alignedPoints;
  }).filter(points => points.length >= 5);
  if (continuations.length > 1) return null;
  if (continuations.length === 1) {
    const forward = ([x, y]) => (x - tip.x) * tip.ux + (y - tip.y) * tip.uy;
    const end = continuations[0].sort((a, b) => forward(b) - forward(a)).slice(0, 3);
    tip.x = end.reduce((sum, [x]) => sum + x, 0) / end.length;
    tip.y = end.reduce((sum, [, y]) => sum + y, 0) / end.length;
  }
  return [(tip.x + 0.5) / width, (tip.y + 0.5) / height];
}

function refineFragments(mask, before, after, maps, quietFrame) {
  const [red, green, blue] = maps;
  const { width, height } = before;
  const core = new Uint8Array(mask.length);
  const linked = new Uint8Array(mask.length);
  const radius = Math.max(2, Math.min(4, Math.round(Math.max(width, height) / 160)));
  const bridge = [];
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      if (dx * dx + dy * dy <= radius * radius) bridge.push([dx, dy]);
    }
  }
  for (let y = radius; y < height - radius; y++) {
    for (let x = radius; x < width - radius; x++) {
      const i = y * width + x;
      if (!mask[i]) continue;
      const current = i * 4;
      let backgroundMatch = false;
      for (let dy = -1; dy <= 1 && !backgroundMatch; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const previous = (i + dx + dy * width) * 4;
          const distance = Math.abs(red[before.data[previous]] - after.data[current]) +
            Math.abs(green[before.data[previous + 1]] - after.data[current + 1]) +
            Math.abs(blue[before.data[previous + 2]] - after.data[current + 2]);
          if (distance < changeThreshold) {
            backgroundMatch = true;
            break;
          }
        }
      }
      if (backgroundMatch) continue;
      core[i] = 1;
      for (const [dx, dy] of bridge) linked[i + dx + dy * width] = 1;
    }
  }
  const candidates = [];
  for (const linkedRegion of findComponents(linked, width, height)) {
    const region = linkedRegion.filter(index => core[index]);
    if (region.length < 24) continue;
    const tip = tipGeometry(region, width, height);
    if (tip) candidates.push({ tip, area: region.length });
  }
  candidates.sort((a, b) => b.area - a.area);
  const [main, other] = candidates;
  if (!main || (other && other.area >= main.area * 0.28)) return null;
  // Use a wider corridor only if very little of the frame changed.
  const extended = quietFrame ? followThinTip(main.tip, before, after, maps, true) : null;
  return extended ?? normalizedTip(main.tip, width, height);
}

export function detectDart(before, after) {
  const { width, height } = before;
  if (after.width !== width || after.height !== height) return { reason: "frame" };
  const maps = exposureMaps(before, after);
  const [red, green, blue] = maps;
  const mask = new Uint8Array(width * height);
  let changed = 0;
  for (let i = 0; i < mask.length; i++) {
    const offset = i * 4;
    const difference =
      Math.abs(red[before.data[offset]] - after.data[offset]) +
      Math.abs(green[before.data[offset + 1]] - after.data[offset + 1]) +
      Math.abs(blue[before.data[offset + 2]] - after.data[offset + 2]);
    if (difference < changeThreshold) continue;
    mask[i] = 1;
    changed++;
  }
  if (changed > mask.length * 0.1) {
    const point = detectAfterAlignment(before, after, maps);
    return point ? { point } : { reason: "scene", changedFraction: changed / mask.length };
  }
  const [main, other] = findComponents(mask.slice(), width, height);
  if (!main) return { reason: "none" };
  const tip = !other || other.length < main.length * 0.28
    ? tipGeometry(main, width, height)
    : null;
  const quietFrame = changed / mask.length < 0.015;
  let point;
  if (tip) {
    point = followThinTip(tip, before, after, maps);
    // The thin tip can sit just beside the axis estimated from the flight and barrel.
    if (!point && quietFrame) point = followThinTip(tip, before, after, maps, true);
    point ??= normalizedTip(tip, width, height);
  } else {
    point = refineFragments(mask, before, after, maps, quietFrame);
  }
  return point ? { point } : { reason: "ambiguous" };
}

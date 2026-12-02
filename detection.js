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

function narrowEnd(region, width, height) {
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
  return [(x + 0.5) / width, (y + 0.5) / height];
}

function refineFragments(mask, before, after, [red, green, blue]) {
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
    const point = narrowEnd(region, width, height);
    if (point) candidates.push({ point, area: region.length });
  }
  candidates.sort((a, b) => b.area - a.area);
  const [main, other] = candidates;
  return main && (!other || other.area < main.area * 0.28) ? main.point : null;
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
  if (changed > mask.length * 0.1) return { reason: "scene", changedFraction: changed / mask.length };
  const [main, other] = findComponents(mask.slice(), width, height);
  if (!main) return { reason: "none" };
  const simple = !other || other.length < main.length * 0.28
    ? narrowEnd(main, width, height)
    : null;
  const point = simple ?? refineFragments(mask, before, after, maps);
  return point ? { point } : { reason: "ambiguous" };
}

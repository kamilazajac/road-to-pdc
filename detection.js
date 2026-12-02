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

export function detectDart(before, after) {
  const { width, height } = before;
  if (after.width !== width || after.height !== height) return { reason: "frame" };
  const mask = new Uint8Array(width * height);
  let changed = 0;
  for (let i = 0; i < mask.length; i++) {
    const offset = i * 4;
    const difference =
      Math.abs(before.data[offset] - after.data[offset]) +
      Math.abs(before.data[offset + 1] - after.data[offset + 1]) +
      Math.abs(before.data[offset + 2] - after.data[offset + 2]);
    if (difference < 84) continue;
    mask[i] = 1;
    changed++;
  }
  if (changed > mask.length * 0.1) return { reason: "scene" };
  const [main, other] = findComponents(mask, width, height);
  if (!main) return { reason: "none" };
  if (other && other.length >= main.length * 0.28) return { reason: "ambiguous" };
  const point = narrowEnd(main, width, height);
  return point ? { point } : { reason: "ambiguous" };
}

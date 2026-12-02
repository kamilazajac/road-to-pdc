function sample(data, width, x, y, channel) {
  const left = Math.floor(x);
  const top = Math.floor(y);
  const fx = x - left;
  const fy = y - top;
  const a = (top * width + left) * 4 + channel;
  const b = a + width * 4;
  return (data[a] * (1 - fx) + data[a + 4] * fx) * (1 - fy) +
    (data[b] * (1 - fx) + data[b + 4] * fx) * fy;
}

export function alignSmallShift(before, after, maps) {
  const { width, height } = before;
  if (width < 64 || height < 64) return null;
  const reference = Uint8Array.from(before.data, (value, i) => i % 4 === 3 ? 255 : maps[i % 4][value]);
  const checks = [];
  for (let y = 16; y < height - 16; y += 5) {
    for (let x = 16 + y % 3; x < width - 16; x += 5) {
      checks.push([x, y, after.data[(y * width + x) * 4 + 1]]);
    }
  }
  function cost([dx, dy, sx, sy]) {
    let sum = 0;
    for (const [x, y, value] of checks) {
      const u = x + dx + sx * (x / width - 0.5);
      const v = y + dy + sy * (y / height - 0.5);
      sum += Math.min(42, Math.abs(sample(reference, width, u, v, 1) - value));
    }
    return sum;
  }

  const parameters = [0, 0, 0, 0];
  const limit = [2, 2, 4, 4];
  const initial = cost(parameters);
  let best = initial;
  for (const step of [1, 0.5, 0.25, 0.125]) {
    for (let pass = 0; pass < 5; pass++) {
      const previous = best;
      for (let i = 0; i < parameters.length; i++) {
        for (const direction of [-1, 1]) {
          const next = parameters.slice();
          next[i] += step * direction * (i < 2 ? 1 : 2);
          if (Math.abs(next[i]) > limit[i]) continue;
          const error = cost(next);
          if (error < best) {
            best = error;
            parameters[i] = next[i];
          }
        }
      }
      if (previous === best) break;
    }
  }
  if (best >= initial * 0.75 || parameters.some((value, i) => Math.abs(value) >= limit[i])) return null;

  const [dx, dy, sx, sy] = parameters;
  const aligned = new Uint8Array(reference.length);
  for (let y = 6; y < height - 6; y++) {
    const v = y + dy + sy * (y / height - 0.5);
    for (let x = 6; x < width - 6; x++) {
      const u = x + dx + sx * (x / width - 0.5);
      const offset = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) aligned[offset + c] = Math.round(sample(reference, width, u, v, c));
    }
  }
  return aligned;
}

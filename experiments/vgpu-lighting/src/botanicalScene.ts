export const size: [number, number] = [1080, 432];
type Point = readonly [number, number];
const tau = Math.PI * 2;
const polar = ([x, y]: Point, a: number, r: number): Point => [
  x + Math.cos(a) * r,
  y + Math.sin(a) * r,
];
const sides = [-1, 1];

export function botanicalScene() {
  const [width, height] = size;
  const atlas = new Uint32Array(width * height);
  function dot(
    x: number,
    y: number,
    tone: number,
    ramp: number,
    organ: number,
    angle: number,
    relief = 0,
  ) {
    const col = Math.round(x),
      row = Math.round(y);
    if (col < 0 || col >= width || row < 0 || row >= height) return;
    const vein = Math.round(((angle / tau + 4) % 1) * 255);
    const depthLocal = Math.round(32 + organ * 36 + relief);
    atlas[row * width + col] =
      (depthLocal << 24) |
      (vein << 16) |
      (organ << 12) |
      (ramp << 8) |
      Math.max(0, Math.min(255, tone));
  }

  // Sweep a curved midrib and engrave each side in its local tangent frame.
  function stroke(
    a: Point,
    b: Point,
    radius: number,
    bend = 0,
    organ = 1,
    ramp = 0,
    shade = 130,
  ) {
    const dx = b[0] - a[0],
      dy = b[1] - a[1];
    const len = Math.hypot(dx, dy),
      nx = -dy / len,
      ny = dx / len;
    const point = (t: number): Point => [
      a[0] + dx * t + nx * bend * 4 * t * (1 - t),
      a[1] + dy * t + ny * bend * 4 * t * (1 - t),
    ];
    const steps = Math.ceil(2 * (len + 4 * Math.abs(bend)));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps,
        [x, y] = point(t);
      const arch = 4 * t * (1 - t);
      let w = radius * (1 - 0.45 * t);
      if (organ === 2) w = radius * arch ** 0.78;
      if (organ === 4)
        w =
          radius *
          Math.sqrt(arch) *
          (0.38 + 1.05 * t) *
          (1 + 0.04 * Math.sin(27 * t));
      const angle = Math.atan2(
        dy + ny * bend * 4 * (1 - 2 * t),
        dx + nx * bend * 4 * (1 - 2 * t),
      );
      for (let j = -Math.ceil(w * 2); j <= Math.ceil(w * 2); j++) {
        const d = j / 2,
          fold = d / Math.max(w, 1);
        const groove = Math.sin(32 * fold + 5 * t);
        let tone = shade + 36 * fold - 44 * t;
        if (organ === 4)
          tone += 36 * groove + 78 * (1 - t) ** 3 + 14 * Math.cos(59 * fold);
        if (organ === 2)
          tone +=
            Math.abs(d) < 0.7
              ? -69
              : 32 * Math.sin(t * 61 - Math.abs(d) * 0.48);
        dot(
          x + nx * d,
          y + ny * d,
          tone,
          ramp,
          organ,
          angle + fold * 0.35,
          14 * (1 - fold * fold),
        );
      }
    }
    return point;
  }
  function bead([x, y]: Point, r: number, ramp: number, organ = 5) {
    for (let j = -r; j <= r; j++)
      for (let i = -r; i <= r; i++) {
        if (i * i + j * j > r * r) continue;
        dot(
          x + i,
          y + j,
          124 + (88 * (i + j)) / r,
          ramp,
          organ,
          Math.atan2(j, i),
        );
      }
    if (organ === 6)
      dot(x - Math.floor(r / 3), y - Math.floor(r / 3), 0, ramp, organ, 0);
  }

  // Reeds and rushes along the waterline.
  for (let i = 0; i < 170; i++) {
    const x = (i * 193) % width,
      h = 13 + 64 * Math.sin(i * 7.2) ** 6;
    stroke(
      [x, 440],
      [x + 46 * Math.cos(i), 432 - h],
      1 + (i % 3),
      7 * Math.sin(i),
      2,
      0,
      232,
    );
  }
  const rachis = stroke([72, 443], [195, 29], 3, -31);
  for (let i = 0; i < 14; i++)
    for (const side of sides) {
      const t = 0.08 + i * 0.067 + side * 0.006;
      const base = rachis(t),
        angle = -1.79 + t * 1.13 + side * (1.17 - t * 0.48);
      const length = 15 + 93 * Math.sin(t * Math.PI) ** 0.8;
      const rib = stroke(base, polar(base, angle, length), 1, side * 7);
      for (let j = 0; j < length / 6; j++)
        for (const edge of sides) {
          const u = (j * 6 + 2) / length,
            start = rib(u);
          stroke(
            start,
            polar(start, angle + edge * (1.08 - 0.55 * u), 4 + 10 * (1 - u)),
            1.85,
            edge,
            2,
            0,
            152 + 36 * edge,
          );
        }
    }

  const spike = stroke([355, 444], [290, 65], 4, 47);
  for (const side of sides)
    for (let i = 0; i < 3; i++) {
      const leaf = stroke(
        [352, 442],
        [350 + side * (70 + 43 * i), 252 + i * 64],
        20,
        24 * side,
        2,
        0,
        162 + i * 26,
      );
      bead(leaf(0.49 + 0.15 * i), 3, 0, 6);
    }
  for (const t of [1, 0.91, 0.83]) {
    const tip = spike(t);
    stroke(tip, polar(tip, -2.5, 29), 10, 2, 4, 7, 187);
  }
  function orchid(center: Point, scale: number, tilt: number) {
    for (const a of [-1.57, 0.8, 2.34, -2.84, -0.3]) {
      const wide = a === -2.84 || a === -0.3;
      stroke(
        center,
        polar(center, a + tilt, scale * (wide ? 90 : 79)),
        scale * (wide ? 38 : 21),
        scale * 8,
        4,
        7,
        wide ? 115 : 177,
      );
    }
    for (const side of sides) {
      stroke(
        center,
        polar(center, 1.57 + tilt + side * 0.42, 53 * scale),
        19 * scale,
        side * 9,
        4,
        4,
        76,
      );
      stroke(
        center,
        polar(center, 1.57 + tilt + side * 0.2, 28 * scale),
        6 * scale,
        side * 3,
        4,
        2,
        98,
      );
    }
    bead(center, Math.round(8 * scale), 1);
  }
  orchid(spike(0.73), 0.78, -0.24);
  orchid(spike(0.47), 1, 0.14);

  function daisy(center: Point, r: number) {
    const stalk = stroke([573, 441], center, 3, 21);
    for (const side of sides) {
      const base = stalk(0.23 + side * 0.12);
      stroke(base, polar(base, -1.6 + side, 83), 11, side * 13, 2);
    }
    for (let i = 0; i < 31; i++) {
      const angle = i * 2.399963;
      stroke(
        center,
        polar(center, angle, r * (0.9 + 0.1 * Math.sin(i * 7))),
        r * 0.105,
        4 * Math.sin(i),
        4,
        1,
        72 + 38 * Math.sin(i),
      );
    }
    for (let i = 170; i >= 0; i--) {
      bead(
        polar(center, i * 2.399963, Math.sqrt(i) * r * 0.022),
        Math.ceil(r / 45),
        2,
      );
    }
  }
  daisy([489, 290], 51);
  daisy([561, 152], 95);

  for (const angle of [-2.38, -1.69, -0.79, -0.32]) {
    const base: Point = [792, 445],
      end = polar(base, angle, 162 + 34 * Math.sin(angle * 4));
    stroke(base, end, 4, 16, 1, 3);
    stroke(polar(end, angle, -48), polar(end, angle, 34), 21, 0, 2, 3);
    for (let i = 0; i < 31; i++) {
      const a = angle + (i * tau) / 31;
      const start = polar(end, a, 15),
        tip = polar(
          end,
          a + 0.16 * Math.sin(i),
          39 + 22 * Math.cos(i * 2.4) ** 2,
        );
      stroke(start, tip, 0.65, 4 * Math.sin(i), 1, 3, 105);
      bead(tip, 2 + (i % 3), 4, 6);
    }
  }
  for (let i = 0; i < 6; i++) {
    const base: Point = [1100, 37 + i * 15];
    const end: Point = [818 + i * 40, 36 + i * 46];
    const branch = stroke(base, end, 4, 18, 1, 2, 239);
    for (let j = 0; j < 93; j++) {
      const start = branch(j / 94),
        a =
          Math.atan2(end[1] - base[1], end[0] - base[0]) +
          1.19 * Math.sin(j * 12.1 + i);
      stroke(
        start,
        polar(start, a, 34 + 34 * Math.sin(j * 7) ** 2),
        0.58,
        4 * Math.sin(j),
        2,
        0,
        171 + 58 * Math.cos(j),
      );
    }
  }
  return atlas;
}

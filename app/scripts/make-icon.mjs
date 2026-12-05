// Draws the app icon: a firework burst with a few tapered trails, each ending
// in a star. Writes an SVG to stdout; render it with rsvg-convert:
//
//   node scripts/make-icon.mjs > /tmp/icon.svg
//   rsvg-convert -w 1024 -h 1024 /tmp/icon.svg -o assets/icon.png
//   cp assets/icon.png assets/adaptive-icon.png; cp assets/icon.png assets/splash-icon.png
//
// No randomness: the same script always gives the same picture.

const SIZE = 1024;
const C = SIZE / 2;
const CREAM = "#F7EEDA";
const NAVY = "#16235E";
const ORANGE = "#E0662A";
const AMBER = "#F2A65A";

const rad = (deg) => (deg * Math.PI) / 180;
const pt = (r, deg) => [C + r * Math.cos(rad(deg)), C + r * Math.sin(rad(deg))];
const f = (n) => n.toFixed(1);

// A trail: hair-thin near the centre, widest about two thirds out, closing
// again where it meets the star.
function trail(deg, r0, r1, width, color) {
  const mid = r0 + (r1 - r0) * 0.68;
  const [x0, y0] = pt(r0, deg);
  const [x1, y1] = pt(r1, deg);
  const [ax, ay] = pt(mid, deg);
  const nx = Math.cos(rad(deg + 90)) * (width / 2);
  const ny = Math.sin(rad(deg + 90)) * (width / 2);
  return `<path fill="${color}" d="M${f(x0)} ${f(y0)} Q${f(ax + nx)} ${f(ay + ny)} ${f(x1)} ${f(y1)} Q${f(ax - nx)} ${f(ay - ny)} ${f(x0)} ${f(y0)}Z"/>`;
}

// A star with long points along and across the trail and short ones between.
function star(r, deg, size, color) {
  const [cx, cy] = pt(r, deg);
  const pts = [];
  for (let i = 0; i < 16; i++) {
    const a = rad(deg + i * 22.5);
    const len = i % 4 === 0 ? size : i % 2 === 0 ? size * 0.52 : size * 0.14;
    pts.push(`${f(cx + len * Math.cos(a))},${f(cy + len * Math.sin(a))}`);
  }
  return `<polygon fill="${color}" points="${pts.join(" ")}"/>`;
}

const dot = (r, deg, size, color) => {
  const [cx, cy] = pt(r, deg);
  return `<circle cx="${f(cx)}" cy="${f(cy)}" r="${size}" fill="${color}"/>`;
};

const out = [];
const N = 8; // long trails
for (let i = 0; i < N; i++) {
  const deg = -90 + (360 / N) * i;
  // Long navy trails with big stars.
  out.push(trail(deg, 78, 366, 46, NAVY));
  out.push(star(384, deg, 78, NAVY));
  // Shorter orange trails between them, with smaller stars.
  const between = deg + 180 / N;
  out.push(trail(between, 104, 258, 34, ORANGE));
  out.push(star(274, between, 52, ORANGE));
  // Sparks: loose embers either side of each long trail.
  out.push(dot(300, deg + 11, 9, AMBER));
  out.push(dot(356, between + 6, 8, AMBER));
  out.push(dot(404, between - 7, 7, ORANGE));
}
// The core of the burst.
out.push(star(0, -90, 64, AMBER));
out.push(star(0, -90, 26, CREAM));

console.log(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">` +
    `<rect width="${SIZE}" height="${SIZE}" fill="${CREAM}"/>` +
    out.join("") +
    `</svg>`,
);

import {
  clock,
  effect,
  frameLoop,
  init,
  sampler,
  surface,
  texture,
} from "vgpu";
import shader from "./lighting.wgsl";
import { botanicalScene, size } from "./botanicalScene";
import { inks, ramps } from "./inks.json";
import noiseURL from "./blue-noise.bin?url";

const canvas = document.querySelector("canvas")!;
const timing = document.querySelector<HTMLOutputElement>("#timing")!;
const note = document.querySelector("#note")!;
const modes = [
  [
    "Petal transmission",
    "Turn the sun behind the petals to see warm light pass through.",
  ],
  ["Sunbeams", "Adjust the sun angle to steer the shafts across the valley."],
  [
    "Pointer lantern",
    "Move over the plate to carry the lamp. Use the radius to widen its reach.",
  ],
  [
    "Moonlit mist",
    "Increase haze to fill the lowlands. Look for dew on the sundew.",
  ],
  [
    "Blood eclipse",
    "Raise the rim intensity to trace the silhouettes in vermilion.",
  ],
];
function slider(
  title: string,
  min: number,
  max: number,
  value: number,
  unit: string,
) {
  const label = document.createElement("label");
  const input = document.createElement("input");
  const output = document.createElement("output");
  Object.assign(input, { type: "range", min, max, value });
  input.setAttribute("aria-label", title);
  const update = () => {
    output.value = input.value + unit;
  };
  input.oninput = update;
  update();
  label.append(title, output, input);
  document.querySelector("form")!.append(label);
  return input;
}
const elevation = slider("Sun elevation", 0, 90, 32, "°");
const azimuth = slider("Azimuth", -180, 180, -48, "°");
const haze = slider("Haze density", 0, 100, 48, "%");
const rim = slider("Rim intensity", 0, 200, 93, "%");
const radius = slider("Lamp radius", 30, 400, 178, " px");
let mode = 1;
const buttons = modes.map(([title], i) => {
  const button = document.createElement("button");
  button.innerHTML = `<kbd>${i + 1}</kbd>${title}`;
  button.onclick = () => {
    mode = i + 1;
    for (const item of buttons)
      item.setAttribute("aria-pressed", String(item === button));
    radius.disabled = mode !== 3;
    canvas.toggleAttribute("data-lamp", mode === 3);
    note.textContent = modes[i][1];
  };
  document.querySelector("nav")!.append(button);
  return button;
});
buttons[0].click();
window.addEventListener("keydown", (event) => {
  if (!event.altKey && !event.ctrlKey && !event.metaKey)
    buttons[Number(event.key) - 1]?.click();
});
for (const color of inks) {
  const swatch = document.createElement("i");
  swatch.style.backgroundColor = color;
  swatch.title = color;
  document.querySelector("#swatches")!.append(swatch);
}
let pointer = [0.48, 0.44];
canvas.onpointermove = (event) => {
  const rect = canvas.getBoundingClientRect();
  pointer = [
    (event.clientX - rect.left) / rect.width,
    (event.clientY - rect.top) / rect.height,
  ];
};

async function start() {
  const gpu = await init();
  const target = surface(gpu, canvas, { size, autoResize: false, dpr: 1 });
  function upload(
    label: string,
    dimensions: [number, number],
    data: Uint8Array<ArrayBuffer>,
    format: "rgba8unorm" | "r8unorm" = "rgba8unorm",
  ) {
    const image = texture(gpu, {
      kind: "2d",
      size: dimensions,
      label,
      format,
      usage: ["texture_binding", "copy_dst"],
    });
    gpu.gpu.queue.writeTexture(
      { texture: image.gpu },
      data,
      { bytesPerRow: data.byteLength / dimensions[1] },
      dimensions,
    );
    return image;
  }
  const response = await fetch(noiseURL);
  if (!response.ok) throw Error(`Blue noise: ${response.status}`);
  const noise = upload(
    "Void and cluster",
    [64, 64],
    new Uint8Array(await response.arrayBuffer()),
    "r8unorm",
  );
  const plate = upload(
    "Material atlas",
    size,
    new Uint8Array(botanicalScene().buffer),
  );
  const colors = inks.flatMap((hex, i) => [
    ...[1, 3, 5].map((j) => parseInt(hex.slice(j, j + 2), 16)),
    ramps[i],
  ]);
  const palette = upload(
    "RGB and ramp indices",
    [32, 1],
    new Uint8Array(colors),
  );
  const time = clock(gpu);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const params = () => ({
    pointer,
    mode,
    time: reduced.matches ? 0 : time.time,
    elevation: (elevation.valueAsNumber * Math.PI) / 180,
    azimuth: (azimuth.valueAsNumber * Math.PI) / 180,
    haze: haze.valueAsNumber / 100,
    rim: rim.valueAsNumber / 100,
    radius: radius.valueAsNumber,
  });
  const lighting = effect(gpu, shader, {
    label: "Botanical lighting",
    set: {
      params: params(),
      plate,
      noise,
      inks: palette,
      samp: sampler(gpu, { magFilter: "nearest", minFilter: "nearest" }),
    },
  });
  let startTime = performance.now(),
    frames = 0;
  const loop = frameLoop(gpu, (frame) => {
    lighting.set({ params: params() });
    frame.pass(target, lighting);
    const now = performance.now();
    frames++;
    if (now - startTime >= 750) {
      timing.value = `${size.join(" × ")}  /  ${((now - startTime) / frames).toFixed(2)} ms per frame`;
      frames = 0;
      startTime = now;
    }
  });
  window.addEventListener("pagehide", (event) => {
    if (event.persisted) return;
    loop.stop();
    target.dispose();
    for (const image of [noise, plate, palette]) image.destroy();
  });
}
start().catch((error) => {
  timing.value = `WebGPU failed: ${error.message}`;
  console.error(error);
});

import { animate, stagger } from './anime.esm.min.js';

const canvas = document.querySelector('canvas');
const context = canvas.getContext('2d');
const colors = document.body.dataset.ronin === 'true'
  ? ['#f9b87e', '#bf6257', '#fff1d2']
  : ['#9affcf', '#879ef9', '#e0ffef'];
const motion = Array.from({ length: 62 }, () => ({ pulse: 0 }));
const clock = { rotation: 0 };

function paint() {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const scale = Math.min(devicePixelRatio, 2);
  if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(height * scale)) {
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
  }
  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.clearRect(0, 0, width, height);
  const center = width * 0.5;
  const radius = Math.min(width * 0.30, height * 0.30);
  const beads = [];
  for (let i = 0; i < motion.length; i++) {
    const fraction = i / (motion.length - 1);
    const angle = fraction * Math.PI * 5.3 + clock.rotation;
    const y = height * (0.06 + fraction * 0.88);
    const axis = center + (fraction - 0.5) * width * 0.22;
    const points = colors.slice(0, 2).map((color, strand) => {
      const phase = angle + strand * Math.PI;
      const depth = (Math.sin(phase) + 1) / 2;
      return { color, depth, x: axis + Math.cos(phase) * radius, y: y + Math.sin(phase) * 13,
        size: 1.6 + 3 * depth + motion[i].pulse * 1.4 };
    });
    if (i % 2 === 0) {
      context.beginPath();
      context.moveTo(points[0].x, points[0].y);
      context.lineTo(points[1].x, points[1].y);
      context.strokeStyle = colors[2] + '29';
      context.stroke();
    }
    beads.push(...points);
  }
  for (const { x, y, color, depth, size } of beads.sort((a, b) => a.depth - b.depth)) {
    context.globalAlpha = 0.36 + depth * 0.64;
    context.shadowColor = color;
    context.shadowBlur = depth * 12;
    context.fillStyle = color;
    context.beginPath();
    context.arc(x, y, size, 0, Math.PI * 2);
    context.fill();
  }
  context.globalAlpha = 1;
  context.shadowBlur = 0;
  canvas.dataset.rotation = clock.rotation.toFixed(5);
}

if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
  paint();
  addEventListener('resize', paint);
} else {
  animate(motion, { pulse: [0, 1], delay: stagger(26), duration: 1400, alternate: true, loop: true });
  animate(clock, { rotation: [0, Math.PI * 2], duration: 8500, ease: 'linear', loop: true, onUpdate: paint });
}

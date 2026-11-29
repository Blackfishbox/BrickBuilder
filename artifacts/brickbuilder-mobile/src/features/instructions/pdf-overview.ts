import type { jsPDF } from "jspdf";
import type { InstructionImageRenderer } from "./render";
import { renderInstructionImage } from "./render";

const SKY = [207, 234, 252] as const;
const RAY_LIGHT = [231, 245, 255] as const;
const RAY_BLUE = [192, 223, 247] as const;
const STAR_BLUE = [103, 155, 195] as const;

function drawStar(pdf: jsPDF, x: number, y: number, radius: number): void {
  const points = Array.from({ length: 10 }, (_, index) => {
    const angle = -Math.PI / 2 + index * Math.PI / 5;
    const size = index % 2 === 0 ? radius : radius * 0.43;
    return [x + Math.cos(angle) * size, y + Math.sin(angle) * size] as const;
  });
  for (let index = 0; index < points.length; index++) {
    const current = points[index], next = points[(index + 1) % points.length];
    pdf.line(current[0], current[1], next[0], next[1]);
  }
}

/** A light blue, starburst page for the completed-model overview. */
export function drawInstructionOverviewBackground(pdf: jsPDF, width: number, height: number): void {
  pdf.saveGraphicsState();
  try {
    pdf.setFillColor(...SKY);
    pdf.rect(0, 0, width, height, "F");

    const centerX = width / 2, centerY = height * 0.51;
    const radius = Math.hypot(width, height);
    const rayCount = 32;
    for (let index = 0; index < rayCount; index++) {
      const start = (index / rayCount) * Math.PI * 2;
      const end = ((index + 1) / rayCount) * Math.PI * 2;
      const color = index % 2 === 0 ? RAY_LIGHT : RAY_BLUE;
      pdf.setFillColor(color[0], color[1], color[2]);
      pdf.triangle(
        centerX, centerY,
        centerX + Math.cos(start) * radius, centerY + Math.sin(start) * radius,
        centerX + Math.cos(end) * radius, centerY + Math.sin(end) * radius,
        "F",
      );
    }

    pdf.setDrawColor(...STAR_BLUE);
    pdf.setLineWidth(0.45);
    [
      [0.16, 0.17, 4.2], [0.82, 0.23, 4.6], [0.13, 0.52, 3.3],
      [0.88, 0.54, 4.1], [0.2, 0.84, 4], [0.81, 0.81, 3.7],
      [0.5, 0.12, 3.1], [0.53, 0.91, 3.4],
    ].forEach(([x, y, size]) => drawStar(pdf, width * x, height * y, size));
  } finally {
    pdf.restoreGraphicsState();
  }
}

export async function drawInstructionOverviewModel(
  pdf: jsPDF,
  renderer: InstructionImageRenderer,
  visibleIds: ReadonlySet<string>,
  rect: [number, number, number, number],
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const [x, y, width, height] = rect;
  const image = await renderInstructionImage(renderer, new Set(visibleIds), {
    id: "completed-model-overview",
    title: "",
    notes: "",
    partIds: [...visibleIds],
    rotation: [0, 0, 0],
  }, undefined, width / height, [], undefined, {
    transparentBackground: true,
    studioEdges: true,
  });
  signal?.throwIfAborted();
  pdf.addImage(image, "PNG", x, y, width, height, undefined, "FAST");
}

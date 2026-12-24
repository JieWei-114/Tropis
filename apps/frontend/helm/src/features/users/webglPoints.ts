/**
 * Dots drawn by the graphics card. All of them go there once, as one block of
 * numbers, and a frame is one call however many there are; a hundred thousand
 * move smoothly where SVG gives up at a few thousand elements.
 *
 * No library: this is the whole of what a scatter chart needs. A vertex
 * shader places each dot, a fragment shader rounds the square it is drawn as.
 */
const VERTEX = `#version 300 es
in vec2 at;
in vec4 color;
in float size;
uniform vec2 inset; // room at the edges, so no dot is cut in half
out vec4 fill;
void main() {
  gl_Position = vec4(at * inset, 0.0, 1.0);
  gl_PointSize = size;
  fill = color;
}`;

const FRAGMENT = `#version 300 es
precision mediump float;
in vec4 fill;
uniform vec3 ring; // the surface colour, round every dot: overlaps stay apart
out vec4 pixel;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  float soft = fwidth(r);
  float inside = 1.0 - smoothstep(1.0 - soft, 1.0, r);
  float edge = smoothstep(0.72 - soft, 0.72, r);
  // Alpha is multiplied in, as the page expects of a canvas.
  float alpha = fill.a * inside;
  pixel = vec4(mix(fill.rgb, ring, edge) * alpha, alpha);
}`;

export interface Dot {
  x: number;
  y: number;
  /** '#rrggbb' */
  color: string;
  /** Diameter in CSS pixels. */
  size: number;
}

/** Pixels between the outermost dots and the edge. */
export const INSET_PX = 16;

const rgb = (hex: string): [number, number, number] => {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

export interface DotLayer {
  draw(dots: readonly Dot[], ring: string): void;
  dispose(): void;
}

/** Undefined when the browser has no WebGL 2 (or it is switched off). */
export function createDotLayer(
  canvas: HTMLCanvasElement,
): DotLayer | undefined {
  const gl = canvas.getContext('webgl2', { antialias: false });
  if (!gl) return undefined;

  const program = gl.createProgram();
  if (!program) return undefined;
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return undefined;
  gl.useProgram(program);

  const FLOATS = 7; // x y, r g b a, size
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  let from = 0;
  for (const [name, count] of [
    ['at', 2],
    ['color', 4],
    ['size', 1],
  ] as const) {
    const attribute = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(attribute);
    gl.vertexAttribPointer(attribute, count, gl.FLOAT, false, FLOATS * 4, from);
    from += count * 4;
  }
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  const inset = gl.getUniformLocation(program, 'inset');
  const ringColor = gl.getUniformLocation(program, 'ring');

  return {
    draw(dots, ring) {
      const scale = window.devicePixelRatio || 1;
      const { clientWidth: width, clientHeight: height } = canvas;
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(
        inset,
        1 - (2 * INSET_PX) / width,
        1 - (2 * INSET_PX) / height,
      );
      gl.uniform3f(ringColor, ...rgb(ring));
      const data = new Float32Array(dots.length * FLOATS);
      dots.forEach((dot, i) => {
        data.set(
          [dot.x, dot.y, ...rgb(dot.color), 1, dot.size * scale],
          i * FLOATS,
        );
      });
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.POINTS, 0, dots.length);
    },
    dispose() {
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    },
  };
}

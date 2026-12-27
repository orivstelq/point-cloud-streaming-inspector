import { POINT_BYTES, type Box, type Header, type NodeInfo, type Vec3 } from './copc';
import { type View } from './camera';

import { modes, palette, unpack, type Mode } from './inspection';

const pointVertex = `#version 300 es
layout(location=0) in ivec3 delta;
layout(location=1) in uvec4 attributes;
layout(location=2) in uint classification;
uniform mat4 camera;
uniform vec3 scale, residual;
uniform vec2 elevation;
uniform float pixelRatio, size, ceilingZ;
uniform int mode, first;
uniform vec3 classes[25];
out vec3 shade;
void main() {
  vec3 position = vec3(delta) * scale + residual;
  gl_Position = position.z > ceilingZ ? vec4(2.,2.,2.,1.) : camera * vec4(position, 1.);
  gl_PointSize = size * pixelRatio;
  float h = pow(clamp((position.z-elevation.x)/elevation.y, 0., 1.), 0.54);
  vec3 low = vec3(.245,.29,.58);
  vec3 mid = vec3(.29,.65,.83);
  vec3 high = vec3(.78,.985,.94);
  shade = h < .55 ? mix(low,mid,h/.55) : mix(mid,high,(h-.55)/.45);
  if (mode == 1) shade = vec3(attributes.rgb) / 65535.;
  if (mode == 2) shade = vec3(sqrt(float(attributes.a) / 65535.));
  if (mode == 3) shade = classes[classification < 23u ? int(classification) : classification < 64u ? 23 : 24];
  if (mode == 4) shade = min(vec3(1.), vec3(attributes.rgb) / 255.);
  if (mode == 5) {
    int id = first + gl_VertexID;
    shade = vec3(id & 255, (id >> 8) & 255, (id >> 16) & 255) / 255.;
  }
}`;
const pointFragment = `#version 300 es
precision highp float;
in vec3 shade;
out vec4 result;
void main(){
  vec2 p = gl_PointCoord * 2. - 1.;
  if (dot(p,p) > 1.) discard;
  result = vec4(shade, 1.);
}`;
const lineVertex = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in float opacity;
uniform mat4 camera;
out float alpha;
void main() { gl_Position = camera * vec4(position, 1.); alpha = opacity; }
`;
const lineFragment = `#version 300 es
precision mediump float;
in float alpha;
uniform vec3 tint;
out vec4 result;
void main() { result = vec4(tint,alpha); }
`;

function makeProgram(gl: WebGL2RenderingContext, vertex: string, fragment: string) {
  const program = gl.createProgram();
  if (!program) throw new Error('WebGL could not create a shader program.');
  const shaders = [vertex, fragment].map((source, i) => {
    const shader = gl.createShader(i === 0 ? gl.VERTEX_SHADER : gl.FRAGMENT_SHADER)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'Shader compilation failed.');
    gl.attachShader(program, shader);
    return shader;
  });
  gl.linkProgram(program);
  for (const shader of shaders) gl.deleteShader(shader);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'Shader link failed.');
  return program;
}

export interface GpuChunk { node: NodeInfo; buffer: WebGLBuffer; vao: WebGLVertexArrayObject; bytes: number }

export class Renderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly points: WebGLProgram;
  private readonly lines: WebGLProgram;
  private readonly lineBuffer: WebGLBuffer;
  private readonly lineVao: WebGLVertexArrayObject;
  private readonly pointUniforms: Record<string, WebGLUniformLocation | null>;
  private readonly lineUniforms: Record<string, WebGLUniformLocation | null>;
  private grid = new Float32Array();
  private header?: Header;
  private selection?: Box;
  private lineCount = 0;
  private ratio = 1;
  private height: [number, number] = [0, 1];
  readonly description: string;

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 is unavailable. Enable hardware acceleration in your browser, then retry.');
    this.gl = gl;
    this.points = makeProgram(gl, pointVertex, pointFragment);
    this.lines = makeProgram(gl, lineVertex, lineFragment);
    this.pointUniforms = Object.fromEntries(['camera', 'elevation', 'pixelRatio', 'size', 'mode', 'scale', 'residual', 'ceilingZ', 'first', 'classes[0]']
      .map(name => [name, gl.getUniformLocation(this.points, name)]));
    this.lineUniforms = Object.fromEntries(['camera', 'tint'].map(name => [name, gl.getUniformLocation(this.lines, name)]));
    this.lineBuffer = gl.createBuffer()!;
    this.lineVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.lineVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 16, 12);
    gl.bindVertexArray(null);
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    this.description = gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
    gl.useProgram(this.points);
    gl.uniform3fv(this.pointUniforms['classes[0]'], palette.flatMap(hex =>
      [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)));
    gl.disable(gl.DITHER);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  resize(width: number, height: number) {
    this.ratio = Math.min(devicePixelRatio || 1, 2, 4096 / Math.max(width, height, 1));
    const w = Math.round(width * this.ratio), h = Math.round(height * this.ratio);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.gl.viewport(0, 0, w, h);
    }
  }

  setDataset(header?: Header) {
    this.header = header;
    this.selection = undefined;
    if (!header) this.grid = new Float32Array();
    else {
      const { min, max } = header.bounds;
      this.height = [min[2], Math.max(max[2] - min[2], 0.001)];
      const width = Math.max(max[0] - min[0], max[1] - min[1], 0.01);
      const interval = 10 ** Math.floor(Math.log10(width / 5));
      const extent = interval * Math.min(30, Math.ceil(width / interval * 0.92));
      const z = min[2] - width * 0.028;
      const grid: number[] = [];
      for (let i = -extent; i <= extent + interval * 0.001; i += interval) {
        const alpha = (0.14 + (Math.round(i / interval) % 5 === 0 ? 0.14 : 0)) * (1 - 0.85 * Math.abs(i / extent));
        for (const [a, b, c] of [[i, -extent, 0], [i, 0, extent]]) {
          const fadeB = b === 0 ? alpha : 0;
          const fadeC = c === 0 ? alpha : 0;
          grid.push(a, b, z, fadeB, a, c, z, fadeC, b, a, z, fadeB, c, a, z, fadeC);
        }
      }
      this.grid = new Float32Array(grid);
    }
    this.updateLines();
  }

  highlight(bounds?: Box) {
    this.selection = bounds;
    this.updateLines();
  }

  private updateLines() {
    const edge: number[] = [];
    if (this.selection) {
      const { min, max } = this.selection;
      const vertices: Vec3[] = Array.from({ length: 8 }, (_, i) =>
        [0, 1, 2].map(n => (i & (1 << n) ? max : min)[n]) as Vec3);
      for (let i = 0; i < 8; i++) for (const step of [1, 2, 4]) {
        if (!(i & step)) edge.push(...vertices[i], 0.84, ...vertices[i | step], 0.84);
      }
    }
    const data = new Float32Array(this.grid.length + edge.length);
    data.set(this.grid);
    data.set(edge, this.grid.length);
    this.lineCount = data.length / 4;
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.lineBuffer);
    this.gl.bufferData(this.gl.ARRAY_BUFFER, data, this.gl.DYNAMIC_DRAW);
  }

  allocate(node: NodeInfo): GpuChunk {
    const gl = this.gl;
    const buffer = gl.createBuffer(), vao = gl.createVertexArray();
    if (!buffer || !vao) {
      gl.deleteBuffer(buffer); gl.deleteVertexArray(vao);
      throw new Error('WebGL could not allocate a point buffer.');
    }
    const bytes = node.count * POINT_BYTES;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribIPointer(0, 3, gl.INT, POINT_BYTES, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribIPointer(1, 4, gl.UNSIGNED_SHORT, POINT_BYTES, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_BYTE, POINT_BYTES, 20);
    gl.bindVertexArray(null);
    if (gl.getError() !== gl.NO_ERROR) {
      gl.deleteBuffer(buffer); gl.deleteVertexArray(vao);
      throw new Error('WebGL rejected a point buffer allocation.');
    }
    return { node, buffer, vao, bytes };
  }

  upload(chunk: GpuChunk, buffer: ArrayBuffer, start: number, bytes: number) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, chunk.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, start, new Uint8Array(buffer, start, bytes));
    if (gl.getError() !== gl.NO_ERROR) throw new Error('WebGL rejected a point upload.');
  }

  release(chunk: GpuChunk) {
    this.gl.deleteVertexArray(chunk.vao);
    this.gl.deleteBuffer(chunk.buffer);
  }

  draw(view: View, chunks: Iterable<GpuChunk>, mode: Mode, size: number, ceiling: number, picking = false) {
    const gl = this.gl;
    if (gl.isContextLost()) return 0;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const gridCount = this.grid.length / 4;
    gl.disable(gl.DEPTH_TEST);
    if (!picking && gridCount) this.drawLines(view, 0, gridCount, [0.32, 0.47, 0.60]);
    gl.enable(gl.DEPTH_TEST);
    gl.useProgram(this.points);
    gl.uniformMatrix4fv(this.pointUniforms.camera, false, view.matrix);
    gl.uniform2f(this.pointUniforms.elevation, ...this.height);
    gl.uniform1f(this.pointUniforms.pixelRatio, this.ratio);
    gl.uniform1f(this.pointUniforms.size, size);
    gl.uniform1i(this.pointUniforms.mode, picking ? 5 : modes.indexOf(mode));
    gl.uniform1f(this.pointUniforms.ceilingZ, ceiling);
    if (this.header) {
      gl.uniform3fv(this.pointUniforms.scale, this.header.scale);
      gl.uniform3fv(this.pointUniforms.residual, this.header.residual);
    }
    let submitted = 0;
    for (const chunk of chunks) {
      if (picking) gl.uniform1i(this.pointUniforms.first, submitted + 1);
      gl.bindVertexArray(chunk.vao);
      gl.drawArrays(gl.POINTS, 0, chunk.node.count);
      submitted += chunk.node.count;
    }
    gl.disable(gl.DEPTH_TEST);
    if (!picking && this.lineCount > gridCount) this.drawLines(view, gridCount, this.lineCount - gridCount, [0.43, 0.94, 1]);
    gl.bindVertexArray(null);
    return submitted;
  }

  // One ID per submitted vertex. Even 128 MiB / 24 fits in 24 bits.
  pick(view: View, chunks: GpuChunk[], mode: Mode, size: number, ceiling: number, x: number, y: number) {
    if (!this.header) return;
    const gl = this.gl;
    const left = Math.max(0, x - 5), bottom = Math.max(0, y - 5);
    const width = Math.min(11, this.canvas.width - left), height = Math.min(11, this.canvas.height - bottom);
    if (width <= 0 || height <= 0) return;
    const pixels = new Uint8Array(width * height * 4);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(left, bottom, width, height);
    try {
      this.draw(view, chunks, mode, size, ceiling, true);
      gl.readPixels(left, bottom, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    } finally {
      gl.disable(gl.SCISSOR_TEST);
      this.draw(view, chunks, mode, size, ceiling);
    }
    let id = 0, best = 26;
    for (let i = 0; i < pixels.length / 4; i++) {
      const d = (left + i % width - x) ** 2 + (bottom + Math.floor(i / width) - y) ** 2;
      if (d >= best || !pixels[i * 4 + 3]) continue;
      best = d;
      id = pixels[i * 4] + 256 * pixels[i * 4 + 1] + 65536 * pixels[i * 4 + 2];
    }
    if (!id) return;
    let index = id - 1;
    for (const chunk of chunks) {
      if (index < chunk.node.count) {
        const data = new DataView(new ArrayBuffer(POINT_BYTES));
        gl.bindBuffer(gl.ARRAY_BUFFER, chunk.buffer);
        gl.getBufferSubData(gl.ARRAY_BUFFER, index * POINT_BYTES, data);
        if (gl.getError() !== gl.NO_ERROR) throw new Error('Could not read the selected point.');
        return unpack(data, this.header, chunk.node.id, index);
      }
      index -= chunk.node.count;
    }
  }

  private drawLines(view: View, first: number, count: number, tint: Vec3) {
    const gl = this.gl;
    gl.useProgram(this.lines);
    gl.uniformMatrix4fv(this.lineUniforms.camera, false, view.matrix);
    gl.uniform3f(this.lineUniforms.tint, ...tint);
    gl.bindVertexArray(this.lineVao);
    gl.drawArrays(gl.LINES, first, count);
  }

  dispose() {
    const gl = this.gl;
    gl.deleteVertexArray(this.lineVao);
    gl.deleteBuffer(this.lineBuffer);
    gl.deleteProgram(this.lines);
    gl.deleteProgram(this.points);
  }
}

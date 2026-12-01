/**
 * WGSL modules.
 *
 * The `@vgpu/wgsl` Vite loader turns a `.wgsl` file into a prepared shader
 * artifact. This declaration gives TypeScript the shape of that artifact.
 */

declare module '*.wgsl' {
  const source: import('@vgpu/wgsl').ShaderSource;
  export default source;
}

import shadersUrl from './map-shaders.json?url'

type MapShaders = { maplibre: string; programs: [vertex: string, fragment: string][] }

async function compile(): Promise<void> {
  const response = await fetch(shadersUrl)
  if (!response.ok) return
  const { programs } = (await response.json()) as MapShaders
  const gl = new OffscreenCanvas(1, 1).getContext('webgl2')
  if (!gl) return
  const linked = programs.map(([vertex, fragment]) => {
    const program = gl.createProgram()
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(type)
      if (!shader) continue
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      gl.attachShader(program, shader)
    }
    gl.linkProgram(program)
    return program
  })
  // Asking for the result waits until it is there, which is harmless in a worker
  for (const program of linked) gl.getProgramParameter(program, gl.LINK_STATUS)
  // Browsers allow only a few WebGL contexts at a time
  gl.getExtension('WEBGL_lose_context')?.loseContext()
}

void compile()
  .catch(() => {})
  .finally(() => self.postMessage('done'))

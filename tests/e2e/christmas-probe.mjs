/**
 * In-page instrumentation for the Christmas Mode audit. Installed with `addInitScript`, so it sees
 * every WebGL call, animation frame, and global listener without any hooks in the app itself.
 */
export function installProbe() {
  const live = { contexts: 0, buffers: 0, textures: 0, programs: 0, shaders: 0, vaos: 0 }
  let bufferBytes = 0
  let frame // counters for the current sample
  const gl2 = WebGL2RenderingContext.prototype
  const wrap = (target, name, before, after) => {
    const original = target[name]
    target[name] = function (...args) {
      before?.call(this, args)
      const result = original.apply(this, args)
      after?.call(this, args, result)
      return result
    }
  }

  const contexts = new Set()
  const getContext = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const context = getContext.call(this, type, ...rest)
    if (context && type.startsWith('webgl') && !contexts.has(context)) {
      contexts.add(context)
    }
    return context
  }

  for (const [kind, key] of [
    ['Buffer', 'buffers'],
    ['Texture', 'textures'],
    ['Program', 'programs'],
    ['Shader', 'shaders'],
    ['VertexArray', 'vaos'],
  ]) {
    const alive = new WeakSet()
    wrap(gl2, `create${kind}`, undefined, (_args, object) => {
      if (!object) return
      alive.add(object)
      live[key]++
    })
    wrap(gl2, `delete${kind}`, ([object]) => {
      if (!object || !alive.delete(object)) return
      live[key]--
      if (kind === 'Buffer') bufferBytes -= object.__bytes ?? 0
    })
  }

  const byteSize = (data) => (typeof data === 'number' ? data : (data?.byteLength ?? 0))
  const bound = new Map()
  wrap(gl2, 'bindBuffer', ([target, buffer]) => void bound.set(target, buffer))
  wrap(gl2, 'bufferData', ([target, data]) => {
    const buffer = bound.get(target)
    const bytes = byteSize(data)
    if (buffer) {
      bufferBytes += bytes - (buffer.__bytes ?? 0)
      buffer.__bytes = bytes
    }
    if (frame) frame.bufferUpload += bytes
  })
  wrap(gl2, 'bufferSubData', ([, , data, , length]) => {
    if (frame) frame.bufferUpload += length ? length * data.BYTES_PER_ELEMENT : byteSize(data)
  })
  for (const name of ['texSubImage2D', 'texImage2D']) {
    wrap(gl2, name, (args) => {
      if (!frame) return
      const [width, height] = name === 'texImage2D' ? [args[3], args[4]] : [args[4], args[5]]
      if (args.length >= 9) frame.textureUpload += width * height * 4
      frame.textureUploads++
    })
  }

  // One GPU timer query per animation callback that draws
  let query
  const pending = []
  const openQuery = (gl) => {
    if (!frame || query) return
    gl.__timer ??= gl.getExtension('EXT_disjoint_timer_query_webgl2')
    if (!gl.__timer) return
    query = { gl, id: gl.createQuery() }
    gl.beginQuery(gl.__timer.TIME_ELAPSED_EXT, query.id)
  }
  const triangles = (gl, mode, count) => (mode === gl.TRIANGLES ? count / 3 : 0)
  for (const [name, countArg, instanceArg] of [
    ['drawElements', 1],
    ['drawArrays', 2],
    ['drawElementsInstanced', 1, 4],
    ['drawArraysInstanced', 2, 3],
    ['drawRangeElements', 3],
  ]) {
    wrap(gl2, name, function (args) {
      if (!frame) return
      openQuery(this)
      frame.draws++
      if (args[0] === this.POINTS) frame.points += args[countArg]
      frame.triangles += triangles(this, args[0], args[countArg]) * (args[instanceArg] ?? 1)
    })
  }

  const raf = window.requestAnimationFrame.bind(window)
  let callbacksThisFrame = 0
  window.requestAnimationFrame = (callback) =>
    raf((now) => {
      callbacksThisFrame++
      const start = performance.now()
      try {
        callback(now)
      } finally {
        if (frame) frame.cpu += performance.now() - start
        if (query) {
          query.gl.endQuery(query.gl.__timer.TIME_ELAPSED_EXT)
          pending.push(query)
          query = undefined
        }
      }
    })

  const listeners = { window: 0, document: 0, media: 0 }
  const track = (target, key) => {
    const seen = new Map()
    const add = target.addEventListener
    const remove = target.removeEventListener
    const id = (type, options) =>
      `${type}:${typeof options === 'object' ? Boolean(options?.capture) : Boolean(options)}`
    target.addEventListener = function (type, listener, options) {
      const set = seen.get(listener) ?? new Set()
      if (listener && !set.has(id(type, options)) && !options?.once) {
        set.add(id(type, options))
        seen.set(listener, set)
        listeners[key]++
      }
      return add.call(this, type, listener, options)
    }
    target.removeEventListener = function (type, listener, options) {
      if (seen.get(listener)?.delete(id(type, options))) listeners[key]--
      return remove.call(this, type, listener, options)
    }
  }
  track(window, 'window')
  track(document, 'document')
  wrap(MediaQueryList.prototype, 'addEventListener', () => void listeners.media++)
  wrap(MediaQueryList.prototype, 'removeEventListener', () => void listeners.media--)

  const collectGpu = (samples) => {
    for (let i = pending.length - 1; i >= 0; i--) {
      const { gl, id } = pending[i]
      if (!gl.getQueryParameter(id, gl.QUERY_RESULT_AVAILABLE)) continue
      if (!gl.getParameter(gl.__timer.GPU_DISJOINT_EXT)) {
        samples.push(gl.getQueryParameter(id, gl.QUERY_RESULT) / 1e6)
      }
      gl.deleteQuery(id)
      pending.splice(i, 1)
    }
  }
  const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0
  const at = (list, q) => [...list].sort((a, b) => a - b)[Math.floor((list.length - 1) * q)] ?? 0
  const round = (n) => Math.round(n * 100) / 100

  window.__probe = {
    live: () => ({
      ...live,
      contexts: [...contexts].filter((context) => !context.isContextLost()).length,
      bufferMB: round(bufferBytes / 1048576),
      listeners: { ...listeners },
    }),
    /** Records frames for `ms` and summarizes them. */
    sample: (ms) =>
      new Promise((resolve) => {
        const blank = () => ({
          cpu: 0,
          draws: 0,
          points: 0,
          triangles: 0,
          bufferUpload: 0,
          textureUpload: 0,
          textureUploads: 0,
        })
        const frames = []
        const deltas = []
        const gpu = []
        let last
        const start = performance.now()
        const step = (now) => {
          if (frame && last !== undefined) {
            frame.callbacks = callbacksThisFrame
            frames.push(frame)
            deltas.push(now - last)
          }
          callbacksThisFrame = 0
          last = now
          collectGpu(gpu)
          if (now - start < ms) {
            frame = blank()
            raf(step)
            return
          }
          frame = undefined
          const pick = (key) => frames.map((item) => item[key])
          const sum = deltas.reduce((total, delta) => total + delta, 0)
          resolve({
            fps: round((deltas.length * 1000) / sum),
            frameP95: round(at(deltas, 0.95)),
            frameMax: round(at(deltas, 1)),
            cpuMs: round(median(pick('cpu'))),
            cpuP95: round(at(pick('cpu'), 0.95)),
            gpuMs: gpu.length ? round(median(gpu)) : null,
            draws: median(pick('draws')),
            points: median(pick('points')),
            triangles: Math.round(median(pick('triangles'))),
            bufferKB: round(pick('bufferUpload').reduce((a, b) => a + b, 0) / frames.length / 1024),
            textureKB: round(
              pick('textureUpload').reduce((a, b) => a + b, 0) / frames.length / 1024,
            ),
            callbacks: median(pick('callbacks')),
          })
        }
        raf(step)
      }),
  }
}

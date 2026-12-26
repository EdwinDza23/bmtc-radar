import * as THREE from 'three'

export const ATLAS_SIZE = 2048
const PIXELS_PER_METER = 96
const GAP = 8

/** What a spot is made of; one canvas holds the colour, a second one the rest. */
export type Finish = {
  color: string
  /** 1 takes the vehicle's own paint, tinted by the colour. */
  paint?: number
  /** 0 is matt, 1 is a mirror. */
  gloss?: number
  /** 1 for lamps, which glow in their own colour; 0.25 for windows, lit from inside at night. */
  light?: number
}

export const FINISHES = {
  paint: { color: '#ffffff', paint: 1, gloss: 0.72 },
  glass: { color: '#0b1114', gloss: 0.97 },
  rubber: { color: '#17181a', gloss: 0.12 },
  plastic: { color: '#232527', gloss: 0.4 },
  gap: { color: '#0a0b0c', gloss: 0.1 },
  alloy: { color: '#aeb3b8', gloss: 0.72 },
  steel: { color: '#6d7276', gloss: 0.5 },
  chrome: { color: '#d5d9dc', gloss: 0.9 },
  lamp: { color: '#f2f5f4', gloss: 0.9, light: 1 },
  tail: { color: '#b01016', gloss: 0.82, light: 1 },
  amber: { color: '#e07b14', gloss: 0.82 },
  /** Glass with a lit cabin behind it at night. */
  cabin: { color: '#0b1114', gloss: 0.97, light: 0.25 },
  seat: { color: '#3a2c26', gloss: 0.35 },
  canvas: { color: '#15171a', gloss: 0.18 },
  autoYellow: { color: '#d9a514', gloss: 0.35 },
  skin: { color: '#8a5a3c', gloss: 0.3 },
  denim: { color: '#27344a', gloss: 0.1 },
  khaki: { color: '#8c7a55', gloss: 0.1 },
  shirt: { color: '#e8e4da', gloss: 0.1 },
  helmet: { color: '#1b1d22', gloss: 0.88 },
  wood: { color: '#7a5a3a', gloss: 0.15 },
  tarp: { color: '#3f5f7d', gloss: 0.25 },
  sack: { color: '#a89a7c', gloss: 0.06 },
  white: { color: '#e4e5e2', gloss: 0.6 },
  plateWhite: { color: '#e9e9e4', gloss: 0.5 },
  plateYellow: { color: '#e2b007', gloss: 0.5 },
  hair: { color: '#16120f', gloss: 0.35 },
} satisfies Record<string, Finish>
export type FinishName = keyof typeof FINISHES

const NAMES = Object.keys(FINISHES) as FinishName[]
const SWATCH = 24

/** Middle of a plain patch of one finish. */
export function swatch(name: FinishName): readonly [number, number] {
  const index = NAMES.indexOf(name)
  return [(index * SWATCH + SWATCH / 2) / ATLAS_SIZE, SWATCH / 2 / ATLAS_SIZE]
}

/** A flat drawing of a vehicle from one side: `u` runs to the right and `v` up, in metres. */
export type View = { x: number; y: number; u0: number; v0: number; width: number; height: number }

/** Hands out places in the atlas, row by row. */
export function createAtlasLayout() {
  let x = 0
  let y = SWATCH + GAP
  let row = 0
  return (u0: number, v0: number, u1: number, v1: number): View => {
    const width = Math.ceil((u1 - u0) * PIXELS_PER_METER)
    const height = Math.ceil((v1 - v0) * PIXELS_PER_METER)
    if (x + width > ATLAS_SIZE) {
      x = 0
      y += row + GAP
      row = 0
    }
    const view = { x, y, u0, v0, width, height }
    x += width + GAP
    row = Math.max(row, height)
    if (y + row > ATLAS_SIZE) throw new Error('The vehicle atlas is full')
    return view
  }
}

export function viewUv(view: View, u: number, v: number): readonly [number, number] {
  const px = Math.max(1, Math.min(view.width - 1, (u - view.u0) * PIXELS_PER_METER))
  const py = Math.max(1, Math.min(view.height - 1, view.height - (v - view.v0) * PIXELS_PER_METER))
  return [(view.x + px) / ATLAS_SIZE, (view.y + py) / ATLAS_SIZE]
}

type Shape = readonly (readonly [number, number])[]

/** Draws onto one view in metres, on both canvases at once. */
export type Painter = {
  /** A closed shape; `round` softens its corners. */
  fill: (shape: Shape, finish: Finish, round?: number) => void
  line: (shape: Shape, finish: Finish, width: number) => void
  rect: (u0: number, v0: number, u1: number, v1: number, finish: Finish, round?: number) => void
  disc: (u: number, v: number, radius: number, finish: Finish) => void
  text: (
    text: string,
    u: number,
    v: number,
    size: number,
    finish: Finish,
    options?: { weight?: number; maxWidth?: number; align?: CanvasTextAlign },
  ) => void
  /** Darkens (or lightens) the colour only, from one height to another. */
  shade: (v0: number, v1: number, from: string, to: string) => void
  /** Limits everything drawn inside `draw` to a shape. */
  within: (shape: Shape, draw: () => void) => void
}

export type AtlasContexts = {
  color: CanvasRenderingContext2D
  surface: CanvasRenderingContext2D
}

function surfaceStyle({ paint = 0, gloss = 0.3, light = 0 }: Finish): string {
  const byte = (value: number) => Math.round(value * 255)
  return `rgb(${byte(paint)},${byte(gloss)},${byte(light)})`
}

export function createPainter(
  contexts: AtlasContexts,
  view: View,
  scale = PIXELS_PER_METER,
): Painter {
  const both = [contexts.color, contexts.surface] as const
  const styled = (finish: Finish, draw: (context: CanvasRenderingContext2D) => void) => {
    contexts.color.fillStyle = contexts.color.strokeStyle = finish.color
    contexts.surface.fillStyle = contexts.surface.strokeStyle = surfaceStyle(finish)
    for (const context of both) draw(context)
  }
  const at = ([u, v]: readonly [number, number]): [number, number] => [
    view.x + (u - view.u0) * scale,
    view.y + view.height - (v - view.v0) * scale,
  ]
  const trace = (context: CanvasRenderingContext2D, shape: Shape, close: boolean, round = 0) => {
    context.beginPath()
    if (round > 0) {
      const points = shape.map(at)
      const last = points.at(-1)!
      context.moveTo((last[0] + points[0]![0]) / 2, (last[1] + points[0]![1]) / 2)
      points.forEach((point, i) => {
        context.arcTo(...point, ...points[(i + 1) % points.length]!, round * scale)
      })
    } else shape.forEach((point, i) => context[i ? 'lineTo' : 'moveTo'](...at(point)))
    if (close) context.closePath()
  }
  const box = (context: CanvasRenderingContext2D) => {
    context.save()
    context.beginPath()
    context.rect(view.x, view.y, view.width, view.height)
    context.clip()
  }
  const inBox = (finish: Finish, draw: (context: CanvasRenderingContext2D) => void) =>
    styled(finish, (context) => {
      box(context)
      draw(context)
      context.restore()
    })
  const painter: Painter = {
    fill: (shape, finish, round) =>
      inBox(finish, (context) => {
        trace(context, shape, true, round)
        context.fill()
      }),
    line: (shape, finish, width) =>
      inBox(finish, (context) => {
        trace(context, shape, false)
        context.lineWidth = width * scale
        context.lineJoin = context.lineCap = 'round'
        context.stroke()
      }),
    rect: (u0, v0, u1, v1, finish, round = 0) => {
      const [x, y] = at([u0, v1])
      inBox(finish, (context) => {
        context.beginPath()
        context.roundRect(x, y, (u1 - u0) * scale, (v1 - v0) * scale, round * scale)
        context.fill()
      })
    },
    disc: (u, v, radius, finish) =>
      inBox(finish, (context) => {
        context.beginPath()
        context.arc(...at([u, v]), radius * scale, 0, Math.PI * 2)
        context.fill()
      }),
    text: (text, u, v, size, finish, { weight = 700, maxWidth, align = 'center' } = {}) =>
      inBox(finish, (context) => {
        context.font = `${weight} ${size * scale}px "Manrope Variable", "Noto Sans Kannada", Tunga, Arial, sans-serif`
        context.textAlign = align
        context.textBaseline = 'middle'
        context.fillText(text, ...at([u, v]), maxWidth && maxWidth * scale)
      }),
    shade: (v0, v1, from, to) => {
      const context = contexts.color
      const [, y0] = at([0, v0])
      const [, y1] = at([0, v1])
      const gradient = context.createLinearGradient(0, y0, 0, y1)
      gradient.addColorStop(0, from)
      gradient.addColorStop(1, to)
      box(context)
      context.globalCompositeOperation = 'multiply'
      context.fillStyle = gradient
      context.fillRect(view.x, Math.min(y0, y1), view.width, Math.abs(y1 - y0))
      context.restore()
    },
    within: (shape, draw) => {
      for (const context of both) {
        context.save()
        trace(context, shape, true)
        context.clip()
      }
      draw()
      for (const context of both) context.restore()
    },
  }
  return painter
}

export type AtlasTextures = { color: THREE.Texture; surface: THREE.Texture }

/** Paints an atlas; without a canvas (in tests) every spot is plain paint. */
export function paintAtlas(
  width: number,
  height: number,
  paint: (contexts: AtlasContexts) => void,
): AtlasTextures {
  const make = (canvas: HTMLCanvasElement | undefined, isColor: boolean) => {
    const plain = isColor ? [255, 255, 255, 255] : [255, 180, 0, 255]
    const texture = canvas
      ? new THREE.CanvasTexture(canvas)
      : new THREE.DataTexture(new Uint8Array(plain), 1, 1)
    if (isColor) texture.colorSpace = THREE.SRGBColorSpace
    texture.flipY = false
    texture.anisotropy = 4
    texture.generateMipmaps = true
    texture.minFilter = THREE.LinearMipmapLinearFilter
    texture.needsUpdate = true
    // The canvas is only needed until its first upload
    if (canvas) texture.onUpdate = () => (canvas.width = canvas.height = 0)
    return texture
  }
  if (typeof document === 'undefined') {
    return { color: make(undefined, true), surface: make(undefined, false) }
  }
  const canvases = [0, 1].map(() => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    return canvas
  }) as [HTMLCanvasElement, HTMLCanvasElement]
  const [color, surface] = canvases.map((canvas) => canvas.getContext('2d')!) as [
    CanvasRenderingContext2D,
    CanvasRenderingContext2D,
  ]
  color.fillStyle = '#ffffff'
  surface.fillStyle = surfaceStyle(FINISHES.paint)
  for (const context of [color, surface]) context.fillRect(0, 0, width, height)
  paint({ color, surface })
  return { color: make(canvases[0], true), surface: make(canvases[1], false) }
}

export function paintSwatches({ color, surface }: AtlasContexts) {
  NAMES.forEach((name, i) => {
    color.fillStyle = FINISHES[name].color
    surface.fillStyle = surfaceStyle(FINISHES[name])
    for (const context of [color, surface]) context.fillRect(i * SWATCH, 0, SWATCH, SWATCH)
  })
}

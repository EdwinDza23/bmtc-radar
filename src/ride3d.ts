import * as THREE from 'three'
import { MercatorCoordinate, type CustomLayerInterface } from 'maplibre-gl'
import type { RideCamera, RideLightingMode } from './core/tracking'

export type RideBusPoint = {
  lat: number
  lon: number
  bearing?: number
  camera?: RideCamera
  lighting?: RideLightingMode
}

export function createRideBusLayer(getBus: () => RideBusPoint | undefined): CustomLayerInterface {
  const scene = new THREE.Scene()
  const bus = new THREE.Group()
  const geometries: THREE.BufferGeometry[] = []
  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g)
    return g
  }

  const green = new THREE.MeshStandardMaterial({ color: '#07845e', roughness: 0.65 })
  const dark = new THREE.MeshStandardMaterial({ color: '#17242b', roughness: 0.82 })
  const glass = new THREE.MeshStandardMaterial({
    color: '#9bc9d5',
    roughness: 0.2,
    metalness: 0.14,
    emissive: 0x000000,
    emissiveIntensity: 0,
  })
  const light = new THREE.MeshStandardMaterial({
    color: '#fff0ae',
    emissive: '#f0b840',
    emissiveIntensity: 1.0,
  })
  const taillight = new THREE.MeshStandardMaterial({
    color: '#ff5252',
    emissive: '#c82424',
    emissiveIntensity: 0.8,
  })
  const shadowMat = new THREE.MeshBasicMaterial({
    color: '#08121a',
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  })

  const box = (
    width: number,
    length: number,
    height: number,
    material: THREE.Material,
    x: number,
    y: number,
    z: number,
  ) => {
    const mesh = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(width, length, height)), material)
    mesh.position.set(x, y, z)
    bus.add(mesh)
    return mesh
  }

  const shadow = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(3.2, 12.2)), shadowMat)
  shadow.position.set(0, 0, 0.05)
  bus.add(shadow)

  box(2.42, 11.4, 3.18, green, 0, 0, 2.05)
  box(2.18, 10.1, 0.18, dark, 0, 0, 0.55)
  box(1.9, 0.12, 0.78, glass, 0, 5.75, 2.72)
  box(1.82, 0.12, 0.72, dark, 0, -5.75, 2.66)
  box(0.76, 0.08, 0.1, light, -0.68, 5.83, 1.48)
  box(0.76, 0.08, 0.1, light, 0.68, 5.83, 1.48)
  box(0.56, 0.08, 0.1, taillight, -0.72, -5.83, 1.38)
  box(0.56, 0.08, 0.1, taillight, 0.72, -5.83, 1.38)
  box(2.28, 11.1, 0.14, dark, 0, 0, 3.68)

  const windowGeo = trackGeo(new THREE.BoxGeometry(0.06, 0.88, 0.76))
  const wheelGeo = trackGeo(new THREE.CylinderGeometry(0.48, 0.48, 0.2, 14))
  for (const side of [-1, 1]) {
    for (const y of [-4.35, -3.15, -1.95, -0.75, 0.45, 1.65, 2.85, 4.05]) {
      const win = new THREE.Mesh(windowGeo, glass)
      win.position.set(side * 1.235, y, 2.72)
      bus.add(win)
    }
    for (const y of [-3.75, 3.62]) {
      const wheel = new THREE.Mesh(wheelGeo, dark)
      wheel.rotation.z = Math.PI / 2
      wheel.position.set(side * 1.23, y, 0.65)
      bus.add(wheel)
    }
  }
  scene.add(bus)

  const hemi = new THREE.HemisphereLight(0xe8f4ff, 0x52654e, 2.15)
  scene.add(hemi)
  const sun = new THREE.DirectionalLight(0xffffff, 2.4)
  sun.position.set(-20, -25, 42)
  scene.add(sun)

  const camera = new THREE.Camera()
  const translate = new THREE.Matrix4()
  const scale = new THREE.Matrix4()
  const rotate = new THREE.Matrix4()
  const mercatorPosition = new THREE.Vector3()
  let renderer: THREE.WebGLRenderer | undefined
  let lastLighting: RideLightingMode = 'day'

  return {
    id: 'bmtc-ride-bus',
    type: 'custom',
    renderingMode: '3d',
    onAdd(map, gl) {
      try {
        const flip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL)
        const alpha = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL)
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
        renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl })
        renderer.autoClear = false
        renderer.outputColorSpace = THREE.SRGBColorSpace
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip)
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, alpha)
      } catch (error) {
        console.warn('The 3D bus model could not be initialized:', error)
      }
    },
    render(_gl, args) {
      const point = getBus()
      if (!point || !renderer) return

      if (point.camera === 'map') {
        bus.visible = false
        return
      }
      bus.visible = true

      const lighting = point.lighting ?? 'day'
      if (lighting !== lastLighting) {
        lastLighting = lighting
        if (lighting === 'night') {
          hemi.color.setHex(0x6280ad)
          hemi.groundColor.setHex(0x18212b)
          hemi.intensity = 1.25
          sun.color.setHex(0x9bbdff)
          sun.intensity = 1.1
          glass.emissive.setHex(0xffe2a8)
          glass.emissiveIntensity = 0.45
          light.emissiveIntensity = 2.2
          taillight.emissiveIntensity = 1.6
        } else if (lighting === 'sunset') {
          hemi.color.setHex(0xffcda3)
          hemi.groundColor.setHex(0x40354a)
          hemi.intensity = 1.75
          sun.color.setHex(0xffab66)
          sun.intensity = 2.1
          glass.emissive.setHex(0xffcf87)
          glass.emissiveIntensity = 0.22
          light.emissiveIntensity = 1.4
          taillight.emissiveIntensity = 1.2
        } else {
          hemi.color.setHex(0xe8f4ff)
          hemi.groundColor.setHex(0x52654e)
          hemi.intensity = 2.15
          sun.color.setHex(0xffffff)
          sun.intensity = 2.4
          glass.emissive.setHex(0x000000)
          glass.emissiveIntensity = 0
          light.emissiveIntensity = 1.0
          taillight.emissiveIntensity = 0.8
        }
      }

      const mercator = MercatorCoordinate.fromLngLat([point.lon, point.lat])
      const metres = mercator.meterInMercatorCoordinateUnits()
      mercatorPosition.set(mercator.x, mercator.y, mercator.z)
      translate.makeTranslation(mercatorPosition.x, mercatorPosition.y, mercatorPosition.z)
      scale.makeScale(metres, -metres, metres)
      rotate.makeRotationZ(-((point.bearing ?? 0) * Math.PI) / 180)
      camera.projectionMatrix
        .fromArray(args.defaultProjectionData.mainMatrix)
        .multiply(translate)
        .multiply(scale)
        .multiply(rotate)
      renderer.resetState()
      renderer.clearDepth()
      renderer.render(scene, camera)
    },
    onRemove() {
      for (const geometry of geometries) geometry.dispose()
      green.dispose()
      dark.dispose()
      glass.dispose()
      light.dispose()
      taillight.dispose()
      shadowMat.dispose()
      renderer?.dispose()
      renderer = undefined
    },
  }
}

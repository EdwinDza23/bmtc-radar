import * as THREE from 'three'
import { MercatorCoordinate, type CustomLayerInterface } from 'maplibre-gl'

export type RideBusPoint = {
  lat: number
  lon: number
  bearing?: number
}

export function createRideBusLayer(getBus: () => RideBusPoint | undefined): CustomLayerInterface {
  const scene = new THREE.Scene()
  const bus = new THREE.Group()
  const green = new THREE.MeshStandardMaterial({ color: '#07845e', roughness: 0.72 })
  const dark = new THREE.MeshStandardMaterial({ color: '#17242b', roughness: 0.84 })
  const glass = new THREE.MeshStandardMaterial({
    color: '#9bc9d5',
    roughness: 0.24,
    metalness: 0.08,
  })
  const light = new THREE.MeshStandardMaterial({ color: '#fff0ae', emissive: '#8f7130' })

  const box = (
    width: number,
    length: number,
    height: number,
    material: THREE.Material,
    x: number,
    y: number,
    z: number,
  ) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, length, height), material)
    mesh.position.set(x, y, z)
    bus.add(mesh)
    return mesh
  }

  box(2.42, 11.4, 3.18, green, 0, 0, 2.05)
  box(2.18, 10.1, 0.18, dark, 0, 0, 0.55)
  box(1.9, 0.12, 0.78, glass, 0, 5.75, 2.72)
  box(1.82, 0.12, 0.72, dark, 0, -5.75, 2.66)
  box(0.76, 0.08, 0.1, light, -0.68, 5.83, 1.48)
  box(0.76, 0.08, 0.1, light, 0.68, 5.83, 1.48)
  box(2.28, 11.1, 0.14, dark, 0, 0, 3.68)

  for (const side of [-1, 1]) {
    for (const y of [-4.35, -3.15, -1.95, -0.75, 0.45, 1.65, 2.85, 4.05]) {
      box(0.06, 0.88, 0.76, glass, side * 1.235, y, 2.72)
    }
    for (const y of [-3.75, 3.62]) {
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.48, 0.2, 12), dark)
      wheel.rotation.z = Math.PI / 2
      wheel.position.set(side * 1.23, y, 0.65)
      bus.add(wheel)
    }
  }
  scene.add(bus)
  scene.add(new THREE.HemisphereLight(0xe8f4ff, 0x52654e, 2.15))
  const sun = new THREE.DirectionalLight(0xffffff, 2.5)
  sun.position.set(-20, -25, 42)
  scene.add(sun)

  const camera = new THREE.Camera()
  const translate = new THREE.Matrix4()
  const scale = new THREE.Matrix4()
  const rotate = new THREE.Matrix4()
  const mercatorPosition = new THREE.Vector3()
  let renderer: THREE.WebGLRenderer | undefined

  return {
    id: 'bmtc-ride-bus',
    type: 'custom',
    renderingMode: '3d',
    onAdd(map, gl) {
      try {
        renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl })
        renderer.autoClear = false
        renderer.outputColorSpace = THREE.SRGBColorSpace
      } catch (error) {
        console.warn('The 3D bus model could not be initialized:', error)
      }
    },
    render(_gl, args) {
      const point = getBus()
      if (!point || !renderer) return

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
      renderer.render(scene, camera)
    },
    onRemove() {
      bus.traverse((object) => {
        if (object instanceof THREE.Mesh) object.geometry.dispose()
      })
      green.dispose()
      dark.dispose()
      glass.dispose()
      light.dispose()
      renderer?.dispose()
      renderer = undefined
    },
  }
}

import * as THREE from 'three'
import type { RideLightingMode } from '../../../core/tracking.ts'
import type { AtlasTextures } from './vehicle-paint.ts'

const LAMPS: Record<
  RideLightingMode,
  { head: number; tail: number; brake: number; cabin: number }
> = {
  day: { head: 0, tail: 0.02, brake: 1.1, cabin: 0 },
  sunset: { head: 2.2, tail: 0.7, brake: 2.2, cabin: 0.16 },
  night: { head: 4.5, tail: 1.1, brake: 3.4, cabin: 0.42 },
}

export type VehicleMaterial = {
  material: THREE.MeshStandardMaterial
  setLighting: (mode: RideLightingMode) => void
}

/**
 * One material for every road vehicle. The atlas says what each spot is made of; `motion` turns and
 * steers the wheels and lights the brake lamps, so that a moving vehicle stays a single draw call.
 */
export function createVehicleMaterial(atlas: AtlasTextures): VehicleMaterial {
  const material = new THREE.MeshStandardMaterial({ map: atlas.color, envMapIntensity: 1.25 })
  const uniforms = {
    surfaceMap: { value: atlas.surface },
    lampPower: { value: new THREE.Vector4() },
  }
  const setLighting = (mode: RideLightingMode) => {
    const { head, tail, brake, cabin } = LAMPS[mode]
    uniforms.lampPower.value.set(head, tail, brake, cabin)
  }
  setLighting('day')
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = `
      attribute vec4 axle;
      attribute vec4 arch;
      #ifdef USE_INSTANCING
        attribute vec4 motion;
      #else
        uniform vec4 motion;
      #endif
      varying vec3 vSpot;
      varying vec4 vArch;
      varying float vBrake;
      vec3 turnWheel(vec3 v) {
        float roll = -motion.x / axle.z;
        v.yz = mat2(cos(roll), sin(roll), -sin(roll), cos(roll)) * v.yz;
        if (axle.w > 1.5) v.xy = mat2(cos(motion.y), sin(motion.y), -sin(motion.y), cos(motion.y)) * v.xy;
        return v;
      }
      ${shader.vertexShader
        .replace(
          '#include <beginnormal_vertex>',
          '#include <beginnormal_vertex>\nif (axle.w > 0.5) objectNormal = turnWheel(objectNormal);',
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          if (axle.w > 0.5) transformed = axle.xyz + turnWheel(position - axle.xyz);
          vSpot = position;
          vArch = arch;
          vBrake = motion.z;`,
        )}`
    shader.fragmentShader = `
      uniform sampler2D surfaceMap;
      uniform vec4 lampPower;
      varying vec3 vSpot;
      varying vec4 vArch;
      varying float vBrake;
      ${shader.fragmentShader
        .replace(
          '#include <map_fragment>',
          `
          if (vArch.z > 0.0 && abs(vSpot.x) > 0.3) {
            vec2 gap = vec2(min(abs(vSpot.y - vArch.x), abs(vSpot.y - vArch.y)), vSpot.z - vArch.w);
            if (dot(gap, gap) < vArch.z * vArch.z) discard;
          }
          vec4 surface = texture2D(surfaceMap, vMapUv);
          vec3 drawn = texture2D(map, vMapUv).rgb;
          vec3 painted = vec3(1.0);
          #if defined(USE_COLOR) || defined(USE_INSTANCING_COLOR)
            painted = vColor.rgb;
          #endif
          diffuseColor.rgb = mix(drawn, drawn * painted, surface.r);
          // Road dust creeps up from the sills
          float dust = 0.34 * smoothstep(0.75, 0.1, vSpot.z) * (1.0 - surface.b);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.3, 0.25, 0.19), dust);`,
        )
        .replace('#include <color_fragment>', '')
        .replace(
          '#include <roughnessmap_fragment>',
          'float roughnessFactor = mix(1.0 - surface.g, 0.9, dust);',
        )
        .replace(
          '#include <emissivemap_fragment>',
          `
          float forward = step(0.0, vSpot.y);
          totalEmissiveRadiance += drawn * smoothstep(0.62, 0.95, surface.b) * mix(lampPower.y + vBrake * lampPower.z, lampPower.x, forward);
          totalEmissiveRadiance += vec3(1.0, 0.8, 0.52) * smoothstep(0.1, 0.22, surface.b) * smoothstep(0.5, 0.3, surface.b) * lampPower.w;`,
        )}`
    if (!shader.uniforms.motion) shader.uniforms.motion = { value: new THREE.Vector4() }
  }
  material.customProgramCacheKey = () => 'road-vehicle'
  return { material, setLighting }
}

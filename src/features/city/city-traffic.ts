import {
  exitsOf,
  junctionClearance,
  roadPose,
  type CityNode,
  type CityPoint,
  type CityRoad,
  type RoadExit,
  type RoadNetwork,
  type RoadPose,
} from './city-roads.ts'
import { VEHICLES, type VehicleKind } from './vehicles/vehicle-types.ts'

/** A real bus, whose position is reported and which simulated traffic must keep clear of. */
export type LiveVehicle = CityPoint & {
  dx: number
  dy: number
  speed: number
  length: number
  width: number
}

/** The way through a junction, from one road's lane to the next one's. */
type Turn = {
  points: [CityPoint, CityPoint, CityPoint, CityPoint]
  length: number
  /** Comfortable speed around the bend. */
  speed: number
}

type RouteStep = RoadExit & { left: number; turn: Turn; node: CityNode; contested: boolean }

export type TrafficVehicle = CityPoint & {
  kind: VehicleKind
  paint: number
  length: number
  width: number
  road: CityRoad
  forward: boolean
  /** Metres into the road, or into the turn while `turning`. */
  along: number
  turning: boolean
  /** Lateral place left of the centreline, and where it is heading. */
  left: number
  wantedLeft: number
  /** Where it goes next, at least as far as it has to look ahead. */
  route: RouteStep[]
  speed: number
  acceleration: number
  /** Share of the usual speed that this driver likes. */
  pace: number
  dx: number
  dy: number
  /** Front wheel angle in radians, positive to the left. */
  steer: number
  rolled: number
  braking: number
  waited: number
  laneChangeIn: number
  /** The junction it may cross. */
  granted?: CityNode
  /** Set while a real bus is right behind: it then has to move on. */
  hurry: number
  seed: number
}

type Behaviour = { acceleration: number; pace: number; gap: number }
const BEHAVIOUR: Record<VehicleKind, Behaviour> = {
  hatchback: { acceleration: 1.8, pace: 1, gap: 1.5 },
  sedan: { acceleration: 1.8, pace: 1, gap: 1.6 },
  suv: { acceleration: 1.8, pace: 1.02, gap: 1.6 },
  auto: { acceleration: 1.3, pace: 0.8, gap: 1.1 },
  motorcycle: { acceleration: 2.4, pace: 1.1, gap: 0.8 },
  scooter: { acceleration: 2, pace: 0.95, gap: 0.8 },
  minitruck: { acceleration: 1.2, pace: 0.82, gap: 1.8 },
  van: { acceleration: 1.3, pace: 0.88, gap: 1.8 },
  truck: { acceleration: 0.8, pace: 0.72, gap: 2.4 },
  coach: { acceleration: 0.9, pace: 0.82, gap: 2.4 },
}

/** Rough shares of vehicles on Bengaluru's roads, where two in three are two-wheelers. */
const MIX: Record<VehicleKind, { share: number; narrowest: number }> = {
  motorcycle: { share: 26, narrowest: 7 },
  scooter: { share: 26, narrowest: 7 },
  auto: { share: 13, narrowest: 7 },
  hatchback: { share: 13, narrowest: 7 },
  suv: { share: 8, narrowest: 6 },
  sedan: { share: 6, narrowest: 6 },
  minitruck: { share: 3, narrowest: 6 },
  van: { share: 2, narrowest: 5 },
  truck: { share: 2, narrowest: 4 },
  coach: { share: 1.5, narrowest: 3 },
}

/** Vehicles per kilometre of lane by road class. */
const DENSITY = [20, 24, 28, 26, 20, 11, 6, 3]
const LOOK_AHEAD_M = 60
const COMFORT_BRAKING = 2.4
const isTwoWheeler = (kind: VehicleKind) => kind === 'motorcycle' || kind === 'scooter'

function bezier(points: Turn['points'], t: number): RoadPose {
  const [a, b, c, d] = points
  const s = 1 - t
  const mix = (k: 'x' | 'y') =>
    s ** 3 * a[k] + 3 * s * s * t * b[k] + 3 * s * t * t * c[k] + t ** 3 * d[k]
  const slope = (k: 'x' | 'y') =>
    s * s * (b[k] - a[k]) + 2 * s * t * (c[k] - b[k]) + t * t * (d[k] - c[k])
  const dx = slope('x')
  const dy = slope('y')
  const length = Math.hypot(dx, dy) || 1
  return { x: mix('x'), y: mix('y'), dx: dx / length, dy: dy / length }
}

function buildTurn(from: RoadPose, to: RoadPose): Turn {
  const direct = Math.hypot(to.x - from.x, to.y - from.y)
  const angle = Math.acos(Math.max(-1, Math.min(1, from.dx * to.dx + from.dy * to.dy)))
  // The handle length that makes a cubic follow a circle, and a straight line at angle 0
  const handle =
    direct * (angle < 0.05 ? 0.33 : (4 / 3) * (Math.tan(angle / 4) / (2 * Math.sin(angle / 2))))
  const reach = Math.min(handle, direct)
  const points: Turn['points'] = [
    from,
    { x: from.x + from.dx * reach, y: from.y + from.dy * reach },
    { x: to.x - to.dx * reach, y: to.y - to.dy * reach },
    to,
  ]
  let length = 0
  let last: CityPoint = from
  for (let i = 1; i <= 6; i++) {
    const at = bezier(points, i / 6)
    length += Math.hypot(at.x - last.x, at.y - last.y)
    last = at
  }
  length = Math.max(0.1, length)
  return { points, length, speed: Math.max(2.4, Math.sqrt(2.1 * (length / Math.max(0.02, angle)))) }
}

/** True if two ways through a junction come too close for two vehicles to use them together. */
function turnsMeet(a: Turn, b: Turn, clearance: number): boolean {
  for (let i = 0; i <= 5; i++) {
    const p = bezier(a.points, i / 5)
    for (let j = 0; j <= 5; j++) {
      const q = bezier(b.points, j / 5)
      if (Math.hypot(p.x - q.x, p.y - q.y) < clearance) return true
    }
  }
  return false
}

const enterAt = (road: CityRoad, forward: boolean) => junctionClearance(road, forward)
const leaveAt = (road: CityRoad, forward: boolean) =>
  road.length - junctionClearance(road, !forward)

function headingChange(from: RoadPose, to: RoadPose): number {
  return Math.atan2(from.dx * to.dy - from.dy * to.dx, from.dx * to.dx + from.dy * to.dy)
}

export type TrafficSimulation = {
  vehicles: readonly TrafficVehicle[]
  /** Moves traffic on by `dt` seconds around `focus`. `busy` scales how many vehicles there are. */
  step: (options: {
    focus: CityPoint
    dt: number
    live: readonly LiveVehicle[]
    busy: number
  }) => void
  setLimits: (limits: { capacity: number; radius: number }) => void
}

/**
 * Mixed city traffic on the real road network. Each driver follows whoever is ahead in its lane,
 * changes lanes to get past, picks a way at every junction and waits there until it is clear.
 * Real buses are not moved by it: simulated vehicles give way to them.
 */
export function createTrafficSimulation(options: {
  network: RoadNetwork
  capacity: number
  radius: number
  random?: () => number
}): TrafficSimulation {
  const { network, random = Math.random } = options
  let { capacity, radius } = options
  let vehicles: TrafficVehicle[] = []

  type Spawning = { road: CityRoad; forward: boolean; upTo: number }
  let spawning: Spawning[] = []
  let spawnedVersion = -1
  let spawnedAt: CityPoint | undefined
  /** Seconds since the ride began here, and until when new streets fill up at once. */
  let clock = 0
  let fillUntil = 0

  const onRoad = new Map<CityRoad, TrafficVehicle[]>()
  const inJunction = new Map<CityNode, TrafficVehicle[]>()
  const listFor = <K>(map: Map<K, TrafficVehicle[]>, key: K) => {
    let list = map.get(key)
    if (!list) map.set(key, (list = []))
    return list
  }

  const lanePlaces = (road: CityRoad, kind: VehicleKind): number[] => {
    if (!isTwoWheeler(kind)) return road.lanes
    // Two-wheelers also use the space between and beside the cars
    const shift = road.laneWidth * 0.3
    return road.lanes.flatMap((left) => [left + shift, left - shift])
  }

  const chooseLane = (road: CityRoad, kind: VehicleKind, turning: number, near?: number) => {
    const places = lanePlaces(road, kind)
    if (turning > 0.6) return places[0]!
    if (turning < -0.6) return places.at(-1)!
    if (near !== undefined) {
      return places.reduce((a, b) => (Math.abs(b - near) < Math.abs(a - near) ? b : a))
    }
    // Slow vehicles keep left
    const slow = BEHAVIOUR[kind].pace < 0.85
    return places[Math.floor(random() ** (slow ? 2 : 1) * places.length * 0.999)]!
  }

  const leads = (exit: RoadExit) =>
    exitsOf(exit.road, exit.forward).length > 0 || exit.road.length > 150

  const extendRoute = (vehicle: TrafficVehicle) => {
    let { road, forward } = vehicle
    let left = vehicle.wantedLeft
    let ahead = vehicle.turning ? 0 : road.length - vehicle.along
    for (const step of vehicle.route) {
      road = step.road
      forward = step.forward
      left = step.left
      ahead += step.turn.length + road.length
    }
    while (ahead < LOOK_AHEAD_M && vehicle.route.length < 8) {
      const exits = exitsOf(road, forward)
      if (exits.length === 0) return
      const arrive = roadPose(road, forward, leaveAt(road, forward), left)
      let total = 0
      const weighed = exits.map((exit) => {
        const start = roadPose(exit.road, exit.forward, enterAt(exit.road, exit.forward))
        const angle = headingChange(arrive, start)
        // Most go straight on along the bigger road; nobody turns into a dead end without reason
        const straight = Math.abs(angle) > 2.6 ? 0.01 : Math.exp(-1.1 * angle * angle)
        const weight =
          straight * 1.7 ** (road.kind - exit.road.kind) * (leads(exit) ? 1 : 0.02) + 1e-4
        total += weight
        return { exit, angle, weight }
      })
      let pick = random() * total
      const chosen = weighed.find((w) => (pick -= w.weight) <= 0) ?? weighed[0]!
      const node = forward ? road.end : road.start
      const next = chosen.exit
      const nextLeft = chooseLane(
        next.road,
        vehicle.kind,
        chosen.angle,
        Math.abs(chosen.angle) > 0.6 ? undefined : left + (next.road.width - road.width) / 2,
      )
      // Get into the right lane before a turn
      if (Math.abs(chosen.angle) > 0.6) {
        left = chooseLane(road, vehicle.kind, chosen.angle)
        const last = vehicle.route.at(-1)
        if (last) {
          last.left = left
        } else if (!vehicle.turning) {
          vehicle.wantedLeft = left
        }
      }
      vehicle.route.push({
        ...next,
        left: nextLeft,
        node,
        contested: node.ends.length > 2,
        turn: buildTurn(
          roadPose(road, forward, leaveAt(road, forward), left),
          roadPose(next.road, next.forward, enterAt(next.road, next.forward), nextLeft),
        ),
      })
      road = next.road
      forward = next.forward
      left = nextLeft
      ahead += road.length
    }
  }

  const place = (vehicle: TrafficVehicle, dt: number) => {
    const turn = vehicle.turning ? vehicle.route[0]!.turn : undefined
    const pose = turn
      ? bezier(turn.points, Math.min(1, vehicle.along / turn.length))
      : roadPose(vehicle.road, vehicle.forward, vehicle.along, vehicle.left)
    if (dt > 0) {
      const moved = Math.max(0.02, vehicle.speed * dt)
      const bend = headingChange({ ...pose, dx: vehicle.dx, dy: vehicle.dy }, pose) / moved
      const steer = Math.atan(Math.max(-0.35, Math.min(0.35, bend)) * vehicle.length * 0.6)
      if (vehicle.speed > 0.3) vehicle.steer += (steer - vehicle.steer) * Math.min(1, dt * 6)
    }
    Object.assign(vehicle, pose)
  }

  const findSpawning = (focus: CityPoint) => {
    if (
      spawnedVersion === network.version() &&
      spawnedAt &&
      Math.hypot(focus.x - spawnedAt.x, focus.y - spawnedAt.y) < 40
    ) {
      return
    }
    // Streets that load just after the start get their traffic straight away
    if (spawnedVersion !== network.version() && clock < 12) fillUntil = clock + 0.3
    spawnedVersion = network.version()
    spawnedAt = { ...focus }
    spawning = []
    let upTo = 0
    for (const roads of network.tiles.values()) {
      for (const road of roads) {
        if (road.apart || road.length < 12) continue
        const middle = road.xs.length >> 1
        const away = Math.hypot(road.xs[middle]! - focus.x, road.ys[middle]! - focus.y)
        if (away - road.length / 2 > radius) continue
        const load = (road.length * road.lanes.length * DENSITY[road.kind]!) / 1000
        for (const forward of road.oneWay ? [true] : [true, false]) {
          upTo += load
          spawning.push({ road, forward, upTo })
        }
      }
    }
  }

  const trySpawn = (focus: CityPoint, live: readonly LiveVehicle[], nearest: number) => {
    const pick = random() * spawning.at(-1)!.upTo
    let low = 0
    let high = spawning.length - 1
    while (low < high) {
      const middle = (low + high) >> 1
      if (spawning[middle]!.upTo < pick) low = middle + 1
      else high = middle
    }
    const { road, forward } = spawning[low]!
    const kinds = (Object.keys(MIX) as VehicleKind[]).filter((k) => MIX[k].narrowest >= road.kind)
    let share = random() * kinds.reduce((sum, k) => sum + MIX[k].share, 0)
    const kind = kinds.find((k) => (share -= MIX[k].share) <= 0) ?? kinds[0]!
    const { length, width, paints } = VEHICLES[kind]
    const from = enterAt(road, forward) + length / 2
    const to = leaveAt(road, forward) - length / 2
    if (to <= from) return
    const along = from + random() * (to - from)
    const left = chooseLane(road, kind, 0)
    const pose = roadPose(road, forward, along, left)
    const away = Math.hypot(pose.x - focus.x, pose.y - focus.y)
    if (away > radius || away < nearest) return
    if (live.some((bus) => Math.hypot(bus.x - pose.x, bus.y - pose.y) < 22)) return
    for (const other of onRoad.get(road) ?? []) {
      if (other.forward !== forward) continue
      const room = (other.length + length) / 2 + 2 + other.speed * 0.6
      if (Math.abs(other.along - along) < room && Math.abs(other.left - left) < 2) return
    }
    const seed = random()
    const pace = BEHAVIOUR[kind].pace * (0.85 + 0.3 * random())
    const vehicle: TrafficVehicle = {
      ...pose,
      kind,
      paint: paints[Math.floor(random() * paints.length * 0.999)]!,
      length,
      width,
      road,
      forward,
      along,
      turning: false,
      left,
      wantedLeft: left,
      route: [],
      speed: road.speed * pace * 0.7,
      acceleration: 0,
      pace,
      steer: 0,
      rolled: seed * 10,
      braking: 0,
      waited: 0,
      laneChangeIn: seed * 6,
      hurry: 0,
      seed,
    }
    vehicles.push(vehicle)
    listFor(onRoad, road).push(vehicle)
  }

  /** The nearest vehicle that `vehicle` would run into: free metres between the two, and its speed. */
  type Leader = { gap: number; speed: number }
  const leaderOf = (vehicle: TrafficVehicle, left: number): Leader | undefined => {
    let best: Leader | undefined
    const consider = (other: TrafficVehicle, distance: number, sideways: number) => {
      if (other === vehicle || distance <= 0) return
      const apart = isTwoWheeler(vehicle.kind) || isTwoWheeler(other.kind) ? 0.15 : 0.35
      if (sideways > (vehicle.width + other.width) / 2 + apart) return
      const gap = distance - (vehicle.length + other.length) / 2
      if (!best || gap < best.gap) best = { gap, speed: other.speed }
    }
    let base = 0
    let { road, forward } = vehicle
    let place = left
    if (!vehicle.turning) {
      for (const other of onRoad.get(road) ?? []) {
        if (other.forward === forward) {
          consider(other, other.along - vehicle.along, Math.abs(other.left - place))
        }
      }
      base = leaveAt(road, forward) - vehicle.along
    } else {
      base = -vehicle.along
    }
    for (const step of vehicle.route) {
      if (base > LOOK_AHEAD_M) break
      for (const other of inJunction.get(step.node) ?? []) {
        const goes = other.route[0]
        if (!goes || !other.turning || other === vehicle) continue
        if (goes.road === step.road && goes.forward === step.forward) {
          // Both end up on the same road: what counts is who has less far to go
          const distance = base + step.turn.length - (goes.turn.length - other.along)
          consider(other, distance, Math.abs(goes.left - step.left))
        } else if (other.road === road && other.forward === forward && other.along < 6) {
          consider(other, base + other.along, Math.abs(other.left - place))
        }
      }
      base += step.turn.length
      for (const other of onRoad.get(step.road) ?? []) {
        if (other.forward !== step.forward) continue
        consider(
          other,
          base + other.along - enterAt(step.road, step.forward),
          Math.abs(other.left - step.left),
        )
      }
      base += leaveAt(step.road, step.forward) - enterAt(step.road, step.forward)
      road = step.road
      forward = step.forward
      place = step.left
      if (best) break
    }
    return best
  }

  const mayCross = (vehicle: TrafficVehicle, step: RouteStep, live: readonly LiveVehicle[]) => {
    const { node } = step
    for (const bus of live) {
      const x = node.x - bus.x
      const y = node.y - bus.y
      const ahead = x * bus.dx + y * bus.dy
      const together = vehicle.dx * bus.dx + vehicle.dy * bus.dy > 0.75
      // Wait for a real bus that is about to cross, or that still does
      const reach = 8 + bus.speed * 2.5
      if (!together && ahead > -10 && ahead < reach && Math.abs(x * bus.dy - y * bus.dx) < 9) {
        return false
      }
    }
    for (const other of listFor(inJunction, node)) {
      if (other === vehicle || (other.road === vehicle.road && other.forward === vehicle.forward)) {
        continue
      }
      const goes = other.route[0]
      if (goes && turnsMeet(step.turn, goes.turn, (vehicle.width + other.width) / 2 + 0.7)) {
        return false
      }
    }
    if (vehicle.waited > 7) return true
    // Do not stop in the middle of a junction
    for (const other of onRoad.get(step.road) ?? []) {
      if (other.forward !== step.forward || other.speed > 1.5) continue
      if (Math.abs(other.left - step.left) > (vehicle.width + other.width) / 2 + 0.2) continue
      const rear = other.along - other.length / 2 - enterAt(step.road, step.forward)
      if (rear < vehicle.length + 1) return false
    }
    // Give way to the bigger road
    for (const end of node.ends) {
      if (end.road.kind >= vehicle.road.kind || end.road === vehicle.road) continue
      for (const other of onRoad.get(end.road) ?? []) {
        if (other.forward === end.atStart || other.speed < 2) continue
        const goes = other.route[0]
        const far = leaveAt(other.road, other.forward) - other.along
        if (!goes || far > other.speed * 2.2) continue
        if (turnsMeet(step.turn, goes.turn, 2.2)) return false
      }
    }
    return true
  }

  const drive = (vehicle: TrafficVehicle, dt: number, live: readonly LiveVehicle[]) => {
    const { acceleration, gap: standing } = BEHAVIOUR[vehicle.kind]
    const limit = (vehicle.turning ? vehicle.route[0]!.road : vehicle.road).speed
    let wanted = limit * vehicle.pace
    const slowFor = (speed: number, distance: number) => {
      wanted = Math.min(wanted, Math.sqrt(speed * speed + 2 * 1.7 * Math.max(0, distance)))
    }

    let base = vehicle.turning
      ? -vehicle.along
      : leaveAt(vehicle.road, vehicle.forward) - vehicle.along
    if (!vehicle.turning) {
      // Bends within the road
      const reach = 4 + vehicle.speed * 1.2
      if (vehicle.along + reach < vehicle.road.length) {
        const bend = roadPose(vehicle.road, vehicle.forward, vehicle.along + reach)
        const angle = Math.abs(headingChange(vehicle, bend))
        if (angle > 0.12) wanted = Math.min(wanted, Math.max(3, Math.sqrt((2.4 * reach) / angle)))
      }
    }

    let leader = leaderOf(vehicle, vehicle.turning ? vehicle.left : vehicle.wantedLeft)
    const block = (gap: number, speed: number) => {
      if (!leader || gap < leader.gap) leader = { gap, speed }
    }
    const stopping = (vehicle.speed * vehicle.speed) / (2 * 2) + 5
    for (const [i, step] of vehicle.route.entries()) {
      if (base > LOOK_AHEAD_M) break
      if (step.turn.speed < 12) slowFor(step.turn.speed, base)
      const inside = i === 0 && vehicle.turning
      if (step.contested && !inside && vehicle.granted !== step.node) {
        const room = base - vehicle.length / 2
        if (room > stopping) break
        if (vehicle.hurry > 0 || (i === 0 && mayCross(vehicle, step, live))) {
          if (i === 0) {
            vehicle.granted = step.node
            vehicle.waited = 0
            // Counted as inside from now on, so that nobody else is let in
            listFor(inJunction, step.node).push(vehicle)
          }
        } else {
          block(Math.max(0.05, room - 0.4 + standing), 0)
          break
        }
      }
      base += step.turn.length + leaveAt(step.road, step.forward) - enterAt(step.road, step.forward)
    }
    if (vehicle.route.length === 0) block(base - vehicle.length / 2 + standing, 0)

    vehicle.hurry = 0
    for (const bus of live) {
      const x = bus.x - vehicle.x
      const y = bus.y - vehicle.y
      if (Math.abs(x) > 60 || Math.abs(y) > 60) continue
      const together = vehicle.dx * bus.dx + vehicle.dy * bus.dy
      const touching = (vehicle.width + bus.width) / 2 + 0.25
      const between = (vehicle.length + bus.length) / 2
      const ahead = x * vehicle.dx + y * vehicle.dy
      const aside = Math.abs(x * vehicle.dy - y * vehicle.dx)
      if (ahead > 0 && together > -0.5 && aside < touching + (1 - Math.abs(together)) * 5) {
        const free = ahead - (together > 0.7 ? between : (vehicle.length + bus.width) / 2 + 2)
        // Behind the bus, or cut off by it
        if (free > -2) block(Math.max(0.05, free), Math.max(0, bus.speed * together))
      }
      const behind = -(x * bus.dx + y * bus.dy)
      const besideBus = Math.abs(x * bus.dy - y * bus.dx)
      if (together > 0.5 && behind > 0 && besideBus < touching + 0.3) {
        const free = behind - between
        if (free < 4 + bus.speed * 1.3) {
          vehicle.hurry = Math.max(vehicle.hurry, bus.speed * (free < 4 ? 1.25 : 1.05))
        }
      }
    }

    // Intelligent Driver Model: keep a time gap to the leader and approach it gently
    const speed = vehicle.speed
    let push = acceleration * (1 - (speed / Math.max(0.5, wanted)) ** 4)
    if (leader) {
      const closing = speed - leader.speed
      const desired =
        standing +
        Math.max(
          0,
          speed * 0.95 + (speed * closing) / (2 * Math.sqrt(acceleration * COMFORT_BRAKING)),
        )
      push -= acceleration * (desired / Math.max(0.3, leader.gap)) ** 2
    }
    push = Math.max(-7, Math.min(acceleration, push))
    let next = Math.max(0, speed + push * dt)
    if (leader && leader.gap < 0.4 && leader.speed < 0.5) next = 0
    if (vehicle.hurry > next) next = Math.min(vehicle.hurry, speed + 5 * dt)
    vehicle.acceleration = dt > 0 ? (next - speed) / dt : 0
    vehicle.speed = next
    vehicle.waited = next < 0.5 ? vehicle.waited + dt : Math.max(0, vehicle.waited - dt * 4)

    const isBraking = vehicle.acceleration < -0.7 || next < 0.2 ? 1 : 0
    vehicle.braking += (isBraking - vehicle.braking) * Math.min(1, dt * 9)

    // Look for a freer lane
    vehicle.laneChangeIn -= dt
    const distanceLeft = leaveAt(vehicle.road, vehicle.forward) - vehicle.along
    if (
      !vehicle.turning &&
      vehicle.laneChangeIn <= 0 &&
      leader &&
      leader.gap < 10 + speed * 2 &&
      leader.speed < wanted * 0.75 &&
      distanceLeft > 25 &&
      speed > 0.6
    ) {
      vehicle.laneChangeIn = 1.5 + 3 * random()
      for (const left of lanePlaces(vehicle.road, vehicle.kind)) {
        const shift = Math.abs(left - vehicle.wantedLeft)
        if (shift < 0.3 || shift > vehicle.road.laneWidth * 1.2) continue
        const free = leaderOf(vehicle, left)
        if (free && free.gap < leader.gap + 6) continue
        const blocked =
          (onRoad.get(vehicle.road) ?? []).some(
            (other) =>
              other !== vehicle &&
              other.forward === vehicle.forward &&
              Math.abs(other.left - left) < (other.width + vehicle.width) / 2 + 0.25 &&
              Math.abs(other.along - vehicle.along) <
                (other.length + vehicle.length) / 2 +
                  1.5 +
                  (other.along < vehicle.along ? Math.max(0, other.speed - speed) * 2 : 0),
          ) ||
          live.some((bus) => Math.hypot(bus.x - vehicle.x, bus.y - vehicle.y) < bus.length / 2 + 9)
        if (blocked) continue
        vehicle.wantedLeft = left
        break
      }
    }
  }

  const advance = (vehicle: TrafficVehicle, dt: number) => {
    const distance = vehicle.speed * dt
    vehicle.along += distance
    vehicle.rolled += distance
    let lean = 0
    if (!vehicle.turning) {
      const gap = vehicle.wantedLeft - vehicle.left
      const most = Math.min(1.3, vehicle.speed * 0.22) * dt
      const shift = Math.max(-most, Math.min(most, gap * Math.min(1, dt * 1.6)))
      vehicle.left += shift
      lean = distance > 0.001 ? shift / distance : 0
    }
    for (let guard = 0; guard < 4; guard++) {
      if (vehicle.turning) {
        const step = vehicle.route[0]!
        if (vehicle.along < step.turn.length) break
        vehicle.along += enterAt(step.road, step.forward) - step.turn.length
        vehicle.road = step.road
        vehicle.forward = step.forward
        vehicle.left = vehicle.wantedLeft = step.left
        vehicle.turning = false
        vehicle.route.shift()
        if (vehicle.granted === step.node) vehicle.granted = undefined
      } else {
        const end = leaveAt(vehicle.road, vehicle.forward)
        if (vehicle.along < end) break
        const step = vehicle.route[0]
        if (!step) {
          vehicle.along = end
          vehicle.speed = 0
          break
        }
        vehicle.along -= end
        // From where it really is, which may be on its way to another lane
        step.turn = buildTurn(
          roadPose(vehicle.road, vehicle.forward, end, vehicle.left),
          roadPose(step.road, step.forward, enterAt(step.road, step.forward), step.left),
        )
        vehicle.turning = true
      }
    }
    place(vehicle, dt)
    if (lean) {
      // Point along the slanted path while changing lanes
      const { dx, dy } = vehicle
      const length = Math.hypot(1, lean)
      vehicle.dx = (dx - dy * lean) / length
      vehicle.dy = (dy + dx * lean) / length
    }
  }

  return {
    get vehicles() {
      return vehicles
    },
    setLimits(limits) {
      ;({ capacity, radius } = limits)
      spawnedVersion = -1
    },
    step({ focus, dt, live, busy }) {
      const loaded = new Set<CityRoad>()
      for (const roads of network.tiles.values()) for (const road of roads) loaded.add(road)
      const jumped =
        spawnedAt && Math.hypot(focus.x - spawnedAt.x, focus.y - spawnedAt.y) > radius * 0.6
      clock = jumped ? 0 : clock + dt
      if (jumped) fillUntil = 0.3
      vehicles = vehicles.filter((vehicle) => {
        const away = Math.hypot(vehicle.x - focus.x, vehicle.y - focus.y)
        if (away > radius + 30 || !loaded.has(vehicle.road)) return false
        if (vehicle.route.some((step) => !loaded.has(step.road))) {
          if (vehicle.turning) return false
          vehicle.route = []
          vehicle.granted = undefined
        }
        if (vehicle.waited > 25 && away > 90) return false
        // A real bus goes where it was reported, whoever is there
        return !live.some((bus) => {
          const x = vehicle.x - bus.x
          const y = vehicle.y - bus.y
          return (
            Math.abs(x * bus.dx + y * bus.dy) < (bus.length + vehicle.length) / 2 - 0.5 &&
            Math.abs(x * bus.dy - y * bus.dx) < (bus.width + vehicle.width) / 2 - 0.25
          )
        })
      })

      onRoad.clear()
      inJunction.clear()
      for (const vehicle of vehicles) {
        if (vehicle.turning || vehicle.granted) {
          const node = vehicle.turning ? vehicle.route[0]!.node : vehicle.granted!
          listFor(inJunction, node).push(vehicle)
        }
        if (!vehicle.turning) listFor(onRoad, vehicle.road).push(vehicle)
      }

      findSpawning(focus)
      if (spawning.length > 0) {
        const target = Math.min(capacity, spawning.at(-1)!.upTo * busy)
        // Once the streets are full, newcomers only appear far away
        const filling = clock <= fillUntil
        const nearest = filling ? 14 : radius * 0.72
        const tries = filling ? 300 : 6
        for (let i = 0; i < tries && vehicles.length < target; i++) trySpawn(focus, live, nearest)
      }

      for (const vehicle of vehicles) extendRoute(vehicle)
      if (dt <= 0) return
      const time = Math.min(dt, 0.12)
      for (const vehicle of vehicles) drive(vehicle, time, live)
      for (const vehicle of vehicles) advance(vehicle, time)
    },
  }
}

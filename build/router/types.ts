// Route-builder data shapes: hand-written guides in (data/guides/i<map>.json) and the precomputed route out.
// Types and one plain const only, so src/ can import them with no Node modules.

/** Per-segment flags of a precomputed line, OR'd together. */
export const SegFlag = { None: 0, Gap: 1 << 0, Lava: 1 << 1, Crossing: 1 << 2, Bridge: 1 << 3, Stair: 1 << 4 } as const
export type SegFlag = (typeof SegFlag)[keyof typeof SegFlag]

export type Role = 'boss' | 'rare' | 'optional' | 'objective'

/** A declarative fix to the floor model. Coordinates are [u, h, v]. */
export type GuidePatch =
  /** Walkable strip between a and b, halfWidth yards either side (a game object the export lacks, e.g. a door). */
  | { kind: 'bridge'; name: string; a: [number, number, number]; b: [number, number, number]; halfWidth: number }
  /** A drop or jump the floor model cannot walk. */
  | { kind: 'jump'; name: string; from: [number, number, number]; to: [number, number, number]; bidirectional?: boolean }
  /** Box [u0, h0, v0, u1, h1, v1] the walk pays `weight` extra to enter. */
  | { kind: 'avoid'; name: string; box: [number, number, number, number, number, number]; weight: number }

/** A drawn guide line: points as [u, v] or [u, v, h]. variant: 'full' or a named run (BRD: outbound, inbound...). */
export interface GuideLine {
  id: string
  variant: string
  side: boolean
  wing?: string
  level?: number
  points: ([number, number] | [number, number, number])[]
  /** Yards either side of the line the walk may stray. */
  corridor?: number
}

/** variants: the runs the stop belongs to; absent means every variant. hHint: the encounter's floor height. */
export interface GuideStop {
  role: Role
  name: string
  u: number
  v: number
  level?: number
  hHint?: number
  wing?: string
  variants?: string[]
}

export interface GuideFile {
  version: 1
  map: number
  key: string
  rough?: boolean
  source: string
  entrances: { wing?: string; u: number; v: number; hHint?: number }[]
  guides: GuideLine[]
  stops: GuideStop[]
  patches?: GuidePatch[]
}

/** at: u, v pairs; h: one height per point; cover: per point, the floor piece under it or null; flags: per segment (SegFlag). */
export interface PrecomputedLine {
  id: string
  side: boolean
  wing?: string
  at: number[]
  h: number[]
  cover: (number | null)[]
  flags: number[]
}

/** atVertex: per variant, the index of the line point at the stop. */
export interface PrecomputedStop {
  role: Role
  name: string
  u: number
  v: number
  h: number
  wing?: string
  atVertex: Record<string, number>
}

export interface PrecomputedVariant {
  lines: PrecomputedLine[]
  stopOrder: string[]
}

/** A floor as a height band, lo inclusive, hi exclusive; null is unbounded (JSON has no Infinity). */
export interface FloorBand { name: string; lo: number | null; hi: number | null }
/** Floors (top to bottom) inside a box [u0, v0, u1, v1] in map yards, or the whole map. */
export interface FloorArea { name: string; wing?: string; box?: [number, number, number, number]; floors: FloorBand[] }

export interface PrecomputedRoute {
  version: 2
  key: string
  map: number
  rough?: boolean
  source: string
  /** Highest walked height. */
  top: number
  variants: Record<string, PrecomputedVariant>
  stops: PrecomputedStop[]
  /** The viewer's floor bar; absent on a single-floor dungeon. */
  floors?: FloorArea[]
  stats: { points: number; gaps: number; breaks: number; wallCrossings: number; buildMs: number }
}

/** Build-time polygon edge in the extracted Recast navigation graph. */
export interface NavPolyEdge {
  to: number
  /** Shared portal endpoints [u, h, v] (left, right looking from source poly to target poly). */
  left: [number, number, number]
  right: [number, number, number]
  /** Whether each portal endpoint touches a navmesh wall/boundary edge. */
  leftIsWall: boolean
  rightIsWall: boolean
  /** 3D traversal distance in yards. */
  dist: number
  /** True for synthetic jump/drop off-mesh links. */
  offMesh?: boolean
}

/** Build-time convex polygon node extracted from the Recast navmesh. */
export interface NavPoly {
  id: number
  ref: number
  center: [number, number, number]
  verts: [number, number, number][]
  /** Distance from centroid to nearest navmesh boundary/wall in yards. */
  wallDist: number
  lava: boolean
  bridge: boolean
  edges: NavPolyEdge[]
}

export interface PolyGraph {
  polys: NavPoly[]
  byRef: Map<number, number>
}

export interface NavHandle {
  graph: PolyGraph
  findNearest(u: number, h: number, v: number, halfExtents?: [number, number, number]): { polyId: number; point: [number, number, number] } | null
  findColumn(u: number, v: number, xzRadius: number): { polyId: number; h: number; point: [number, number, number] }[]
  heightAt(polyId: number, u: number, v: number, fallbackH: number): number
  distanceToWall(polyId: number, u: number, h: number, v: number): number
  destroy(): void
}

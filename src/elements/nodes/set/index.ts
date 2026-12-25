// Nós de conjunto da C3 (spec 031, US3, R12): malha, pontos, primitivas paralelas e saídas — sobre o contrato da C2
// (`defineSetNode`, `GraphFlow`).
export { grid, mesh, displace, cullTriangles, recomputeNormals, type MeshSourceData } from './mesh';
export { distributeOnMesh, distributeSpaced, realizeInstances, realizeTable } from './points';
export { sequence, prefixSum, sort, compact, reduce } from './primitives';
export { meshOutput, meshOutputWith, pointsOutput } from './output';
export { setPosition, setPointsPosition } from './position';
export { box, sphere, cylinder, cone, disc, transform } from './primitives3d';
export { joinGeometry, deleteGeometry, subdivide, meshToPoints } from './meshOps';
export { instancesOutput } from './instancesOutput';
export { cells, cellsMesh, cellsRepeatBegin, cellsRepeatEnd } from './cells';
export { cellNeighbor, cellSize } from './cellNeighbor';
export { instanceOnPoints, realizeCopies, type CarriedAttribute } from './instances';
export {
    MESH,
    POINTS,
    INSTANCES,
    CELLS,
    U32S,
    MeshTriangleSchema,
    SetPointSchema,
    SetInstanceSchema,
    SetU32Schema,
} from './schemas';
export { displaceHeightTarget, distributeDensityTarget } from './shaders';

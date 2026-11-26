/**
 * A dívida de processamento na CPU por quadro, por estágio (spec 042, levantada em 2026-11-25 por
 * `noCpuPerFrame.test.ts`): quantas construções de processamento — laços, percursos de coleção, aritmética, `Math`,
 * montagem de texto, `JSON.stringify`, vetores e mapas novos, `pack`, consulta ao mundo — rodam a cada quadro no
 * `dispatch`, no manipulador de `framePrepare` e no que eles chamam. A regra do projeto é zero: a CPU só repassa à GPU o
 * que entra pelo JavaScript. Cada número só pode cair; o estágio que chega a zero sai da tabela; estágio novo não entra.
 */
export const KNOWN_CPU_PER_FRAME: Readonly<Record<string, number>> = {
    'elements/fields/FluidFieldFlow.ts#FluidFieldFlow': 267,
    'elements/geometry/SurfaceFlow.ts#SurfaceFlow': 110,
    'elements/lighting/caustics/CausticsFlow.ts#CausticsFlow': 49,
    'elements/lighting/ProbeFlow.ts#ProbeFlow': 138,
    'elements/lighting/refraction/RefractionFlow.ts#RefractionFlow': 125,
    'elements/material/pbr/PbrTablesFlow.ts#PbrTablesFlow': 2,
    'elements/material/virtual/VirtualTextureFlow.ts#VirtualTextureFlow': 116,

    'elements/media/FroxelFlow.ts#FroxelFlow': 77,
    'elements/particles/DiffuseFlow.ts#DiffuseFlow': 119,
    'elements/particles/EmitterFlow.ts#EmitterFlow': 114,
    'elements/physics/energy/EnergyFlow.ts#EnergyFlow': 1,
    'elements/physics/energy/SoftEnergyFlow.ts#SoftEnergyFlow': 11,
    'elements/physics/flows/FEMFlow.ts#FEMFlow': 96,
    'elements/physics/flows/LCPFlow.ts#LCPFlow': 231,
    'elements/physics/flows/MPMFlow.ts#MPMFlow': 94,
    'elements/physics/flows/PBFFlow.ts#PBFFlow': 160,
    'elements/physics/flows/SoftSurfaceFlow.ts#SoftSurfaceFlow': 12,
    'elements/physics/flows/SPHFlow.ts#SPHFlow': 156,
    'elements/physics/flows/SurfaceColliderFlow.ts#SurfaceColliderFlow': 67,
    'elements/physics/flows/XPBDFlow.ts#XPBDFlow': 99,
    'elements/raytrace/RaySceneFlow.ts#RaySceneFlow': 124,
    'elements/scene/flows/CameraFlow.ts#CameraFlow': 2,
    'elements/scene/flows/MotionHistoryFlow.ts#MotionHistoryFlow': 4,
    'elements/scene/flows/TransformFlow.ts#TransformFlow': 11,
    'presentation/flows/AreaShadowFlow.ts#AreaShadowFlow': 17,
    'presentation/flows/ForwardFlow.ts#ForwardFlow': 205,
    'presentation/flows/FroxelReachFlow.ts#FroxelReachFlow': 7,
    'presentation/flows/ParticleFlow.ts#ParticleFlow': 68,
    'presentation/flows/PostFlow.ts#PostFlow': 55,
    'presentation/flows/RefractionCompositeFlow.ts#RefractionCompositeFlow': 10,
    'presentation/flows/RefractionDenoiseFlow.ts#RefractionDenoiseFlow': 12,
    'presentation/flows/RefractionMotionFlow.ts#RefractionMotionFlow': 3,
    'presentation/flows/RefractionVolumeRequestFlow.ts#RefractionVolumeRequestFlow': 3,
    'presentation/flows/ShadowFlow.ts#ShadowFlow': 8,
    'presentation/flows/SkyCompositeFlow.ts#SkyCompositeFlow': 11,
    'presentation/flows/SkyOverflowFlow.ts#SkyOverflowFlow': 2,
    'presentation/flows/SkyReactiveFlow.ts#SkyReactiveFlow': 8,
    'presentation/flows/UIFlow.ts#UIFlow': 20,
    'scene/graph/GraphFlow.ts#GraphFlow': 6,
};

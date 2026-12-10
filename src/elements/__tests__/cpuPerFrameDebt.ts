/**
 * A dívida de processamento na CPU por quadro, por estágio (spec 042, levantada em 2026-11-25 por
 * `noCpuPerFrame.test.ts`): quantas construções de processamento — laços, percursos de coleção, aritmética, `Math`,
 * montagem de texto, `JSON.stringify`, vetores e mapas novos, `pack`, consulta ao mundo — rodam a cada quadro no
 * `dispatch`, no manipulador de `framePrepare` e no que eles chamam. A regra do projeto é zero: a CPU só repassa à GPU o
 * que entra pelo JavaScript. Cada número só pode cair; o estágio que chega a zero sai da tabela; estágio novo não entra.
 *
 * O que os números ainda contam (2026-11-27): a gravação dos passes já não entra, mas a escolha de passes e as
 * comparações de prontidão feitas no `dispatch` fora dela — gerenciamento, que é da CPU — continuam contadas, porque a
 * leitura do código não separa isso de processamento de conteúdo. Por isso a tabela não chega a zero; o que mede a
 * dívida de fato é `presentation/flows/__tests__/cpuPerFrame.test.ts` (o que a CPU escreve na GPU por quadro numa cena
 * parada: só o relógio). O `UIFlow` e o `PostFlow` não são dívida (entrada da aplicação); ficam aqui só para não piorar.
 */
export const KNOWN_CPU_PER_FRAME: Readonly<Record<string, number>> = {
    'elements/fields/FluidFieldFlow.ts#FluidFieldFlow': 68,
    'elements/geometry/SurfaceFlow.ts#SurfaceFlow': 40,
    'elements/lighting/caustics/CausticsFlow.ts#CausticsFlow': 1,
    'elements/lighting/ProbeFlow.ts#ProbeFlow': 3,
    'elements/media/clouds/CloudLightFlow.ts#CloudLightFlow': 1,
    'elements/lighting/refraction/RefractionFlow.ts#RefractionFlow': 1,
    'elements/material/pbr/PbrTablesFlow.ts#PbrTablesFlow': 1,
    'elements/material/virtual/VirtualTextureFlow.ts#VirtualTextureFlow': 62,

    // O laço das cópias das grades de densidade (uma por volume com grade): veio do `FroxelFlow` com os dados da névoa.
    'elements/media/FroxelFrameFlow.ts#FroxelFrameFlow': 1,
    'elements/particles/DiffuseFlow.ts#DiffuseFlow': 25,
    'elements/particles/EmitterFlow.ts#EmitterFlow': 19,
    'elements/physics/energy/EnergyFlow.ts#EnergyFlow': 1,
    'elements/physics/energy/SoftEnergyFlow.ts#SoftEnergyFlow': 4,
    'elements/physics/flows/FEMFlow.ts#FEMFlow': 16,
    'elements/physics/flows/LCPFlow.ts#LCPFlow': 71,
    'elements/physics/flows/MPMFlow.ts#MPMFlow': 18,
    'elements/physics/flows/PBFFlow.ts#PBFFlow': 26,
    'elements/physics/flows/SoftSurfaceFlow.ts#SoftSurfaceFlow': 12,
    'elements/physics/flows/SPHFlow.ts#SPHFlow': 24,
    'elements/physics/flows/SurfaceColliderFlow.ts#SurfaceColliderFlow': 13,
    'elements/physics/flows/XPBDFlow.ts#XPBDFlow': 17,
    'elements/raytrace/RaySceneFlow.ts#RaySceneFlow': 103,
    'elements/scene/flows/CameraFlow.ts#CameraFlow': 1,
    'elements/scene/flows/TransformFlow.ts#TransformFlow': 3,
    'presentation/flows/ForwardFlow.ts#ForwardFlow': 2,
    'presentation/flows/ParticleFlow.ts#ParticleFlow': 8,
    'presentation/flows/PostFlow.ts#PostFlow': 55,
    'presentation/flows/RefractionCompositeFlow.ts#RefractionCompositeFlow': 10,
    'presentation/flows/RefractionDenoiseFlow.ts#RefractionDenoiseFlow': 11,
    'presentation/flows/RefractionMotionFlow.ts#RefractionMotionFlow': 3,
    'presentation/flows/RefractionVolumeRequestFlow.ts#RefractionVolumeRequestFlow': 3,
    'presentation/flows/ShadowFlow.ts#ShadowFlow': 2,
    'presentation/flows/SkyCompositeFlow.ts#SkyCompositeFlow': 11,
    'presentation/flows/SkyOverflowFlow.ts#SkyOverflowFlow': 2,
    'presentation/flows/SkyReactiveFlow.ts#SkyReactiveFlow': 8,
    'presentation/flows/UIFlow.ts#UIFlow': 19,
    'scene/graph/GraphFlow.ts#GraphFlow': 6,
};

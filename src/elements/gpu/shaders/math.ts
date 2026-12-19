import { declareConversion } from '../../../scene/graph/NodeGraph';
import { REACTION_SCALE, REACTION_STRIDE } from '../../physics/bodies/schemas/RigidReactionSchema';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import quatSource from '../wgsl/math/quat.wgsl?raw';
import mediumPhaseSource from '../wgsl/media/medium_phase.wgsl?raw';
import matSource from '../wgsl/math/mat.wgsl?raw';
import linalgSource from '../wgsl/math/linalg.wgsl?raw';
import sdfSource from '../wgsl/math/sdf.wgsl?raw';
import sphKernelsSource from '../wgsl/math/sph_kernels.wgsl?raw';
import triangleClosestSource from '../wgsl/math/triangle_closest.wgsl?raw';
import mpmWeightsSource from '../wgsl/math/mpm_weights.wgsl?raw';
import xpbdSource from '../wgsl/math/xpbd.wgsl?raw';
import lcpSource from '../wgsl/math/lcp.wgsl?raw';
import materialCombineSource from '../wgsl/math/material_combine.wgsl?raw';
import colliderSetSource from '../wgsl/math/collider_set.wgsl?raw';
import contactResponseSource from '../wgsl/math/contact_response.wgsl?raw';
import contactMaterialSource from '../wgsl/math/contact_material.wgsl?raw';
import contactResponseMaterialSource from '../wgsl/math/contact_response_material.wgsl?raw';
import contactReactionSource from '../wgsl/math/contact_reaction.wgsl?raw';
import fluidAdhesionSource from '../wgsl/math/fluid_adhesion.wgsl?raw';
import colliderSurfaceSource from '../wgsl/math/collider_surface.wgsl?raw';
import fluidBoundarySource from '../wgsl/math/fluid_boundary.wgsl?raw';
import surfaceColliderHitSource from '../wgsl/math/surface_collider_hit.wgsl?raw';
import colliderHitSource from '../wgsl/math/collider_hit.wgsl?raw';
import fluidBoundsSource from '../wgsl/math/fluid_bounds.wgsl?raw';
import lcpStateSource from '../wgsl/math/lcp_state.wgsl?raw';
import femSource from '../wgsl/math/fem.wgsl?raw';
import noiseSource from '../wgsl/math/noise.wgsl?raw';
import randomSource from '../wgsl/math/random.wgsl?raw';
import hashAddressSource from '../wgsl/math/hash_address.wgsl?raw';
import basisSource from '../wgsl/math/basis.wgsl?raw';
import octahedralSource from '../wgsl/math/octahedral.wgsl?raw';
import samplingSource from '../wgsl/math/sampling.wgsl?raw';
import xformRigidSource from '../wgsl/math/xform_rigid.wgsl?raw';
import xformAffineSource from '../wgsl/math/xform_affine.wgsl?raw';
import xformProjectiveSource from '../wgsl/math/xform_projective.wgsl?raw';
import xformTrsSource from '../wgsl/math/xform_trs.wgsl?raw';
import viewSpaceSource from '../wgsl/math/view_space.wgsl?raw';
import temporalSource from '../wgsl/temporal/temporal.wgsl?raw';
import colorSource from '../wgsl/math/color.wgsl?raw';
import presentSource from '../wgsl/math/present.wgsl?raw';
import bsdfSource from '../wgsl/math/bsdf.wgsl?raw';
import shadowVirtualSource from '../wgsl/math/shadow_virtual.wgsl?raw';
import mpmMaterialSource from '../wgsl/math/mpm_material.wgsl?raw';
import bondBreakSource from '../wgsl/math/bond_break.wgsl?raw';
import { MPM_SNOW_HARDENING_MAX } from '../../physics/material/schemas';
import cameraSource from '../wgsl/math/camera.wgsl?raw';
import positionBlockSource from '../wgsl/math/position_block.wgsl?raw';
import blackbodySource from '../wgsl/math/blackbody.wgsl?raw';
import spatialHashSource from '../compute/wgsl/spatial_hash.wgsl?raw';
import collisionLayoutSource from '../wgsl/math/collision_layout.wgsl?raw';
import collisionIndexReadSource from '../wgsl/math/collision_index_read.wgsl?raw';
import collisionNearSource from '../wgsl/math/collision_near.wgsl?raw';
import collisionShapesSource from '../wgsl/math/collision_shapes.wgsl?raw';
import rigidInertiaSource from '../wgsl/math/rigid_inertia.wgsl?raw';
import collisionHullSource from '../wgsl/math/collision_hull.wgsl?raw';
import collisionWorldSource from '../wgsl/math/collision_world.wgsl?raw';
import { HashGridParamsSchema } from '../compute/schemas';
import { CollisionContactSchema } from '../../physics/collision/schemas';
import wideIntSource from '../wgsl/math/wide_int.wgsl?raw';
import worldPointSource from '../wgsl/math/world_point.wgsl?raw';
import finiteSource from '../wgsl/math/finite.wgsl?raw';
import constantsSource from '../wgsl/math/constants.wgsl?raw';
import { LCPSchema } from '../../physics/bodies/schemas/LCPSchema';
import { CollisionSceneSchema, colliderResources } from '../../physics/colliders/colliderResources';
import { NONE } from '../../../scene/shaders/engineConstants';
import { rayCommon } from './lbvh';
import { ShadowMap } from '../../scene/ShadowMap';
import { RBSimParamsSchema } from '../../physics/schemas/simParams';
import { RBBodyDeltaSchema, RBWarmEntrySchema } from '../../physics/schemas/simState';

/** Constantes matemáticas canônicas (spec 037): `PI`, `TAU`, `INV_PI`. */
export const constants = wgslModule({ name: 'constants', source: constantsSource });

/**
 * Endereçamento (spec 037): `hash_cell` (Teschner) e `hash_knuth`, sem a redução — a família das tabelas, separada
 * da aleatoriedade.
 */
export const hashAddress = wgslModule({ name: 'hash_address', source: hashAddressSource });

/** Bases ortonormais (spec 037): `basis_duff` e `basis_cross` (com o eixo auxiliar de cada uso). */
export const basis = wgslModule({ name: 'basis', source: basisSource });

/** A direção unitária pelo octaedro: uma codificação só para sondas, raios, pedidos e fins de caminho. */
export const octahedral = wgslModule({ name: 'octahedral', source: octahedralSource });

/** Amostragem (spec 037): cosseno, esfera, cone e triângulo, de números uniformes em [0, 1)². */
export const sampling = wgslModule({
    name: 'sampling',
    source: samplingSource,
    requires: [constants],
});

/** Teste de valor finito (sem NaN nem ±∞) de `vec3f`/`vec4f` — o saneamento único das saídas de funções e grafos. */
export const finite = wgslModule({ name: 'finite', source: finiteSource });

/** Quaternions: produto, rotação de vetor (e inversa), normalização, integração, Δ de velocidade angular. */
export const quat = wgslModule({ name: 'quat', source: quatSource });

/**
 * A inércia de um corpo rígido no mundo: os eixos principais (a rotação do corpo composta com a deles) e o inverso do
 * tensor aplicado a um vetor.
 */
export const rigidInertia = wgslModule({
    name: 'rigid_inertia',
    source: rigidInertiaSource,
    requires: [quat],
});

/** Álgebra 3×3: determinante, inversa, transposta, produto, norma de Frobenius. */
export const linalg = wgslModule({ name: 'linalg', source: linalgSource });

/** Construção de matrizes: de quaternion e de colunas, decomposição polar. */
export const mat = wgslModule({ name: 'mat', source: matSource, requires: [quat, linalg] });

/**
 * Transformações por classe (spec 037, R3): a mesma lista de operações em cada uma, escolhida pelo nome na montagem
 * (nunca por ramo em execução). Rígida: `rigid_compose`, `rigid_inverse`, `rigid_rotation_inverse`, `rigid_point`,
 * `rigid_direction`.
 */
export const xformRigid = wgslModule({ name: 'xform_rigid', source: xformRigidSource });

/** Afim: `affine_compose`, `affine_inverse` (singular → identidade), `affine_point`, `affine_direction`, `affine_normal`. */
export const xformAffine = wgslModule({
    name: 'xform_affine',
    source: xformAffineSource,
    requires: [linalg],
});

/** Projetiva: `projective_inverse` (cofatores), `projective_point` (com a divisão por w). */
export const xformProjective = wgslModule({
    name: 'xform_projective',
    source: xformProjectiveSource,
});

/** TRS: `trs_world` (T·R·S) e `trs_normal` (R·S⁻¹, escala 0 anula o eixo). */
export const xformTrs = wgslModule({
    name: 'xform_trs',
    source: xformTrsSource,
    requires: [quat, mat],
});

/** Espaços da tela (spec 037, R4): NDC ↔ uv ↔ pixel, divisão por w, ortográfica, profundidade, movimento. */
export const viewSpace = wgslModule({ name: 'view_space', source: viewSpaceSource });

/**
 * Peças temporais (spec 037, R5): reprojeção de um ponto, corte de câmera, validação por objeto e por plano, pesos por
 * contagem, por mudança (A-SVGF) e por histerese, momentos e variâncias — compostas por cada acumulador.
 */
export const temporal = wgslModule({
    name: 'temporal',
    source: temporalSource,
    requires: [viewSpace],
});

/** Câmera: projeções perspectiva e ortográfica e a vista a partir da matriz de mundo (spec 007). */
export const camera = wgslModule({
    name: 'camera',
    source: cameraSource,
    requires: [viewSpace, xformRigid],
});

/**
 * A posição em duas partes (spec 044, R1): `BLOCK_SIZE`, a diferença exata de blocos (`relative_point`), a matriz de
 * mundo e a inversa dela num referencial (`world_relative`, `inverse_relative`).
 */
export const positionBlock = wgslModule({ name: 'position_block', source: positionBlockSource });

/** A radiância de corpo negro pela temperatura (`blackbody_radiance`; spec 047: a névoa quente, as partículas que emitem). */
export const blackbody = wgslModule({ name: 'blackbody', source: blackbodySource });

/** Grade hash espacial: célula de um ponto e o seu balde (`sh_cell`, `sh_hash`) e os parâmetros da grade. */
export const spatialHash = wgslModule({
    name: 'spatial_hash',
    source: spatialHashSource,
    requires: [hashAddress, positionBlock],
    structs: [HashGridParamsSchema],
});

/**
 * O formato do índice das formas da cena de colisão (spec 046, R3 e R4) e a grade por níveis delas: as constantes das
 * palavras, o lado da célula de um nível, o nível de um tamanho, a célula de um ponto e o balde dela.
 */
export const collisionLayout = wgslModule({
    name: 'collision_layout',
    source: collisionLayoutSource,
    requires: [spatialHash],
});

/**
 * Inteiros de 64 bits em dois `u32` (spec 044, R4 revisto): a posição absoluta em ponto fixo, o produto por um f32 e a
 * célula exata numa grade do mundo (`wi_position`, `wi_mul_f32`, `wi_cell`), só com operações inteiras.
 */
export const wideInt = wgslModule({ name: 'wide_int', source: wideIntSource });

/**
 * A posição de mundo em duas partes dos grafos de nós (spec 044, R7): `WorldPoint`, a conversão de e para `vec3f` e a
 * célula exata de uma rede inteira (`world_lattice`) — o ruído e o xadrez exatos longe da origem.
 */
export const worldPoint = wgslModule({
    name: 'world_point',
    source: worldPointSource,
    requires: [positionBlock, wideInt],
});
// As conversões implícitas da posição em duas partes nos grafos: ligada a um `vec3f`, a posição em f32; um `vec3f`
// ligado a ela, o bloco 0.
declareConversion('WorldPoint', 'vec3f', 'world_point_value', worldPoint);
declareConversion('vec3f', 'WorldPoint', 'world_point_of', worldPoint);

/** Funções de distância com sinal (esfera, caixa, plano) e gradientes. */
export const sdf = wgslModule({ name: 'sdf', source: sdfSource });

/** Núcleos de suavização do SPH (spline cúbica, viscosidade). */
export const sphKernels = wgslModule({
    name: 'sph_kernels',
    source: sphKernelsSource,
    requires: [constants],
});

/** O ponto de um triângulo mais próximo de um ponto, com as coordenadas baricêntricas (Ericson, 5.1.5). */
export const triangleClosest = wgslModule({
    name: 'triangle_closest',
    source: triangleClosestSource,
});

/** Pesos B-spline quadráticos do MPM e índices de nó. */
export const mpmWeights = wgslModule({
    name: 'mpm_weights',
    source: mpmWeightsSource,
    requires: [NONE.module],
});

/** XPBD: Δλ com compliance, correção de posição, massa generalizada de corpo rígido. */
export const xpbd = wgslModule({ name: 'xpbd', source: xpbdSource });

/** A combinação de uma propriedade dos dois materiais de um contato (`material_combine`, spec 045). */
export const materialCombine = wgslModule({
    name: 'material_combine',
    source: materialCombineSource,
});

/** O contato do solver rígido: a restrição mole por subpasso, o atrito no cone de Coulomb e a matemática do ponto. */
export const lcp = wgslModule({
    name: 'lcp',
    source: lcpSource,
    requires: [constants, xpbd],
    structs: [LCPSchema, RBSimParamsSchema],
});

/** Estado dos contatos do LCP: chaves/regiões do warm start e escala do ponto fixo das somas por corpo (com os structs). */
export const lcpState = wgslModule({
    name: 'lcp_state',
    source: lcpStateSource,
    requires: [hashAddress],
    structs: [RBWarmEntrySchema, RBBodyDeltaSchema],
});

/** A ruptura das ligações entre partículas (spec 045, T089): o limite, a marca de rompida e o par esticado demais. */
export const bondBreak = wgslModule({ name: 'bond_break', source: bondBreakSource });

/** Tipos de material do MPM (`material_id`). */
export const mpmMaterial = wgslModule({
    name: 'mpm_material',
    source: mpmMaterialSource,
    requires: [linalg, MPM_SNOW_HARDENING_MAX.module],
});

/** Fronteira genérica de colisão: `ColliderHit` (distância com sinal e normal de mundo). */
export const colliderHit = wgslModule({ name: 'collider_hit', source: colliderHitSource });

/**
 * Limites do domínio dos fluidos (spec 010): o chão e as quatro paredes da caixa (C30 da 045), ou o domínio aberto — a
 * retirada de quem sai da caixa, sem paredes nem adesão.
 */
export const fluidBounds = wgslModule({
    name: 'fluid_bounds',
    source: fluidBoundsSource,
    requires: [colliderHit],
});

/**
 * Consulta de um colisor de superfície (spec 010): altura ou distância com sinal da cópia do passo corrente; os
 * bindings (`collider_surfaces`, `collider_surface_field`, `collider_step`) são declarados por quem hospeda.
 */
export const surfaceColliderHit = wgslModule({
    name: 'surface_collider_hit',
    source: surfaceColliderHitSource,
    requires: [colliderHit, rayCommon, xformAffine, NONE.module, colliderResources.surfaceField],
});

/** A leitura do índice das formas: o cabeçalho e os campos de cada forma (a caixa, o dono, a superfície física). */
export const collisionIndexRead = wgslModule({
    name: 'collision_index_read',
    source: collisionIndexReadSource,
    requires: [collisionLayout, colliderResources.index],
});

/**
 * As formas perto de um ponto (spec 046, R4): quem colide percorre só as formas cuja caixa chega ao alcance do ponto
 * (`collision_near_begin_at`, `collision_near_next`), com orçamento por consulta.
 */
export const collisionNear = wgslModule({
    name: 'collision_near',
    source: collisionNearSource,
    requires: [collisionIndexRead, positionBlock, NONE.module],
});

/**
 * A geometria das formas de colisão (spec 046, R2 e R6), sem recursos: a distância com sinal e a direção para fora, a
 * função de suporte e a caixa envolvente de cada forma (caixa, esfera, cápsula, cilindro, cone).
 */
export const collisionShapes = wgslModule({
    name: 'collision_shapes',
    source: collisionShapesSource,
    requires: [collisionLayout, colliderHit, sdf, quat],
});

/**
 * O casco convexo (spec 046, R2): a distância com sinal, a direção para fora e a função de suporte, sobre a arena de
 * cascos da cena de colisão.
 */
export const collisionHull = wgslModule({
    name: 'collision_hull',
    source: collisionHullSource,
    requires: [colliderHit, colliderResources.hulls],
});

/**
 * Uma forma da tabela no mundo (spec 046, R6): a pose no referencial de um bloco, a distância com sinal, a função de
 * suporte e a velocidade de um ponto dela; e o deslocamento de um plano num bloco.
 */
export const collisionWorld = wgslModule({
    name: 'collision_world',
    source: collisionWorldSource,
    requires: [
        collisionIndexRead,
        collisionShapes,
        collisionHull,
        positionBlock,
        wideInt,
        quat,
        NONE.module,
        colliderResources.bodies,
    ],
    structs: [LCPSchema],
});

/**
 * Conjunto de colliders: a geometria do contato, a mesma para todos os solvers — a pose pelo corpo dono, a distância e
 * a normal de cada collider (`collider_set_contact`), a menor distância, o trajeto e o corpo mais próximo. A mecânica
 * (o que o corpo faz com o contato) é dos módulos `contactResponse`, `contactReaction`, `fluidBoundary` e
 * `fluidAdhesion`.
 */
export const colliderSet = wgslModule({
    name: 'collider_set',
    source: colliderSetSource,
    requires: [
        positionBlock,
        wideInt,
        quat,
        sdf,
        surfaceColliderHit,
        NONE.module,
        collisionNear,
        collisionShapes,
        collisionHull,
        collisionWorld,
        colliderResources.counts,
        colliderResources.bodies,
        colliderResources.surfaceField,
    ],
    structs: [CollisionSceneSchema, LCPSchema, CollisionContactSchema],
});

/**
 * A resposta de uma partícula sem massa na simulação ao contato (emissores, spray e espuma): sai do sólido e reflete
 * a velocidade normal pela restituição. Sem reação no sólido.
 */
export const contactResponse = wgslModule({
    name: 'contact_response',
    source: contactResponseSource,
    requires: [colliderSet],
});

/**
 * A resposta ao contato dos corpos com massa (partículas e nós dos solvers), com o impulso oposto somado no corpo
 * rígido dono do collider (P7; o pool `RigidReaction`).
 */
/** O material do par num contato (spec 045, R4; spec 047, T028): a restituição, o atrito e o limiar de quique. */
export const contactMaterial = wgslModule({
    name: 'contact_material',
    source: contactMaterialSource,
    requires: [colliderSet, materialCombine],
});

export const contactReaction = wgslModule({
    name: 'contact_reaction',
    source: contactReactionSource,
    requires: [
        colliderSet,
        colliderResources.reaction,
        materialCombine,
        contactMaterial,
        REACTION_SCALE.module,
        REACTION_STRIDE.module,
    ],
});

/**
 * A resposta ao contato das partículas sem massa com o material do par (spec 047, T028): a restituição acima do limiar
 * e o atrito de Coulomb, sem reação no sólido.
 */
export const contactResponseMaterial = wgslModule({
    name: 'contact_response_material',
    source: contactResponseMaterialSource,
    requires: [colliderSet, contactMaterial],
});

/** Adesão dos fluidos às fronteiras (spec 030): os planos do domínio e os colliders. */
export const fluidAdhesion = wgslModule({
    name: 'fluid_adhesion',
    source: fluidAdhesionSource,
    requires: [colliderSet, sphKernels, fluidBounds],
});

/** A superfície física (`SurfacePhysics`, spec 034) do collider mais próximo de um ponto. */
export const colliderSurface = wgslModule({
    name: 'collider_surface',
    source: colliderSurfaceSource,
    requires: [colliderSet],
});

/**
 * Fronteira sólida dos fluidos de partículas (Akinci et al. 2012; spec 034): o volume do núcleo nos colliders e o
 * gradiente dele e o sólido mais próximo. O núcleo do solver é a constante de pipeline `FLUID_BOUNDARY_KERNEL`
 * (`FLUID_BOUNDARY_POLY6` no PBF).
 */
export const fluidBoundary = wgslModule({
    name: 'fluid_boundary',
    source: fluidBoundarySource,
    requires: [colliderSet, sphKernels, fluidBounds, colliderSurface],
});

/** Constante de pipeline do núcleo poly6 na fronteira sólida (PBF). */
export const FLUID_BOUNDARY_POLY6: Readonly<Record<string, number>> = Object.freeze({
    FLUID_BOUNDARY_KERNEL: 1,
});

/** FEM por XPBD: cinemática do tetraedro (D_s, F, J) e restrições hidrostática e desviadora. */
export const fem = wgslModule({ name: 'fem', source: femSource, requires: [linalg, mat] });

/**
 * Aleatoriedade (spec 037): `pcg_hash`, `hash2`, `hash3`, `hash_signed` (bit a bit), o gerador com estado `random_next`
 * e `random_unit` em [0, 1).
 */
export const random = wgslModule({ name: 'random', source: randomSource });

/** Ruído determinístico: ruído de valor e de gradiente 2D/3D em [-1, 1] sobre o hash PCG. */
export const noise = wgslModule({ name: 'noise', source: noiseSource, requires: [random] });

/** Cor (spec 037): luminância Rec.709, maior canal, YCoCg, curva sRGB, gradação gama, RGB em meia precisão. */
export const color = wgslModule({ name: 'color', source: colorSource });

/**
 * A função de fase dos meios participantes (spec 042, R11): Henyey-Greenstein, a mistura com Draine, Rayleigh e
 * Cornette-Shanks, e `MediumPhase` (a fase que um meio declara num ponto).
 */
export const mediumPhase = wgslModule({
    name: 'medium_phase',
    source: mediumPhaseSource,
    requires: [constants],
});

/** Apresentação (spec 011): AgX, ACES, neutro, sRGB (padrão e estendido) e pontilhamento. */
export const present = wgslModule({ name: 'present', source: presentSource, requires: [color] });

/**
 * Funções físicas de espalhamento (spec 011): GGX iso/aniso, Smith correlacionado, Schlick, F82, Fresnel dielétrico
 * exato, Oren-Nayar energético, sheen, wrap da subsuperfície, filme fino, serrilhado especular e multiespalhamento.
 */
export const bsdf = wgslModule({ name: 'bsdf', source: bsdfSource, requires: [constants] });

/**
 * Mapa de sombra virtual (spec 034, T060): níveis, páginas e os índices da tabela e das páginas no atlas em buffer
 * (T060h). A leitura (a visibilidade com a penumbra) é da contribuição de sombra, com o atlas do mapa que projeta.
 */
export const shadowVirtual = wgslModule({
    name: 'shadow_virtual',
    source: shadowVirtualSource,
    structs: [ShadowMap.matrixSchema],
});

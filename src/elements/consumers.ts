import type { ConsumerResolver } from '../scene/consumers/ConsumerResolver';
import { SingletonResolver } from '../scene/consumers/strategies/SingletonResolver';
import { GravityField } from './physics/forcefields/GravityField';
import { ParticlePhysics } from './physics/ParticlePhysics';
import { LightViewAtlas } from './scene/LightViewAtlas';
import { PbrTablesResolver } from './material/pbr/PbrTablesResolver';
import { HemisphereLightSchema } from './scene/HemisphereLightSchema';
import { RaySceneSchema } from './raytrace/schemas';
import { SkySchema } from './scene/sky/SkySchema';
import { GlobalIlluminationSchema } from './lighting/schemas';
import { AreaShadowSchema } from './lighting/areaShadow/areaShadowSchema';
import { CausticsSchema } from './lighting/caustics/schemas';
import { EnvironmentMapSchema } from './scene/environment/schema';
import { FluidFieldSchema } from './fields/schemas';
import { FroxelsSchema } from './media/schemas';
import { CloudSchema } from './media/clouds/schemas';
import { Refraction } from './lighting/refraction/Refraction';
import { Camera } from './scene/Camera';
import { Ocean } from './water/Ocean';
import { FieldBath } from './fields/FieldBath';
import { ParticleRegion } from './physics/ParticleRegion';
import { ShallowWater } from './water/ShallowWater';
import { WaterCoupling } from './water/WaterCoupling';
import { WaterNetwork } from './water/WaterNetwork';
import { LightState } from './scene/LightState';
import { TemporalFilter } from './lighting/temporal/TemporalFilter';
import { EnergyMeter } from './physics/energy/EnergyMeter';
import { CollisionPoolResolver } from './physics/collision/CollisionPoolResolver';
import { COLLISION_POOL_SCHEMAS } from './physics/collision/CollisionScene';
import { VirtualTexturesResolver } from './material/virtual/VirtualTexturesResolver';

/**
 * Resolvers (fornecedores `{ consumer }`) dos Resources únicos da Camada 3, registrados pela aplicação na cena (sem substituir os da
 * aplicação): `GravityField`, `ParticlePhysics` e o atlas único das sombras (`LightViewAtlas.atlas`: as
 * tabelas das vistas e as páginas, spec 013) as tabelas do sombreamento físico (`PbrTables.dfg`, `PbrTables.sampler`, spec 011), a estrutura de raios (`RayScene.info`), o céu físico (`Sky.*`), as nuvens (`CloudLayer.*`, spec 041) e a iluminação global (`GlobalIllumination.*`, spec 033). Os pools (`Camera`, `CameraMatrices`, `WorldTransform`,
 * `Transform`, `Light`, `ShadowMap`, materiais, corpos, colliders, restrições) têm o `PoolResolver` registrado pela C2
 * ao serem criados; o `Time` é registrado pela cena.
 */
export const ELEMENT_CONSUMERS: readonly ConsumerResolver[] = [
    // Os pools lidos com a cena de colisão (spec 046): o pool, ou o buffer mínimo dela na cena sem aquele pool.
    ...COLLISION_POOL_SCHEMAS.map((schema) => new CollisionPoolResolver(schema.name, schema)),
    new SingletonResolver(GravityField.schema, 'gravity'),
    new SingletonResolver(ParticlePhysics.schema, 'physics'),
    // O atlas único dos mapas de sombra virtuais (spec 013): as tabelas das vistas e as páginas físicas.
    new SingletonResolver(LightViewAtlas.schema, 'atlas', { name: 'LightViewAtlas.atlas' }),
    // Os pedidos de páginas (spec 042, T086): a fatia de agora da série, escrita por quem vai ler a sombra de um ponto.
    new SingletonResolver(LightViewAtlas.schema, 'requests', { name: 'LightViewAtlas.requests' }),
    // Os reservatórios das vistas de meio (spec 042, R17): o da vista em coluna (o mapa das nuvens visto do sol: as
    // páginas, o registro delas e o trabalho do quadro) e o da vista em intervalos (o mapa da luz pela água).
    ...(['column', 'columnPages', 'columnWork', 'columnArgs', 'intervals'] as const).map(
        (id) => new SingletonResolver(LightViewAtlas.schema, id, { name: `LightViewAtlas.${id}` }),
    ),
    // Tabelas do sombreamento físico (spec 011): a DFG e o seu amostrador, lidos pelo avaliador do fechamento.
    new PbrTablesResolver('dfg', 'texture_2d<f32>'),
    new PbrTablesResolver('sampler', 'sampler'),
    // O hemisfério da cena (spec 011), lido pela contribuição dele a `scene_lighting`.
    new SingletonResolver(HemisphereLightSchema, 'params', { name: 'HemisphereLight.params' }),
    // A estrutura de raios da cena (spec 033): o uniform com as faixas nos pools (os pools têm o resolver da C2).
    new SingletonResolver(RaySceneSchema, 'info', { name: 'RayScene.info' }),
    // O mar por espectro (spec 050): os parâmetros e as ondas do quadro.
    new SingletonResolver(Ocean.schema, 'params', { name: 'Ocean.params' }),
    new SingletonResolver(Ocean.schema, 'waves', { name: 'Ocean.waves' }),
    // A rede de água do relevo (spec 050): os parâmetros e o campo.
    new SingletonResolver(WaterNetwork.schema, 'params', { name: 'WaterNetwork.params' }),
    new SingletonResolver(WaterNetwork.schema, 'field', { name: 'WaterNetwork.field' }),
    // As águas rasas (spec 050): os parâmetros, o estado e o chão.
    new SingletonResolver(ShallowWater.schema, 'params', { name: 'ShallowWater.params' }),
    new SingletonResolver(ShallowWater.schema, 'state', { name: 'ShallowWater.state' }),
    new SingletonResolver(ShallowWater.schema, 'ground', { name: 'ShallowWater.ground' }),
    new SingletonResolver(ShallowWater.schema, 'wake', { name: 'ShallowWater.wake' }),
    new SingletonResolver(ShallowWater.schema, 'held', { name: 'ShallowWater.held' }),
    new SingletonResolver(ShallowWater.schema, 'foam', { name: 'ShallowWater.foam' }),
    new SingletonResolver(ShallowWater.schema, 'surf', { name: 'ShallowWater.surf' }),
    // A água de partículas acionada (spec 050, US4): o acoplamento e as paredes da região das partículas.
    ...(['params', 'region', 'cells', 'free', 'counters'] as const).map(
        (id) => new SingletonResolver(WaterCoupling.schema, id, { name: `WaterCoupling.${id}` }),
    ),
    new SingletonResolver(ParticleRegion.schema, 'walls', { name: 'ParticleRegion.walls' }),
    // A água de fora em volta da região das partículas, para o campo da superfície (spec 050, T076).
    new SingletonResolver(FieldBath.schema, 'params', { name: 'FieldBath.params' }),
    // O céu físico (spec 033): parâmetros, tabelas e amostrador.
    ...(
        [
            'params',
            'transmittance',
            'multiscatter',
            'view',
            'sampler',
            'aerial',
            'aerialTransmittance',
            'aerialShadow',
            'aerialShadowFar',
            'ambient',
        ] as const
    ).map((id) => new SingletonResolver(SkySchema, id, { name: `Sky.${id}` })),
    // A camada de nuvens (spec 041): o uniforme, os volumes, os mapas, a marcha, o cache de espalhamento filtrado, o vento
    // do tempo (R19), as marcas e o registro das páginas do mapa visto do sol, o volume de τ até o sol e o trabalho dele (T074)
    // e os amostradores.
    ...(
        [
            'params',
            'frameParams',
            'frame',
            'shape',
            'detail',
            'coverage',
            'ambient',
            'panorama',
            'trace',
            'traceDepth',
            'check',
            'checkNoise',
            'view',
            'scatterFiltered',
            'weatherWind',
            'coverageWork',
            'scatterWork',
            'scatterArgs',
            'sunVolume',
            'sunVolumeWork',
            'noiseSampler',
            'clampSampler',
        ] as const
    ).map((id) => new SingletonResolver(CloudSchema, id, { name: `CloudLayer.${id}` })),
    // As texturas virtuais dos materiais (spec 034, T060c): os cabeçalhos e a tabela, os pedidos (a fatia atual da
    // série), o atlas e o amostrador, lidos pelo nó `nodes.image.virtual`.
    new VirtualTexturesResolver('words', 'array<u32>'),
    new VirtualTexturesResolver('requests', 'array<atomic<u32>>'),
    new VirtualTexturesResolver('atlas', 'texture_2d<f32>'),
    new VirtualTexturesResolver('sampler', 'sampler'),
    // A imagem do mundo (spec 039 refeita): parâmetros, a imagem, o amostrador e a luz preparada (spec 042).
    ...(['params', 'image', 'sampler', 'light'] as const).map(
        (id) => new SingletonResolver(EnvironmentMapSchema, id, { name: `EnvironmentMap.${id}` }),
    ),
    // A iluminação global (spec 033): parâmetros, estado das sondas, atlas, amostrador e as sondas de tela.
    ...(
        [
            'params',
            'frameParams',
            'frame',
            'probes',
            'probeTexture',
            'irradiance',
            'radiance',
            'visibility',
            'sampler',
            'screenProbe',
            'screenIrradiance',
        ] as const
    ).map(
        (id) =>
            new SingletonResolver(GlobalIlluminationSchema, id, {
                name: `GlobalIllumination.${id}`,
            }),
    ),
    // A sombra das luzes de área (spec 013, R5): os parâmetros (a fração filtrada e o ponto de cada texel são canais
    // temporais, ligados pelos slots de quem os lê).
    new SingletonResolver(AreaShadowSchema, 'params', { name: 'AreaShadow.params' }),
    // As cáusticas (spec 034, T067c): os parâmetros e o hash dos fótons.
    ...(['params', 'hash'] as const).map(
        (id) => new SingletonResolver(CausticsSchema, id, { name: `Caustics.${id}` }),
    ),
    // O campo dos fluidos (spec 033, R11): parâmetros, o buffer das consultas (limites, tabela, blocos) e a contagem; o
    // mapa da luz pela água e a malha da superfície com os argumentos do desenho (spec 039 refeita).
    ...(['params', 'data', 'counts', 'mesh', 'meshArgs'] as const).map(
        (id) => new SingletonResolver(FluidFieldSchema, id, { name: `FluidField.${id}` }),
    ),
    // A câmera ativa (spec 042): o slot dela nos pools, um uniform da primeira câmera da cena.
    new SingletonResolver(Camera.schema, 'view', { name: 'Camera.view' }),
    // O estado das fontes de luz (spec 042, R10): o uniform (a contagem, o teto das visíveis a raios).
    new SingletonResolver(LightState.schema, 'params', { name: 'LightState.params' }),
    // A refração traçada (spec 034): o uniform (limite de interfaces, câmera, luzes, quadro, tempo).
    new SingletonResolver(Refraction.schema, 'params', { name: 'Refraction.params' }),
    // O medidor de energia dos corpos rígidos (spec 037): o uniform do kernel.
    new SingletonResolver(EnergyMeter.schema, 'params', { name: 'EnergyMeter.params' }),
    // O filtro de sinal traçado (spec 034): o uniform (ligado, quadros da média).
    new SingletonResolver(TemporalFilter.schema, 'params', { name: 'TemporalFilter.params' }),
    // Os froxels dos meios participantes (spec 033, R12): parâmetros, o buffer dos meios, a névoa integrada, o quadro da
    // injeção (lido no acúmulo, spec 034 T058), a luz ambiente, o amostrador e a palavra do máximo da distância vista
    // (spec 041, R21) (o histórico e o alcance são canais temporais, ligados pelo slot do estágio; spec 037).
    ...(
        [
            'params',
            'frameParams',
            'media',
            'scatter',
            'current',
            'ambient',
            'sampler',
            'reachMax',
            'dispatch',
            'open',
        ] as const
    ).map((id) => new SingletonResolver(FroxelsSchema, id, { name: `Froxels.${id}` })),
];

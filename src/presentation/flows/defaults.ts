import type { FlowRegistry, FlowRegistration } from '../../scene/flows/FlowRegistry';
import type { World } from '../../scene/world/World';
import type { EventBus } from '../../scene/events/EventBus';
import { GlobalIllumination } from '../../elements/lighting/GlobalIllumination';
import { ProbeFlow } from '../../elements/lighting/ProbeFlow';
import { Caustics } from '../../elements/lighting/caustics/Caustics';
import { CausticsFlow } from '../../elements/lighting/caustics/CausticsFlow';
import { RefractionFlow } from '../../elements/lighting/refraction/RefractionFlow';
import { RefractionCompositeFlow } from './RefractionCompositeFlow';
import { RefractionDenoiseFlow } from './RefractionDenoiseFlow';
import { RefractionMotionFlow } from './RefractionMotionFlow';
import { RayScene } from '../../elements/raytrace/RayScene';
import { rayReferencePoint, rayReferences } from '../../elements/raytrace/shaders';
import { SCENE_REFERENCE_TAG } from '../../elements/nodes/set/query';
import { renderableRecord } from '../../elements/scene/Renderable';
import { MaterialFunction } from '../../elements/extension/MaterialFunction';
import { LOBES, TRANSMISSIVE_LOBES } from '../../elements/material/pbr/lobes';
import { Subsurface } from '../../elements/lighting/subsurface/Subsurface';
import type { Resource } from '../../scene/contracts/Resource';
import { ForwardFlow } from './ForwardFlow';
import { ParticleFlow } from './ParticleFlow';
import { DiffuseCompositeFlow, DiffuseDrawFlow } from './DiffuseDrawFlow';
import { SoftSurfaceFlow } from '../../elements/physics/flows/SoftSurfaceFlow';
import { ShadowFlow } from './ShadowFlow';
import { PostFlow } from './PostFlow';
import { UIFlow } from './UIFlow';
import { DebugFlow } from './DebugFlow';
import { TransformFlow, TransformRoundFlow } from '../../elements/scene/flows/TransformFlow';
import { CameraFlow } from '../../elements/scene/flows/CameraFlow';
import { ShadowMatrixFlow } from '../../elements/scene/flows/ShadowMatrixFlow';
import { CollisionScene } from '../../elements/physics/collision/CollisionScene';
import { defaultMaterialByEvent } from '../../elements/physics/material/defaultMaterial';
import { articulatedBodiesByEvent } from '../../elements/physics/bodies/ArticulatedBody';
import { CollisionSceneFlow } from '../../elements/physics/collision/CollisionSceneFlow';
import { CollisionIndexFlow } from '../../elements/physics/collision/CollisionIndexFlow';
import { DEFAULT_SOLVER_REGISTRATIONS } from '../../elements/physics/flows/defaultFlows';
import { View, viewIndicesByEvent } from '../../elements/scene/View';
import { FrameTargets } from '../app/FrameTargets';
import { SceneRenderer } from '../resources/SceneRenderer';
import { PbrTables } from '../../elements/material/pbr/PbrTables';
import { PbrTablesFlow } from '../../elements/material/pbr/PbrTablesFlow';
import { HemisphereLight } from '../../elements/scene/HemisphereLight';
import { Sky } from '../../elements/scene/sky/Sky';
import { EnvironmentMap } from '../../elements/scene/environment/EnvironmentMap';
import { RefractionVolumeRequestFlow } from './RefractionVolumeRequestFlow';
import { ShadowRequestFlow } from './ShadowRequestFlow';
import { AreaShadowFlow } from './AreaShadowFlow';
import { areaShadowsByEvent } from '../../elements/lighting/areaShadow/areaShadowsByEvent';
import { rayShadowsByEvent } from '../../elements/lighting/rayShadow/rayShadowsByEvent';
import { EmitterFlow } from '../../elements/particles/EmitterFlow';
import { ParticleDepositFlow } from '../../elements/particles/deposit/ParticleDepositFlow';
import { GasFlow } from '../../elements/particles/gas/GasFlow';
import { VolumeFieldFlow } from '../../elements/physics/forcefields/VolumeFieldFlow';
import { DiffuseFlow } from '../../elements/particles/DiffuseFlow';
import { SurfaceFlow } from '../../elements/geometry/SurfaceFlow';
import { GraphGeometry } from '../../elements/geometry/GraphGeometry';
import { Transform } from '../../elements/scene/Transform';
import { InstanceRange } from '../../elements/geometry/InstanceRange';
import { OceanFlow } from '../../elements/water/OceanFlow';
import { ShallowWater } from '../../elements/water/ShallowWater';
import { ShallowWaterFlow } from '../../elements/water/ShallowWaterFlow';
import { WaterBodyFlow } from '../../elements/water/WaterBodyFlow';
import { WaterCouplingFlow } from '../../elements/water/WaterCouplingFlow';
import { WaterQueryFlow } from '../../elements/water/WaterQueryFlow';
import { WaterNetwork } from '../../elements/water/WaterNetwork';
import { SurfaceCollider } from '../../elements/physics/colliders/SurfaceCollider';
import { VertexAttributesSchema } from '../../elements/geometry/VertexAttributesSchema';
import { GraphFlow, GraphQueryFlow, type GraphFlowOptions } from '../../scene/graph/GraphFlow';
import { RaySceneFlow } from '../../elements/raytrace/RaySceneFlow';
import { FluidField } from '../../elements/fields/FluidField';
import { FluidFieldFlow } from '../../elements/fields/FluidFieldFlow';
import { Froxels } from '../../elements/media/Froxels';
import { LightState } from '../../elements/scene/LightState';
import { LightStateFlow } from '../../elements/scene/LightStateFlow';
import { FroxelFlow } from '../../elements/media/FroxelFlow';
import { FroxelFrameFlow } from '../../elements/media/FroxelFrameFlow';
import { EnergyFlow } from '../../elements/physics/energy/EnergyFlow';
import { RigidReactionFlow } from '../../elements/physics/flows/RigidReactionFlow';
import { ParticleContactFlow } from '../../elements/physics/coupling/ParticleContactFlow';
import { FluidSourceFlow } from '../../elements/particles/FluidSourceFlow';
import { SpatialQueryFlow } from '../../elements/physics/queries/SpatialQueryFlow';
import { SoftEnergyFlow } from '../../elements/physics/energy/SoftEnergyFlow';
import { BodySleepFlow } from '../../elements/physics/sleep/BodySleepFlow';
import { SkyFlow } from '../../elements/scene/sky/SkyFlow';
import { SkyAerialFlow } from '../../elements/scene/sky/SkyAerialFlow';
import { CloudLayer } from '../../elements/media/clouds/CloudLayer';
import { CloudNoiseFlow } from '../../elements/media/clouds/CloudNoiseFlow';
import { CloudLightFlow } from '../../elements/media/clouds/CloudLightFlow';
import { CloudFlow } from '../../elements/media/clouds/CloudFlow';
import { SkyCompositeFlow } from './SkyCompositeFlow';
import { SkyReactiveFlow } from './SkyReactiveFlow';
import { FroxelReachFlow } from './FroxelReachFlow';
import { SkyOverflowFlow } from './SkyOverflowFlow';
import { Camera } from '../../elements/scene/Camera';
import { SkyAmbientFlow } from '../../elements/scene/sky/SkyAmbientFlow';
import { EnvironmentFlow } from '../../elements/scene/environment/EnvironmentFlow';
import { VIRTUAL_IMAGE_TAG } from '../../elements/nodes/image';
import { VirtualTextures } from '../../elements/material/virtual/VirtualTextures';
import { use } from '../../scene/flows/frameAccess';
import { VirtualTextureFlow } from '../../elements/material/virtual/VirtualTextureFlow';
import { LightViewAtlas } from '../../elements/scene/LightViewAtlas';
import { ShadowMap } from '../../elements/scene/ShadowMap';
import { shadowViewsByEvent } from '../../elements/scene/shadowCaster';
import type { AntialiasingMode } from '../../elements/scene/TemporalAntialiasing';

/** Dependências dos estágios padrão: o World da cena, onde entram os alvos do quadro (`FrameTargets`). */
export interface PresentationDefaultsOptions {
    /** World da cena. */
    readonly world: World;
    /**
     * Eventos da cena: com eles, a entrada de uma `GlobalIllumination` retira o hemisfério (e garante a `RayScene`) e a
     * saída da última o devolve (spec 033, R7), e as luzes com sombra ganham a sua vista no atlas único das sombras
     * (spec 013). Obrigatórios: sem eles nenhuma luz teria sombra, em silêncio.
     */
    readonly events: EventBus;
    /** Amostras por pixel dos alvos da cena (MSAA; spec 008). Default 4. */
    readonly samples?: 1 | 4;
    /** Modo do antisserrilhado da cena (spec 034). Default `'temporal'`. */
    readonly antialiasing?: AntialiasingMode;
    /**
     * O `maxStorageBufferBindingSize` do adaptador (bytes): o teto do atlas único das sombras (spec 013). Sem ele, o
     * mínimo do WebGPU.
     */
    readonly maxStorageBufferBindingSize?: number;
}

/**
 * Bag dos Flows default registrados pelo Application. Permite o app
 * customizar diretamente (e.g. `defaults.post.addEffect(new Bloom(...))`,
 * `defaults.debug.setEnabled(true)`).
 */
export interface PresentationDefaults {
    /** Estágio de transformação (fase `transform`): intenção dos Transform → matrizes de mundo. */
    readonly transform: TransformFlow;
    /** Estágio de câmera (fase `transform`, depois da composição): parâmetros + Transform → matrizes da câmera. */
    readonly camera: CameraFlow;
    /** Estágio da matriz de sombra (fase `transform`, depois da câmera): direção da luz → matriz do `ShadowMap`. */
    readonly shadowMatrix: ShadowMatrixFlow;
    /** Render principal: desenha a cena nos `FrameTargets` (câmera, mundo, materiais e sombra pelos slots). */
    readonly forward: ForwardFlow;
    /** Corpos de partículas em sprites (fase `forward`, depois do forward), lidos direto dos pools dos corpos. */
    readonly particles: ParticleFlow;
    /** Passe de profundidade do ponto de vista da luz que projeta sombra, no `ShadowMap` dela. */
    readonly shadow: ShadowFlow;
    /** Post-processing chain (Bloom/Vignette/etc. em ping-pong). */
    readonly post: PostFlow;
    /** UI pass (quads + glyphs sobre o canvas). */
    readonly ui: UIFlow;
    /** Debug overlay — emite profilerStats event quando habilitado. */
    readonly debug: DebugFlow;
    /**
     * O renderizador da cena (spec 039): o perfil de qualidade, os caminhos de luz, as cáusticas, o antisserrilhado, o
     * filtro temporal e a saída (`defaults.renderer.profile = 'medium'`, `defaults.renderer.output.data.exposure = 1`).
     */
    readonly renderer: SceneRenderer;
    /**
     * Luz ambiente da cena (spec 011): o hemisfério céu/chão no lugar da constante escondida — ajuste em `data`
     * (`defaults.ambient.data.intensity = 0.5`) ou remova do World (só as luzes diretas iluminam).
     */
    readonly ambient: HemisphereLight;
    /** Alvos HDR da cena (cor, amostras, profundidade e a cópia com mips). */
    readonly targets: FrameTargets;
    /**
     * A vista principal (spec 044, US6): a primeira câmera da cena no canvas. As vistas a mais entram na cena pela
     * aplicação (`new View({ name, camera, target })`).
     */
    readonly view: View;
}

/** Estágios padrão de uma cena, os registros por factory, os alvos do quadro e quantas aplicações os usam. */
interface RegisteredDefaults {
    readonly defaults: PresentationDefaults;
    readonly registrations: readonly FlowRegistration[];
    readonly frameTargets: FrameTargets;
    readonly view: View;
    readonly fluidField: FluidField;
    /** A cena de colisão (spec 046): os dados derivados dos colliders, lidos por todo estágio que colide. */
    readonly collisionScene: CollisionScene;
    readonly froxels: Froxels;
    readonly lightState: LightState;
    readonly renderer: SceneRenderer;
    readonly pbrTables: PbrTables;
    readonly ambient: HemisphereLight;
    readonly world: World;
    users: number;
    /** Cancela a troca do hemisfério pela iluminação global. */
    readonly unsubscribe: () => void;
}

/** Estágios padrão por cena (`FlowRegistry`): registrados uma vez, desregistrados com o último usuário. */
const DEFAULTS_BY_SCENE = new WeakMap<FlowRegistry, RegisteredDefaults>();

/**
 * Registra por factory os estágios padrão da cena — Transform, Camera, ShadowMatrix, Shadow, Forward, os da água, Post,
 * Debug e UI, mais os solvers
 * padrão — e insere os alvos do quadro (`FrameTargets`: o render principal desenha neles, o pós-processamento os lê
 * pelo slot). **Uma vez por cena**: chamadas seguintes com o mesmo `FlowRegistry` devolvem os mesmos estágios e
 * contam mais um usuário (várias aplicações na mesma cena não duplicam estágios). Cada chamada deve ser pareada com
 * `releasePresentationDefaults`.
 *
 * A ordem no quadro sai do que cada estágio lê e escreve (spec 043); a fase (`physics`, `transform`, `shadow`,
 * `forward`, `post`, `ui`) é rótulo.
 *
 * Chamado por `Application.create`. Apps que querem outro pipeline podem registrar as suas factories
 * (`flows.register`/`flows.override`).
 */
export function registerPresentationDefaults(
    flows: FlowRegistry,
    options: PresentationDefaultsOptions,
): PresentationDefaults {
    const existing = DEFAULTS_BY_SCENE.get(flows);
    if (existing !== undefined) {
        existing.users++;
        return existing.defaults;
    }
    const frameTargets = new FrameTargets({ samples: options.samples ?? 4 });
    options.world.insert(frameTargets);
    // A vista principal (spec 044, US6): a primeira câmera da cena no canvas.
    const view = new View();
    options.world.insert(view);
    // Campo dos fluidos (spec 033, R11): a superfície contínua dos corpos de fluido (a aparência pelo grafo), na GPU.
    const fluidField = new FluidField();
    options.world.insert(fluidField);
    // A cena de colisão (spec 046): os dados derivados dos colliders, uma vez, lidos por todo estágio que colide.
    const collisionScene = new CollisionScene();
    options.world.insert(collisionScene);
    // O material mecânico padrão da cena (spec 045): o dos corpos que não declaram um, no slot 0 do pool.
    const stopDefaultMaterial = defaultMaterialByEvent(options.world, options.events);
    // Froxels dos meios participantes (spec 033, R12): a névoa dos `FogVolume`, sem nada a fazer enquanto não há.
    const froxels = new Froxels();
    options.world.insert(froxels);
    // O estado das fontes de luz (spec 042, R10): a contagem, as visíveis a raios e a mudança de cada luz, na GPU.
    const lightState = new LightState();
    options.world.insert(lightState);
    // O renderizador (spec 039): numa entidade, a saída (lida pelo pós), o antisserrilhado (o estágio de câmera desloca
    // a amostra, o pós resolve o histórico), a refração traçada (os alvos só com um transmissivo desenhado) e o filtro
    // do sinal traçado; as cáusticas entram com o primeiro transmissivo.
    const renderer = new SceneRenderer({ antialiasing: options.antialiasing ?? 'temporal' });
    options.world.insert(renderer);
    // A névoa segue o perfil do renderizador (a resolução dos froxels, spec 034 T079); a luz global e as sombras, por
    // evento quando entram (`followRenderer`).
    renderer.adopt(froxels);
    // Tabelas do sombreamento físico (spec 011): geradas na GPU uma vez pelo `PbrTablesFlow`.
    const pbrTables = new PbrTables();
    options.world.insert(pbrTables);
    // Luz ambiente de hemisfério (spec 011): no lugar da constante 0,18 do desenho Lambert.
    const ambient = new HemisphereLight();
    options.world.insert(ambient);
    const { flows: stages, registrations } = createPresentationDefaults(flows);
    const events = options.events;
    const offs = [
        swapAmbientForGi(options.world, events, ambient, frameTargets),
        raySceneForTransmissives(options.world, events, renderer),
        subsurfaceForScattering(options.world, events, renderer),
        warnRaySceneUnsupported(options.world, events, renderer),
        followRenderer(options.world, events, renderer),
        // Depois do renderizador: o mapa entra nas vistas do atlas já com o tamanho do perfil, e o atlas nasce com os
        // tetos dele (as vistas, as páginas) e o limite do adaptador.
        viewIndicesByEvent(options.world, events),
        shadowViewsByEvent(options.world, events, () => ({
            views: renderer.shadows.views,
            atlasPagesMax: renderer.shadows.atlasPages,
            ...(options.maxStorageBufferBindingSize === undefined
                ? {}
                : { maxBindingSize: options.maxStorageBufferBindingSize }),
        })),
        // As luzes de área com sombra (spec 013, R5): um canal do `AreaShadow` para cada uma, até o teto do perfil.
        areaShadowsByEvent(options.world, events, () => renderer.shadows.areaLights),
        // A luz com sombra pedida além de um desses tetos (spec 042, T084): no desenho, a sombra de um raio por pixel.
        rayShadowsByEvent(options.world, events),
        warnShadowUnavailable(events),
        stopDefaultMaterial,
        // Os elos e as juntas dos corpos articulados (spec 045, T062): entram e saem com o conjunto.
        articulatedBodiesByEvent(options.world, events),
    ];
    const unsubscribe = (): void => {
        for (const off of offs) off();
    };
    const defaults: PresentationDefaults = {
        ...stages,
        renderer,
        ambient,
        targets: frameTargets,
        view,
    };
    DEFAULTS_BY_SCENE.set(flows, {
        defaults,
        registrations,
        frameTargets,
        view,
        fluidField,
        collisionScene,
        froxels,
        lightState,
        renderer,
        pbrTables,
        ambient,
        world: options.world,
        users: 1,
        unsubscribe,
    });
    return defaults;
}

/**
 * Libera um uso dos estágios padrão da cena. O último usuário os desregistra (e descarta: GPU e inscrições).
 * Devolve `true` quando foi o último usuário (nenhuma aplicação usa mais a cena).
 */
export function releasePresentationDefaults(flows: FlowRegistry): boolean {
    const entry = DEFAULTS_BY_SCENE.get(flows);
    if (entry === undefined) return true;
    entry.users--;
    if (entry.users > 0) return false;
    DEFAULTS_BY_SCENE.delete(flows);
    entry.unsubscribe();
    for (const registration of [...entry.registrations].reverse()) flows.unregister(registration);
    if (entry.world.entityIdOfResource(entry.ambient) !== undefined)
        entry.world.remove(entry.ambient);
    entry.world.remove(entry.pbrTables);
    entry.world.remove(entry.renderer);
    const caustics = entry.renderer.causticsResource;
    if (entry.world.entityIdOfResource(caustics) !== undefined) entry.world.remove(caustics);
    const subsurface = entry.renderer.subsurfaceResource;
    if (entry.world.entityIdOfResource(subsurface) !== undefined) entry.world.remove(subsurface);
    entry.world.remove(entry.fluidField);
    entry.world.remove(entry.collisionScene);
    entry.world.remove(entry.froxels);
    entry.world.remove(entry.lightState);
    entry.world.remove(entry.frameTargets);
    entry.world.remove(entry.view);
    return true;
}

/**
 * Estrutura de raios para a refração (spec 034, R1) e o transporte das cáusticas (T067c) por evento: o que um
 * transmissivo mostra vem do traçado, que consulta a `RayScene` — com a GI desligada também —, e a luz que passa por ele
 * chega pelas cáusticas. A entrada de uma função `material` transmissiva (o vidro, a água) — ou uma já na cena — insere
 * a `RayScene` e as cáusticas do renderizador, se a cena não tem (desligadas pelo renderizador, ficam desligadas).
 * Devolve o cancelamento.
 */
function raySceneForTransmissives(
    world: World,
    events: EventBus,
    renderer: SceneRenderer,
): () => void {
    const ensure = (resources: Iterable<Resource>): void => {
        for (const r of resources) {
            const transmissive =
                r instanceof MaterialFunction && (r.lobeMask & TRANSMISSIVE_LOBES) !== 0;
            if (!transmissive) continue;
            if (world.queryBySchemaName(RayScene.schema.name).length === 0)
                world.insert(new RayScene());
            if (world.queryBySchemaName(Caustics.schema.name).length === 0)
                world.insert(renderer.causticsResource);
            return;
        }
    };
    for (const record of world.allRecords()) ensure(record.resources);
    return events.on('resourcesChanged', (e) => {
        ensure(e.added);
    });
}

/**
 * O espalhamento sob a superfície por evento (spec 011, T113): a entrada de uma função `material` com o lobo de
 * subsuperfície (pele, cera, mármore) — ou uma já na cena — insere o `Subsurface` do renderizador, se a cena não tem
 * (os alvos e os pipelines são do desenho, só com um desses materiais). Sem um deles, nada entra. Devolve o
 * cancelamento.
 */
function subsurfaceForScattering(
    world: World,
    events: EventBus,
    renderer: SceneRenderer,
): () => void {
    const ensure = (resources: Iterable<Resource>): void => {
        for (const r of resources) {
            if (!(r instanceof MaterialFunction) || (r.lobeMask & LOBES.subsurface) === 0) continue;
            if (world.queryBySchemaName(Subsurface.schema.name).length === 0)
                world.insert(renderer.subsurfaceResource);
            return;
        }
    };
    for (const record of world.allRecords()) ensure(record.resources);
    return events.on('resourcesChanged', (e) => {
        ensure(e.added);
    });
}

/**
 * A estrutura de raios que não coube no dispositivo (`raySceneUnsupported`, spec 034 T046) avisa, por evento, o que
 * depende dela na cena: a refração (`refractionUnsupported`), com um transmissivo e a refração ligada no renderizador,
 * e a luz global (`globalIlluminationUnsupported`), com uma `GlobalIllumination` — cada aviso uma vez, também para o que
 * entra depois. Devolve o cancelamento.
 */
function warnRaySceneUnsupported(
    world: World,
    events: EventBus,
    renderer: SceneRenderer,
): () => void {
    let reason: string | undefined;
    let refraction = false;
    let gi = false;
    const warn = (resources: Iterable<Resource>): void => {
        if (reason === undefined) return;
        for (const r of resources) {
            const transmissive =
                r instanceof MaterialFunction && (r.lobeMask & TRANSMISSIVE_LOBES) !== 0;
            if (!refraction && transmissive && renderer.lightPaths.refraction) {
                refraction = true;
                events.emit('refractionUnsupported', { reason });
            }
            if (!gi && r instanceof GlobalIllumination) {
                gi = true;
                events.emit('globalIlluminationUnsupported', { reason });
            }
        }
    };
    const offs = [
        events.on('raySceneUnsupported', (e) => {
            reason = e.reason;
            for (const record of world.allRecords()) warn(record.resources);
        }),
        events.on('resourcesChanged', (e) => {
            warn(e.added);
        }),
    ];
    return () => {
        for (const off of offs) off();
    };
}

/**
 * A luz global e os mapas de sombra da cena seguem o renderizador por evento (spec 034, T079): os que entram — e os já
 * na cena — recebem os valores do perfil e dos ajustes dele (o que a autoria fixou neles vale por cima); os que saem
 * deixam de segui-lo. Devolve o cancelamento.
 */
function followRenderer(world: World, events: EventBus, renderer: SceneRenderer): () => void {
    const follows = (
        r: Resource,
    ): r is GlobalIllumination | ShadowMap | LightViewAtlas | CloudLayer =>
        r instanceof GlobalIllumination
        || r instanceof ShadowMap
        || r instanceof LightViewAtlas
        || r instanceof CloudLayer;
    for (const record of world.allRecords())
        for (const r of record.resources) if (follows(r)) renderer.adopt(r);
    return events.on('resourcesChanged', (e) => {
        for (const r of e.removed) if (follows(r)) renderer.release(r);
        for (const r of e.added) if (follows(r)) renderer.adopt(r);
    });
}

/**
 * A luz que pede sombra e fica sem ela (`shadowUnavailable`, spec 013, R8) chega ao console, uma vez por luz: ela
 * ilumina sem sombra — acima do teto de luzes com sombra do perfil, ou de um tipo sem sombra. Devolve o cancelamento.
 */
function warnShadowUnavailable(events: EventBus): () => void {
    const warned = new WeakSet<Resource>();
    return events.on('shadowUnavailable', ({ light, reason }) => {
        if (warned.has(light)) return;
        warned.add(light);
        console.warn(
            reason === 'limit'
                ? `clayflow: ${light.constructor.name} com castShadow passou do teto de luzes com sombra do perfil (renderer.shadows.views; a ordem é a de entrada na cena) — no desenho ela fica com a sombra de um raio por pixel, sem o filtro.`
                : `clayflow: ${light.constructor.name} com castShadow ficou sem sombra — o motor não faz sombra para esse tipo de luz.`,
        );
    });
}

/**
 * Hemisfério e iluminação global por evento (spec 033, R7): com uma `GlobalIllumination` na cena, a luz ambiente
 * constante do hemisfério dos estágios padrão sai (a luz que volta do céu é a das sondas, com a oclusão da cena, sem
 * contar o ambiente duas vezes); o hemisfério fica como o ambiente dos raios que escapam — o céu e o chão que as sondas e
 * a refração veem (spec 034: retirado inteiro, o raio que saía da cena via preto) — a menos que a cena tenha o próprio
 * ambiente (`Sky`, `EnvironmentMap`), que então é o único (retirado, como antes). A entrada da GI insere a `RayScene`
 * que os raios das sondas consultam, se a cena não tem, e liga o passe de profundidade dos `FrameTargets` (o sombreamento
 * por pixel fica caro: cada pixel sombreado uma vez); sem GI, o hemisfério e o passe voltam como estavam. Devolve o
 * cancelamento.
 */
function swapAmbientForGi(
    world: World,
    events: EventBus,
    ambient: HemisphereLight,
    targets: FrameTargets,
): () => void {
    const prepass = targets.data.depthPrepass;
    const count = (name: string): number => world.queryBySchemaName(name).length;
    // O hemisfério retirado por esta troca (a cena com o próprio ambiente) — só ele volta; o que a cena retirou fica fora.
    let removed = false;
    // O céu ilumina as superfícies sem GI (spec 041): a luz dele no lugar do hemisfério (que ficaria invisível na exposição
    // do dia); com a GI, as sondas são a luz que volta do céu.
    const skyLights = (gi: boolean): void => {
        for (const id of world.queryBySchemaName(Sky.schema.name))
            for (const r of world.resourcesOf(id)) if (r instanceof Sky) r.setAmbient(!gi);
        // A imagem do mundo também (spec 042): sem GI, a irradiância e a radiância filtrada dela nas superfícies.
        for (const id of world.queryBySchemaName(EnvironmentMap.schema.name))
            for (const r of world.resourcesOf(id))
                if (r instanceof EnvironmentMap) r.setAmbient(!gi);
    };
    return events.on('resourcesChanged', (e) => {
        const touched = [...e.added, ...e.removed].some(
            (r) =>
                r instanceof GlobalIllumination || r instanceof Sky || r instanceof EnvironmentMap,
        );
        if (!touched) return;
        const gi = count(GlobalIllumination.schema.name) > 0;
        const sky = count(Sky.schema.name) > 0;
        const environment = sky || count(EnvironmentMap.schema.name) > 0;
        const inWorld = world.entityIdOfResource(ambient) !== undefined;
        skyLights(gi);
        if (gi) {
            ambient.lighting = false;
            if (environment && inWorld) {
                world.remove(ambient);
                removed = true;
            }
            if (!environment && removed) {
                removed = false;
                world.insert(ambient);
            }
            if (count(RayScene.schema.name) === 0) world.insert(new RayScene());
            if (targets.data.depthPrepass !== 1) targets.data.depthPrepass = 1;
            return;
        }
        if (e.removed.some((r) => r instanceof GlobalIllumination)) {
            ambient.lighting = true;
            if (targets.data.depthPrepass !== prepass) targets.data.depthPrepass = prepass;
        }
        if (sky && inWorld) {
            world.remove(ambient);
            removed = true;
        } else if (!sky && removed) {
            removed = false;
            world.insert(ambient);
        }
    });
}

function createPresentationDefaults(flows: FlowRegistry): {
    flows: Omit<PresentationDefaults, 'renderer' | 'ambient' | 'targets' | 'view'>;
    registrations: readonly FlowRegistration[];
} {
    // A ordem do quadro — a gravação e a preparação — sai do que cada estágio lê e escreve (spec 043): a fase é rótulo, e
    // aqui não há prioridade nem posição.
    const transformRegistration = flows.register((ctx) => new TransformFlow(ctx), {
        type: 'transform',
        phase: 'transform',
    });
    const transform = transformRegistration.flow!;
    // Tabelas do sombreamento físico (spec 011), integradas uma vez.
    const pbrTablesRegistration = flows.register(() => new PbrTablesFlow(), {
        type: 'pbrTables',
        phase: 'transform',
    });
    // As matrizes da câmera, da matriz de mundo dela.
    const cameraRegistration = flows.register((ctx) => new CameraFlow(ctx), {
        type: 'camera',
        phase: 'transform',
    });
    // As matrizes de sombra, da câmera e da direção das luzes.
    const shadowMatrixRegistration = flows.register((ctx) => new ShadowMatrixFlow(ctx), {
        type: 'shadowMatrix',
        phase: 'transform',
    });
    // Os vértices das superfícies dos corpos moles, das partículas deles.
    const softSurfaceRegistration = flows.register((ctx) => new SoftSurfaceFlow(ctx), {
        type: 'softSurface',
        phase: 'transform',
    });
    // Superfícies paramétricas (spec 009).
    const surfaceRegistration = flows.register((ctx) => new SurfaceFlow(ctx), {
        type: 'parametricSurface',
        phase: 'transform',
    });
    // Grafos de nós de conjunto (spec 031): escrevem a `GraphGeometry` da entidade. Dois estágios (spec 049): os grafos que
    // não consultam a cena rodam antes da estrutura de raios; os que consultam (`GraphQueryFlow`), depois dela, em rodadas.
    const graphOptions = (
        requestsAfter: readonly string[],
        writesAfter?: readonly string[],
    ): GraphFlowOptions => ({
        ...(writesAfter === undefined ? {} : { writesAfter }),
        target: GraphGeometry,
        owns: ['vertices', 'indices', 'wireEdges', 'indirect', 'attributes'],
        pools: { attributes: VertexAttributesSchema.name },
        ranges: [
            { type: InstanceRange, descId: 'transform', poolKey: Transform.schema.name },
            {
                type: InstanceRange,
                descId: 'attributes',
                poolKey: VertexAttributesSchema.name,
            },
        ],
        // A consulta de outra geometria (spec 049): o dono do grafo dá a matriz de mundo e os registros de desenho dizem
        // onde a outra está.
        query: {
            owner: { type: Transform, descId: 'world' },
            records: renderableRecord.schema.name,
            produced: 'vertices',
            structure: 'bvh',
            moves: { type: Transform, descId: 'transform', schema: Transform.schema },
        },
        reference: {
            tag: SCENE_REFERENCE_TAG,
            point: rayReferencePoint,
            origin: rayReferences.origin,
            camera: Camera.schema,
            scene: RayScene.schema,
        },
        refreshOn: [{ event: 'virtualTextureResident', tag: VIRTUAL_IMAGE_TAG }],
        // A imagem virtual amostrada numa regra pede páginas como o desenho (spec 049): o estágio delas zera a fatia, e
        // o grafo preenche por cima.
        uses: [
            use.descriptor(VirtualTextures.schema, 'requests', {
                access: 'readWrite',
                after: requestsAfter,
            }),
            // Os níveis de altura do colisor do terreno (spec 050): o grafo do relevo os grava; o estágio dos colisores os
            // leva ao campo no quadro seguinte, antes da física.
            use.resource(SurfaceCollider, 'levels', {
                access: 'write',
                scope: 'entities',
                ...(writesAfter === undefined ? {} : { after: writesAfter }),
            }),
            // A rede de água do relevo (spec 050): o grafo dela a grava no estágio dos grafos; o relevo que a lê (o grafo
            // dos anéis, que lê a vista) roda no estágio de consulta, depois.
            use.descriptor(
                WaterNetwork.schema,
                'field',
                writesAfter === undefined ? { access: 'write' } : { after: ['GraphFlow'] },
            ),
            // As águas rasas (spec 050): o grafo da entidade grava o chão; o estágio delas avança a água; a malha da
            // superfície (um grafo que consulta a água) roda no estágio de consulta, depois.
            ...(writesAfter === undefined
                ? [use.descriptor(ShallowWater.schema, 'ground', { access: 'write' })]
                : [
                      // O grafo do chão que lê a rede de água (`riverReach`) roda aqui.
                      use.descriptor(ShallowWater.schema, 'ground', {
                          access: 'write',
                          after: ['GraphFlow'],
                      }),
                      use.descriptor(ShallowWater.schema, 'state', { after: ['ShallowWaterFlow'] }),
                      // A marca de gravação dos descritores da água consultada (a esteira entre eles).
                      use.descriptor(ShallowWater.schema, 'wake', { after: ['ShallowWaterFlow'] }),
                      use.descriptor(ShallowWater.schema, 'held', { after: ['ShallowWaterFlow'] }),
                      use.descriptor(ShallowWater.schema, 'foam', { after: ['ShallowWaterFlow'] }),
                      use.descriptor(ShallowWater.schema, 'surf', { after: ['ShallowWaterFlow'] }),
                  ]),
            // O estágio de consulta escreve a geometria dos grafos dele depois do `GraphFlow` (o dono do dado).
            ...(writesAfter === undefined
                ? []
                : [
                      // A matriz de mundo do dono, como a composição do quadro a deixa.
                      use.pool(Transform.worldSchema.name, { after: ['TransformFlow'] }),
                      ...(['vertices', 'indices', 'wireEdges', 'indirect'] as const).map((d) =>
                          use.resource(GraphGeometry, d, {
                              access: 'write',
                              after: ['GraphFlow'],
                              scope: 'entities',
                          }),
                      ),
                  ]),
        ],
    });
    const graphRegistration = flows.register(
        (ctx) => new GraphFlow(ctx, graphOptions(['VirtualTextureFlow'])),
        { type: 'setGraph', phase: 'transform' },
    );
    const graphQueryRegistration = flows.register(
        (ctx) =>
            new GraphQueryFlow(
                ctx,
                graphOptions(['VirtualTextureFlow', 'GraphFlow'], ['GraphFlow']),
            ),
        { type: 'setGraphQuery', phase: 'transform' },
    );
    // A composição das matrizes de mundo entre as rodadas dos grafos que consultam a cena (spec 049).
    const transformRoundRegistration = flows.register((ctx) => new TransformRoundFlow(ctx), {
        type: 'transformRound',
        phase: 'transform',
    });
    // O mar por espectro (spec 050): as ondas de cada `Ocean` da cena, a cada quadro.
    const oceanRegistration = flows.register((ctx) => new OceanFlow(ctx), {
        type: 'ocean',
        phase: 'transform',
    });
    // As águas rasas (spec 050): avançam depois de o grafo da entidade gravar o chão.
    const shallowWaterRegistration = flows.register((ctx) => new ShallowWaterFlow(ctx), {
        type: 'shallowWater',
        phase: 'transform',
    });
    // A consulta da água num ponto (spec 050): a altura, a profundidade e a velocidade, com a água do quadro.
    const waterQueryRegistration = flows.register((ctx) => new WaterQueryFlow(ctx), {
        type: 'waterQuery',
        phase: 'transform',
    });
    // Céu físico (spec 033): as tabelas da atmosfera e a vista do céu.
    const skyRegistration = flows.register((ctx) => new SkyFlow(ctx), {
        type: 'sky',
        phase: 'transform',
        perView: true,
    });
    // Nuvens (spec 041): o uniforme do quadro e os volumes de ruído.
    const cloudNoiseRegistration = flows.register(
        (ctx) => new CloudNoiseFlow(ctx, FrameTargets.schema),
        {
            type: 'cloudNoise',
            phase: 'transform',
            perView: true,
        },
    );
    // Campo dos fluidos (spec 033, R11): as partículas no campo e a caixa do volume.
    const fluidFieldRegistration = flows.register((ctx) => new FluidFieldFlow(ctx), {
        type: 'fluidField',
        phase: 'transform',
    });
    // Estrutura de raios (spec 033).
    const raySceneRegistration = flows.register((ctx) => new RaySceneFlow(ctx), {
        type: 'rayScene',
        phase: 'transform',
    });
    // O estado das fontes (spec 042).
    const lightStateRegistration = flows.register((ctx) => new LightStateFlow(ctx), {
        type: 'lightState',
        phase: 'shadow',
    });
    const shadowRegistration = flows.register((ctx) => new ShadowFlow(ctx), {
        type: 'shadow',
        phase: 'shadow',
    });
    // A luz das nuvens (spec 041): a cobertura, o ambiente, a sombra e o panorama.
    const cloudLightRegistration = flows.register((ctx) => new CloudLightFlow(ctx), {
        type: 'cloudLight',
        phase: 'shadow',
        perView: true,
    });
    // A luz do céu nas superfícies sem GI (spec 041).
    const skyAmbientRegistration = flows.register((ctx) => new SkyAmbientFlow(ctx), {
        type: 'skyAmbient',
        phase: 'shadow',
    });
    // A luz da imagem do mundo (spec 042, T055), preparada quando a imagem muda.
    const environmentRegistration = flows.register((ctx) => new EnvironmentFlow(ctx), {
        type: 'environment',
        phase: 'shadow',
    });
    // Sondas da iluminação global (spec 033).
    const probeRegistration = flows.register((ctx) => new ProbeFlow(ctx), {
        type: 'globalIllumination',
        phase: 'shadow',
        perView: true,
    });
    // Cáusticas (spec 034, T067c): os fótons pela estrutura de raios e pela superfície da água.
    const causticsRegistration = flows.register((ctx) => new CausticsFlow(ctx), {
        type: 'caustics',
        phase: 'shadow',
    });
    // Os dados da névoa do quadro (os parâmetros e os registros dos volumes), antes de quem os lê: as sondas, as
    // cáusticas, a luz das nuvens e a grade.
    const froxelFrameRegistration = flows.register((ctx) => new FroxelFrameFlow(ctx), {
        type: 'froxelFrame',
        phase: 'shadow',
        perView: true,
    });
    // Névoa (spec 033, R12).
    const froxelRegistration = flows.register((ctx) => new FroxelFlow(ctx), {
        type: 'froxels',
        phase: 'shadow',
        perView: true,
    });
    // A perspectiva aérea da câmera (spec 041), com a sombra das nuvens no ar.
    const skyAerialRegistration = flows.register((ctx) => new SkyAerialFlow(ctx), {
        type: 'skyAerial',
        phase: 'shadow',
        perView: true,
    });
    // Texturas virtuais dos materiais (spec 034, T060c): as cargas no atlas, a tabela renovada pelos pedidos do quadro
    // anterior e a fatia de agora dos pedidos zerada. Sem `VirtualTextures`, pendente.
    flows.register((ctx) => new VirtualTextureFlow(ctx), {
        type: 'virtualTextures',
        phase: 'shadow',
    });
    const forwardRegistration = flows.register((ctx) => new ForwardFlow(ctx, { output: 'scene' }), {
        type: 'forward',
        phase: 'forward',
        perView: true,
    });
    // Corpos de partículas em sprites.
    const particleRegistration = flows.register((ctx) => new ParticleFlow(ctx), {
        type: 'particles',
        phase: 'forward',
        perView: true,
    });
    // Pedidos de páginas do mapa de sombra virtual (spec 034, T060), para o estágio de sombra do quadro seguinte.
    const shadowRequestRegistration = flows.register((ctx) => new ShadowRequestFlow(ctx), {
        type: 'shadowRequest',
        phase: 'forward',
        perView: true,
    });
    // Sombra das luzes de área por raios (spec 013, R5), para o desenho do quadro seguinte.
    const areaShadowRegistration = flows.register((ctx) => new AreaShadowFlow(ctx), {
        type: 'areaShadow',
        phase: 'forward',
        perView: true,
    });
    // Pedido da refração pelos volumes (spec 034, T065f): a superfície da água à frente dos opacos (ou todo pixel com a
    // câmera dentro dela).
    const volumeRequestRegistration = flows.register(
        (ctx) => new RefractionVolumeRequestFlow(ctx),
        {
            type: 'refractionVolumeRequest',
            phase: 'forward',
            perView: true,
        },
    );
    // Refração traçada (spec 034, R1).
    const refractionRegistration = flows.register((ctx) => new RefractionFlow(ctx), {
        type: 'refraction',
        phase: 'forward',
        perView: true,
    });
    // Filtro do sinal traçado da refração (T044a), com o antisserrilhado temporal.
    const refractionDenoiseRegistration = flows.register((ctx) => new RefractionDenoiseFlow(ctx), {
        type: 'refractionDenoise',
        phase: 'forward',
        perView: true,
    });
    // Composição da refração traçada (T045): a cor e a profundidade dos transmissivos nos alvos.
    const refractionCompositeRegistration = flows.register(
        (ctx) => new RefractionCompositeFlow(ctx),
        { type: 'refractionComposite', phase: 'forward', perView: true },
    );
    // Movimento do que a refração mostra (T044a).
    const refractionMotionRegistration = flows.register((ctx) => new RefractionMotionFlow(ctx), {
        type: 'refractionMotion',
        phase: 'forward',
        perView: true,
    });
    // As nuvens na tela (spec 041) e a composição do céu (a perspectiva aérea em toda a geometria e as nuvens).
    const cloudRegistration = flows.register((ctx) => new CloudFlow(ctx, FrameTargets.schema), {
        type: 'clouds',
        phase: 'forward',
        perView: true,
    });
    const skyCompositeRegistration = flows.register((ctx) => new SkyCompositeFlow(ctx), {
        type: 'skyComposite',
        phase: 'forward',
        perView: true,
    });
    // O disco do sol acima do teto da cor (spec 041), para o espalhamento da lente no pós.
    const skyOverflowRegistration = flows.register((ctx) => new SkyOverflowFlow(ctx), {
        type: 'skyOverflow',
        phase: 'forward',
        perView: true,
    });
    // As partículas secundárias dos fluidos (a espuma, as bolhas, o borrifo) por acúmulo: a soma das manchas contra
    // a profundidade dos opacos e a composição, iluminada uma vez por pixel, sobre a cena composta.
    const diffuseDrawRegistration = flows.register((ctx) => new DiffuseDrawFlow(ctx), {
        type: 'diffuseDraw',
        phase: 'forward',
        perView: true,
    });
    const diffuseCompositeRegistration = flows.register((ctx) => new DiffuseCompositeFlow(ctx), {
        type: 'diffuseComposite',
        phase: 'forward',
        perView: true,
    });
    // O alcance da câmera (spec 041, R21): a decisão da GPU sobre a atmosfera nos froxels do quadro seguinte.
    const froxelReachRegistration = flows.register((ctx) => new FroxelReachFlow(ctx), {
        type: 'froxelReach',
        phase: 'post',
        perView: true,
    });
    // A máscara reativa do disco do sol (spec 041).
    const skyReactiveRegistration = flows.register((ctx) => new SkyReactiveFlow(ctx), {
        type: 'skyReactive',
        phase: 'forward',
        perView: true,
    });
    const postRegistration = flows.register((ctx) => new PostFlow(ctx), {
        type: 'post',
        phase: 'post',
        perView: true,
    });
    const debugRegistration = flows.register((ctx) => new DebugFlow(ctx), {
        type: 'debug',
        phase: 'forward',
    });
    const uiRegistration = flows.register((ctx) => new UIFlow(ctx), { type: 'ui', phase: 'ui' });
    // Emissores de partículas na GPU (spec 009).
    const emitterRegistration = flows.register((ctx) => new EmitterFlow(ctx), {
        type: 'emitters',
        phase: 'physics',
    });
    // A grade dos campos de volume (spec 047, T050): copiada da grade dos volumes no começo da física.
    flows.register((ctx) => new VolumeFieldFlow(ctx), {
        type: 'volumeField',
        phase: 'physics',
    });
    // O gás em grade (spec 047, T058): o passo dos volumes de gás e a imagem deles na grade da névoa.
    flows.register((ctx) => new GasFlow(ctx), {
        type: 'gas',
        phase: 'physics',
    });
    // O depósito das partículas nos volumes de névoa (spec 047, T049): depois do passo delas, antes de a névoa ler.
    flows.register((ctx) => new ParticleDepositFlow(ctx), {
        type: 'particleDeposit',
        phase: 'physics',
    });
    // Partículas secundárias dos fluidos (spec 010: spray, espuma, bolhas).
    const diffuseRegistration = flows.register((ctx) => new DiffuseFlow(ctx), {
        type: 'diffuse',
        phase: 'physics',
    });
    // A cena de colisão (spec 046): os dados derivados dos colliders, uma vez, antes de quem colide.
    flows.register((ctx) => new CollisionSceneFlow(ctx), {
        type: 'CollisionSceneFlow',
        phase: 'physics',
    });
    // O índice das formas (a tabela e a grade), montado na GPU depois do solver rígido.
    flows.register((ctx) => new CollisionIndexFlow(ctx), {
        type: 'CollisionIndexFlow',
        phase: 'physics',
    });
    // As consultas espaciais e o controlador de personagem (P9): contra os colliders, depois do solver rígido.
    flows.register((ctx) => new SpatialQueryFlow(ctx), {
        type: 'spatialQuery',
        phase: 'physics',
    });
    // Os corpos rígidos na água ampla (spec 050): o empuxo e o arrasto, somados na reação dos corpos.
    flows.register(() => new WaterBodyFlow(), {
        type: 'waterBody',
        phase: 'physics',
    });
    // A água de partículas acionada (spec 050, US4): a região no toque, a troca com as águas rasas.
    flows.register((ctx) => new WaterCouplingFlow(ctx), {
        type: 'waterCoupling',
        phase: 'physics',
    });
    // A torneira (spec 047, T027): as fontes que fazem nascer nos fluidos, no grupo de subpassos dos solvers de
    // partículas — antes deles, a cada passo.
    flows.register((ctx) => new FluidSourceFlow(ctx), {
        type: 'fluidSource',
        phase: 'physics',
    });
    // O contato entre partículas de solvers diferentes (P7): depois dos solvers de partículas.
    flows.register((ctx) => new ParticleContactFlow(ctx), {
        type: 'particleContact',
        phase: 'physics',
    });
    // A reação dos fluidos e dos corpos moles nos corpos rígidos (P7): depois dos solvers de partículas.
    flows.register(() => new RigidReactionFlow(), {
        type: 'rigidReaction',
        phase: 'physics',
    });
    // A energia dos corpos rígidos (spec 037): só com um `EnergyMeter` na cena.
    flows.register((ctx) => new EnergyFlow(ctx), {
        type: 'energy',
        phase: 'physics',
    });
    // A dos corpos moles (spec 037): idem.
    flows.register((ctx) => new SoftEnergyFlow(ctx), {
        type: 'softEnergy',
        phase: 'physics',
    });
    // O sono dos corpos de partículas (spec 045, T047): depois dos solvers, pelo canal `BodySleep`.
    flows.register((ctx) => new BodySleepFlow(ctx), {
        type: 'bodySleep',
        phase: 'physics',
    });
    // Solvers padrão por factory: a C2 instancia cada um no primeiro corpo do seu tipo.
    const solvers = DEFAULT_SOLVER_REGISTRATIONS.map((r) => flows.register(r.factory, r.options));
    return {
        flows: {
            transform,
            camera: cameraRegistration.flow!,
            shadowMatrix: shadowMatrixRegistration.flow!,
            shadow: shadowRegistration.flow!,
            forward: forwardRegistration.flow!,
            particles: particleRegistration.flow!,
            post: postRegistration.flow!,
            ui: uiRegistration.flow!,
            debug: debugRegistration.flow!,
        },
        registrations: [
            transformRegistration,
            pbrTablesRegistration,
            cameraRegistration,
            shadowMatrixRegistration,
            softSurfaceRegistration,
            surfaceRegistration,
            graphRegistration,
            graphQueryRegistration,
            transformRoundRegistration,
            oceanRegistration,
            shallowWaterRegistration,
            waterQueryRegistration,
            skyRegistration,
            cloudNoiseRegistration,
            fluidFieldRegistration,
            raySceneRegistration,
            shadowRegistration,
            cloudLightRegistration,
            skyAerialRegistration,
            skyAmbientRegistration,
            environmentRegistration,
            lightStateRegistration,
            probeRegistration,
            causticsRegistration,
            froxelFrameRegistration,
            froxelRegistration,
            forwardRegistration,
            particleRegistration,
            volumeRequestRegistration,
            shadowRequestRegistration,
            areaShadowRegistration,
            refractionRegistration,
            refractionDenoiseRegistration,
            refractionCompositeRegistration,
            refractionMotionRegistration,
            cloudRegistration,
            skyCompositeRegistration,
            skyOverflowRegistration,
            diffuseDrawRegistration,
            diffuseCompositeRegistration,
            skyReactiveRegistration,
            froxelReachRegistration,
            postRegistration,
            debugRegistration,
            uiRegistration,
            emitterRegistration,
            diffuseRegistration,
            ...solvers,
        ],
    };
}

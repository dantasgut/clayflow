import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema, fieldArray } from '../../../scene/descriptors/StructSchema';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import {
    wgslResource,
    type WgslResource,
    type WgslResourceType,
} from '../../../scene/shaders/WgslResource';
import { poolLive, spatialHash } from '../../gpu/compute/shaders';
import { timeResource } from '../../scene/resources';
import { bodyMaterial, fluidMaterial } from '../material/shaders';
import { positionBlock, random, sphKernels, triangleClosest } from '../../gpu/shaders/math';
import { CharacterController } from '../queries/CharacterController';
import { sharedConstant } from '../../../scene/shaders/SharedConstant';
import particleContactFacesSource from '../../gpu/wgsl/kernels/particle_contact_faces.wgsl?raw';
import particleContactKindsSource from '../../gpu/wgsl/math/particle_contact_kinds.wgsl?raw';
import { TAIT_GAMMA } from '../ParticlePhysics';
import particleContactSource from '../../gpu/wgsl/kernels/particle_contact.wgsl?raw';
import particleContactPoolSource from '../../gpu/wgsl/kernels/particle_contact_pool.wgsl?raw';

/** Pools que entram no contato entre solvers, no máximo (`CONTACT_KINDS` no kernel). */
export const PARTICLE_CONTACT_KINDS = 8;

/**
 * Um pool de partículas no contato entre solvers (P7): onde as partículas dele ficam na lista comum (a leitura e a
 * escrita são pelo registro gerado do esquema dele, `particleContactPoolFor`).
 */
export const ParticleContactKindSchema = new StructSchema(
    'ParticleContactKind',
    {
        /** Partículas do pool. */
        count: FieldType.u32,
        /** O início do pool na lista comum. */
        base: FieldType.u32,
        /** O raio de contato das partículas do pool (m), quando a partícula não guarda o dela. */
        radius: FieldType.f32,
        /** 1: o pool é de um solver de grade (MPM) — a correção de posição entra como velocidade (ver o kernel). */
        by_velocity: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);

/** A lista comum do contato entre solvers: o início de cada pool nela (os que não entram, no fim) e a grade. */
export const ParticleContactRangesSchema = new StructSchema(
    'ParticleContactRanges',
    {
        base: fieldArray(FieldType.vec4u, PARTICLE_CONTACT_KINDS / 4),
        /** Partículas na lista. */
        total: FieldType.u32,
        /** Baldes da grade menos um (a tabela da grade de pontos, potência de dois). */
        table_mask: FieldType.u32,
        /** O lado da célula da grade (m): o dobro do maior raio de contato, e ao menos o suporte do núcleo da pressão. */
        cell_size: FieldType.f32,
        /** O comprimento do núcleo da pressão entre fluidos (m; o suporte é o dobro): o espaçamento das partículas (C10). */
        pressure_h: FieldType.f32,
        /** Os slots do pool dos personagens (C16): as cápsulas de que as partículas saem. */
        characters: FieldType.u32,
        _pad0: FieldType.u32,
        _pad1: FieldType.u32,
        _pad2: FieldType.u32,
        /** A âncora do domínio das partículas (blocos): a posição em duas partes do personagem vem para ela. */
        anchor: FieldType.vec4i,
    },
    { addressSpace: 'uniform' },
);

/**
 * A rodada do contato (spec 045, T051b), uma região por número de rodadas do quadro (offset dinâmico): `slots` rodadas
 * no quadro; `interleaved` 1 quando os solvers avançam entre elas (o grupo de subpassos) — cada rodada vê o movimento de
 * um subpasso —, 0 quando as rodadas rodam depois dos solvers, sobre as mesmas posições.
 */
export const ParticleContactRoundSchema = new StructSchema(
    'ParticleContactRound',
    {
        slots: FieldType.u32,
        interleaved: FieldType.u32,
        _pad0: FieldType.u32,
        _pad1: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);

/**
 * As faces de um pool de corpos moles no contato (C11): quantas, onde começam os nós delas na lista comum (o início do
 * pool das partículas do solver) e a ordem desse pool entre os presentes.
 */
export const ParticleContactFacesSchema = new StructSchema(
    'ParticleContactFaces',
    {
        count: FieldType.u32,
        nodes: FieldType.u32,
        kind: FieldType.u32,
        _pad: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);

/** A escala do ponto fixo das partes dos nós nas faces (m e m/s): 2⁻²⁰ de passo, até ±2 000 por soma (C11). */
const CONTACT_FACE_FIXED = sharedConstant('CONTACT_FACE_FIXED', 1048576, 'f32');

/**
 * As palavras de cada item da lista em `contact_face_delta`: Δx da sobreposição e quantos pares, Δv dela, e o impulso
 * da pressão do fluido nas faces (C34; somado, não entra na média).
 */
const CONTACT_FACE_WORDS = sharedConstant('CONTACT_FACE_WORDS', 12, 'u32');

/** Um `vec4f` da lista comum (o centro e o raio; a velocidade e o inverso da massa; as correções). */
export const ParticleContactVec4Schema = new StructSchema('ParticleContactVec4', {
    v: FieldType.vec4f,
});

const priv = (
    name: string,
    access: 'read' | 'read_write',
    type: WgslResourceType,
): ReturnType<typeof wgslResource> =>
    wgslResource({
        name,
        binding: { storage: access },
        type,
        frequency: 'stage',
        provider: 'private',
    });

const vec4s = { wgsl: 'vec4f', array: true } as const;
const words = { wgsl: 'u32', array: true } as const;

/** Recursos do contato entre solvers: ligados por kernel pelo `ParticleContactFlow` (o pool muda de um para o outro). */
export const particleContactResources = Object.freeze({
    /** Os slots vivos do pool. */
    live: priv('contact_live', 'read', words),
    /** Onde o pool fica na lista comum. */
    kind: wgslResource({
        name: 'contact_kind',
        binding: { uniform: true },
        type: { schema: ParticleContactKindSchema },
        frequency: 'stage',
        provider: 'private',
    }),
    /** O início de cada pool na lista comum. */
    ranges: wgslResource({
        name: 'contact_ranges',
        binding: { uniform: true },
        type: { schema: ParticleContactRangesSchema },
        frequency: 'stage',
        provider: 'private',
    }),
    /** A rodada: quantas no quadro e se os solvers avançam entre elas (uma região por número de rodadas). */
    round: wgslResource({
        name: 'contact_round',
        binding: { uniform: true },
        type: { schema: ParticleContactRoundSchema },
        frequency: 'draw',
        provider: 'private',
    }),
    /** A lista comum: o centro e o raio (negativo: fora do contato). */
    proxies: priv('contact_proxies', 'read_write', vec4s),
    /** A velocidade e o inverso da massa de cada partícula da lista. */
    state: priv('contact_state', 'read_write', vec4s),
    /** A correção de posição (com a marca de contato em `w`) e a de velocidade, dois `vec4f` por partícula. */
    deltas: priv('contact_deltas', 'read_write', vec4s),
    /**
     * O termo de pressão de cada partícula da lista, p/δ² = p V² (`x`; −1 no sólido): o da força de pressão entre
     * fluidos de solvers diferentes (C10); o volume da partícula de fluido (`y`, C34) e a permeância do material do nó
     * de corpo mole (`z`, m/(Pa·s); C21).
     */
    pressure: priv('contact_pressure', 'read_write', vec4s),
    /** As partes nas faces (C11, C34): `CONTACT_FACE_WORDS` inteiros por item da lista, em ponto fixo. */
    faceDelta: priv('contact_face_delta', 'read_write', { wgsl: 'atomic<i32>', array: true }),
    /** Os personagens (C16): o que a aplicação manda (o raio e a meia altura), o estado (a posição, a velocidade) e os vivos. */
    characterInputs: priv('contact_character_inputs', 'read', {
        schema: CharacterController.inputSchema,
        array: true,
    }),
    characterStates: priv('contact_character_states', 'read', {
        schema: CharacterController.stateSchema,
        array: true,
    }),
    characterLive: priv('contact_character_live', 'read', words),
    /** Quantas faces o pool tem e onde os nós delas ficam na lista comum. */
    faces: wgslResource({
        name: 'contact_faces',
        binding: { uniform: true },
        type: { schema: ParticleContactFacesSchema },
        frequency: 'stage',
        provider: 'private',
    }),
    /** A grade sobre a lista comum (`SpatialHashGrid`): o início de cada balde nos itens. */
    cellStart: priv('contact_cell_start', 'read', words),
    /** As partículas de cada balde. */
    cellCount: priv('contact_cell_count', 'read', words),
    /** Os índices das partículas da lista comum, agrupados por balde e em ordem dentro dele. */
    cellItems: priv('contact_cell_items', 'read', words),
});
const R = particleContactResources;

/** O pool de uma partícula da lista comum (os inícios em `contact_ranges`). */
const contactKinds = wgslModule({
    name: 'particle_contact_kinds',
    source: particleContactKindsSource,
    requires: [R.ranges, timeResource, random],
    structs: [ParticleContactRangesSchema],
});

/** O contato entre partículas de solvers diferentes (P7): resolver, sobre a lista comum. */
export const particleContact = wgslModule({
    name: 'particle_contact',
    source: particleContactSource,
    requires: [
        spatialHash,
        sphKernels,
        poolLive,
        positionBlock,
        timeResource,
        WORKGROUP_SIZE.module,
        contactKinds,
        R.ranges,
        R.round,
        R.proxies,
        R.state,
        R.deltas,
        R.pressure,
        R.characterInputs,
        R.characterStates,
        R.characterLive,
        R.cellStart,
        R.cellCount,
        R.cellItems,
    ],
    structs: [
        ParticleContactRangesSchema,
        ParticleContactRoundSchema,
        CharacterController.inputSchema,
        CharacterController.stateSchema,
    ],
});

/** Como o pool guarda o inverso da massa e o raio de contato (P7). */
export interface ParticleContactPool {
    /** O esquema das partículas do pool (`pos`, `vel` e `block` lidos pelo registro gerado dele). */
    readonly schema: StructSchema;
    /**
     * O corpo mole: o inverso da massa em `pos.w` e o raio de contato no campo `radius` de cada partícula; senão, o
     * inverso da massa pelo material do corpo da partícula (a tabela por corpo) e o raio do pool.
     */
    readonly soft: boolean;
    /**
     * A pressão do fluido do pool (C10): `none` no sólido; `sph` (a do Tait em `vel.w`, a densidade em `pos.w`), `pbf`
     * (a do subpasso em `pressure`, na densidade de repouso), `mpm` (K (1 − J) pelo gradiente de deformação). Padrão
     * `none`.
     */
    readonly pressure?: ParticleContactPressure;
}

/** De onde vem a pressão de um pool no contato entre solvers (`ParticleContactPool.pressure`). */
type ParticleContactPressure = 'none' | 'sph' | 'pbf' | 'mpm';

/**
 * O corpo do acessor `contact_pool_pressure(i)`: o termo de pressão da partícula, p/δ² = p V² (a densidade de número
 * δ = 1/V; Solenthaler e Pajarola 2008), com a pressão do solver dela, grampeada em zero como no SPH; −1 no sólido, que
 * fica de fora da força de pressão (o par só existe entre dois fluidos).
 */
function pressureTerm(kind: ParticleContactPressure): string {
    const row = 'let row = fluid_materials[fluid_material_index(contact_pool[i].block)];';
    switch (kind) {
        case 'sph':
            return `${row}
    let v = row.mass / max(contact_pool[i].pos.w, 1e-6);
    return max(contact_pool[i].vel.w, 0.0) * v * v;`;
        case 'pbf':
            return `${row}
    let v = row.mass / row.rest_density;
    return max(contact_pool[i].pressure, 0.0) * v * v;`;
        case 'mpm':
            // O módulo volumétrico do MPM é ρ₀c², a rigidez de Tait da linha vezes γ.
            return `${row}
    let q = contact_pool[i];
    let j = max(determinant(mat3x3f(q.F_col0.xyz, q.F_col1.xyz, q.F_col2.xyz)), 1e-3);
    let v = row.mass / row.rest_density * j;
    return max(row.stiffness * ${TAIT_GAMMA.toFixed(1)} * (1.0 - j), 0.0) * v * v;`;
        case 'none':
            return 'return -1.0;';
    }
}

/** O corpo do acessor `contact_pool_volume(i)`: o volume da partícula de fluido (m³; zero no sólido). */
function volumeTerm(kind: ParticleContactPressure): string {
    const row = 'let row = fluid_materials[fluid_material_index(contact_pool[i].block)];';
    switch (kind) {
        case 'sph':
            return `${row}
    return row.mass / max(contact_pool[i].pos.w, 1e-6);`;
        case 'pbf':
            return `${row}
    return row.mass / row.rest_density;`;
        case 'mpm':
            return `${row}
    let q = contact_pool[i];
    return row.mass / row.rest_density * max(determinant(mat3x3f(q.F_col0.xyz, q.F_col1.xyz, q.F_col2.xyz)), 1e-3);`;
        case 'none':
            return 'return 0.0;';
    }
}

/** O módulo de juntar e devolver de um pool e o recurso do pool nele (ligado pelo estágio). */
export interface ParticleContactPoolShader {
    readonly shader: WgslModule;
    readonly pool: WgslResource;
}

const pools = new Map<string, ParticleContactPoolShader>();

/**
 * Juntar e devolver de um pool (P7): o pool ligado com o registro gerado do esquema dele e os acessores com nome, um
 * módulo por esquema.
 */
export function particleContactPoolFor(pool: ParticleContactPool): ParticleContactPoolShader {
    const pressure = pool.pressure ?? 'none';
    const key = `${pool.schema.name}:${pool.soft ? 'soft' : 'material'}:${pressure}`;
    let m = pools.get(key);
    if (m === undefined) {
        const particles = priv('contact_pool', 'read_write', { schema: pool.schema, array: true });
        const invMass = pool.soft
            ? 'contact_pool[i].pos.w'
            : 'fluid_materials[fluid_material_index(contact_pool[i].block)].inv_mass';
        const radius = pool.soft ? 'contact_pool[i].radius' : 'contact_kind.radius';
        const shader = wgslModule({
            name: `particle_contact_pool_${pool.schema.name}`,
            source: `// Os acessores do pool ${pool.schema.name} no contato entre solvers (P7).
fn contact_pool_position(i: u32) -> vec3f { return contact_pool[i].pos.xyz; }
fn contact_pool_velocity(i: u32) -> vec3f { return contact_pool[i].vel.xyz; }
fn contact_pool_inv_mass(i: u32) -> f32 { return ${invMass}; }
fn contact_pool_radius(i: u32) -> f32 { return ${radius}; }
fn contact_pool_pressure(i: u32) -> f32 {
    ${pressureTerm(pressure)}
}
fn contact_pool_volume(i: u32) -> f32 {
    ${volumeTerm(pressure)}
}
fn contact_pool_permeability(i: u32) -> f32 {
    ${pool.soft ? 'return material_of(body_of(contact_pool[i].block)).permeability;' : 'return 0.0;'}
}
fn contact_pool_move(i: u32, dx: vec3f) { contact_pool[i].pos += vec4f(dx, 0.0); }
fn contact_pool_push(i: u32, dv: vec3f) { contact_pool[i].vel += vec4f(dv, 0.0); }
${particleContactPoolSource}`,
            requires: [
                poolLive,
                timeResource,
                WORKGROUP_SIZE.module,
                particles,
                R.live,
                R.kind,
                R.round,
                R.proxies,
                R.state,
                R.deltas,
                R.pressure,
                R.faceDelta,
                CONTACT_FACE_FIXED.module,
                CONTACT_FACE_WORDS.module,
                ...(pool.soft ? [bodyMaterial] : [fluidMaterial]),
            ],
            structs: [pool.schema, ParticleContactKindSchema, ParticleContactRoundSchema],
        });
        m = { shader, pool: particles };
        pools.set(key, m);
    }
    return m;
}

const faceModules = new Map<string, ParticleContactPoolShader>();

/**
 * O passe das faces de um pool de corpos moles no contato (C11; `particle_contact_faces.wgsl`) e o recurso do pool das
 * faces nele (ligado pelo estágio), um por esquema de face.
 */
export function particleContactFacesFor(schema: StructSchema): ParticleContactPoolShader {
    let m = faceModules.get(schema.name);
    if (m === undefined) {
        const faces = priv('contact_face_pool', 'read', { schema, array: true });
        const shader = wgslModule({
            name: `particle_contact_faces_${schema.name}`,
            source: particleContactFacesSource,
            requires: [
                spatialHash,
                triangleClosest,
                timeResource,
                WORKGROUP_SIZE.module,
                CONTACT_FACE_FIXED.module,
                CONTACT_FACE_WORDS.module,
                sphKernels,
                contactKinds,
                faces,
                R.faces,
                R.ranges,
                R.round,
                R.proxies,
                R.state,
                R.pressure,
                R.cellStart,
                R.cellCount,
                R.cellItems,
                R.faceDelta,
            ],
            structs: [
                schema,
                ParticleContactFacesSchema,
                ParticleContactRangesSchema,
                ParticleContactRoundSchema,
            ],
        });
        m = { shader, pool: faces };
        faceModules.set(schema.name, m);
    }
    return m;
}

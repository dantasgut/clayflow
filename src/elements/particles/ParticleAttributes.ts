import type { ExtensionParamType } from '../../scene/contracts/ExtensionParams';
import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import { poolArenaReader, poolArenaWriter } from '../../scene/shaders/poolArena';
import { wgslModule, type WgslModule } from '../../scene/shaders/WgslModule';

/** O tipo de um atributo do autor (os mesmos dos parâmetros das funções de ponto). */
export type ParticleAttributeType = ExtensionParamType;

/**
 * Os atributos prontos (spec 047, R3): cor (rgba), tamanho (m), rotação (rad), temperatura (K), carga (C) e espécie (o
 * índice). A cor é a que a fonte dá à partícula (`EmittedParticle.color`); a carga é a que os campos de força recebem
 * (`FieldBody.charge`).
 */
export const READY_PARTICLE_ATTRIBUTES = Object.freeze({
    color: 'vec4f',
    size: 'f32',
    rotation: 'f32',
    temperature: 'f32',
    charge: 'f32',
    species: 'u32',
} as const satisfies Record<string, ParticleAttributeType>);

/** Um atributo pronto. */
export type ReadyParticleAttribute = keyof typeof READY_PARTICLE_ATTRIBUTES;

/** Os atributos de um sistema: nomes prontos, ou nome → tipo (os prontos com o tipo deles). */
export type ParticleAttributesDeclaration =
    | readonly ReadyParticleAttribute[]
    | Readonly<Record<string, ParticleAttributeType>>;

/**
 * O layout dos atributos de um sistema (spec 047, T018): o struct `ParticleAttributes` com um campo por atributo, num
 * pool por layout (`ParticleAttributes:<hash>`, na arena da GPU: lido e escrito pelos acessores, sem ligação própria),
 * no slot da partícula (um recurso ocupa o mesmo slot em todos os pools dele). O módulo `io` dá aos programas do
 * estágio o mesmo jeito de ler e escrever, com ou sem atributos:
 *
 * - `struct ParticleView` — o que a função `particle_update_fn` vê: o slot, a posição (local ao bloco), o bloco, a
 *   velocidade, a idade, a duração e os atributos;
 * - `struct ParticleChange` — o que ela devolve: a velocidade, a morte (`kill`, 0 ou 1) e os atributos;
 * - `emitted_attributes` — os atributos que a função `emit` dá à partícula que nasce (zerados antes de cada uma);
 * - `particle_attributes_get(slot)`, `particle_attributes_set(slot, a)` e `particle_attributes_born(slot, cor)` (os que
 *   a função `emit` deu, com a cor da fonte se o layout a tem); `particle_charge(a)` (a carga, 0 sem ela);
 *   `particle_color_set(a, cor)` (os atributos com a cor trocada, se o layout a tem).
 */
export interface ParticleAttributeLayout {
    /** O esquema dos atributos (struct `ParticleAttributes`); `undefined` sem atributos (nenhum pool). */
    readonly schema: StructSchema | undefined;
    /** O hash do layout (`'none'` sem atributos). */
    readonly hash: string;
    /** Os atributos, na ordem do struct. */
    readonly fields: Readonly<Record<string, ParticleAttributeType>>;
    /** O módulo de leitura e escrita (os structs da vista e da mudança, e os acessores). */
    readonly io: WgslModule;
    /**
     * O módulo do desenho (spec 047, T035), só de leitura — o que os materiais de partícula leem dos atributos, com ou
     * sem eles:
     *
     * - `particle_look_color(slot, cor)` — a cor da partícula: o atributo `color`, ou `cor` (a do registro dela) sem ele;
     * - `particle_look_radius(slot, raio)` — o raio em metros: o atributo `size` se positivo, ou `raio` (o do material);
     * - `particle_look_rotation(slot)` — o giro em radianos em torno do eixo da vista: o atributo `rotation`, ou 0;
     * - `particle_look_temperature(slot, kelvin)` — a temperatura (K): o atributo `temperature`, ou `kelvin` sem ele.
     */
    readonly look: WgslModule;
}

/** FNV-1a de 32 bits em hexadecimal. */
function fnv(text: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}

const NAME = /^[a-z][a-z0-9_]*$/;
const RESERVED = new Set(['_none']);

/** Os campos de uma declaração, validados (nome WGSL, tipo, o tipo dos prontos). */
function fieldsOf(
    declaration: ParticleAttributesDeclaration,
): Readonly<Record<string, ParticleAttributeType>> {
    const entries: [string, ParticleAttributeType][] = Array.isArray(declaration)
        ? (declaration as readonly string[]).map((n) => {
              const t = (READY_PARTICLE_ATTRIBUTES as Record<string, ParticleAttributeType>)[n];
              if (t === undefined)
                  throw new RangeError(
                      `ParticleSystem: atributo pronto '${n}' desconhecido (${Object.keys(READY_PARTICLE_ATTRIBUTES).join(', ')}).`,
                  );
              return [n, t];
          })
        : Object.entries(declaration as Record<string, ParticleAttributeType>);
    const out: Record<string, ParticleAttributeType> = {};
    for (const [n, t] of entries) {
        if (!NAME.test(n) || RESERVED.has(n))
            throw new RangeError(`ParticleSystem: nome de atributo inválido '${n}'.`);
        if (!(t in FieldType) || t.startsWith('atomic') || t.startsWith('mat'))
            throw new RangeError(`ParticleSystem: tipo '${t}' do atributo '${n}' não aceito.`);
        const ready = (READY_PARTICLE_ATTRIBUTES as Record<string, ParticleAttributeType>)[n];
        if (ready !== undefined && ready !== t)
            throw new RangeError(
                `ParticleSystem: o atributo pronto '${n}' é ${ready} (recebeu ${t}).`,
            );
        if (n in out) throw new RangeError(`ParticleSystem: atributo '${n}' repetido.`);
        out[n] = t;
    }
    return Object.freeze(out);
}

/** As partes comuns do módulo `io`: a vista e a mudança. */
const VIEW = `
struct ParticleView {
    slot: u32,
    position: vec3f,
    block: vec3i,
    velocity: vec3f,
    age: f32,
    duration: f32,
    attributes: ParticleAttributes,
}

struct ParticleChange {
    velocity: vec3f,
    kill: u32,
    attributes: ParticleAttributes,
}

/**
 * Os atributos que a função \`emit\` dá à partícula que nasce (zerados antes de cada uma; spec 047, T020): ela escreve
 * \`emitted_attributes.<nome> = ...\`. A cor é a de \`EmittedParticle.color\`.
 */
var<private> emitted_attributes: ParticleAttributes;

/** A mudança que deixa a partícula como está. */
fn particle_keep(p: ParticleView) -> ParticleChange {
    return ParticleChange(p.velocity, 0u, p.attributes);
}`;

/** O módulo `io` sem atributos: o struct de um campo só, sem pool. */
function noneIo(): WgslModule {
    return wgslModule({
        name: 'particle_io_none',
        source: `// Os atributos de um sistema sem atributos do autor (spec 047, T018): nenhum pool.
struct ParticleAttributes {
    _none: u32,
}
${VIEW}

fn particle_attributes_get(slot: u32) -> ParticleAttributes {
    return ParticleAttributes(0u);
}

fn particle_attributes_set(slot: u32, a: ParticleAttributes) {}

fn particle_attributes_born(slot: u32, color: vec4f) {}

fn particle_charge(a: ParticleAttributes) -> f32 {
    return 0.0;
}

fn particle_color_set(a: ParticleAttributes, color: vec4f) -> ParticleAttributes {
    return a;
}
`,
    });
}

/** O módulo do desenho sem os três atributos: os valores de quem chama. */
function noneLook(): WgslModule {
    return wgslModule({
        name: 'particle_look_none',
        source: `// O desenho de um sistema sem cor, tamanho nem rotação por partícula (spec 047, T035).
fn particle_look_color(slot: u32, color: vec4f) -> vec4f {
    return color;
}

fn particle_look_radius(slot: u32, radius: f32) -> f32 {
    return radius;
}

fn particle_look_rotation(slot: u32) -> f32 {
    return 0.0;
}

fn particle_look_temperature(slot: u32, kelvin: f32) -> f32 {
    return kelvin;
}
`,
    });
}

/** O módulo do desenho do layout: lê da arena da GPU os atributos que ele tem. */
function lookOf(
    fields: Readonly<Record<string, ParticleAttributeType>>,
    schema: StructSchema,
    hash: string,
    none: WgslModule,
): WgslModule {
    const color = fields.color === 'vec4f';
    const size = fields.size === 'f32';
    const rotation = fields.rotation === 'f32';
    const temperature = fields.temperature === 'f32';
    if (!color && !size && !rotation && !temperature) return none;
    const reader = poolArenaReader({
        name: 'particle_look',
        pool: schema.name,
        schema,
        arena: 'gpu',
    });
    return wgslModule({
        name: `particle_look_${hash}`,
        source: `// O desenho pelos atributos do layout ${hash} (spec 047, T035): o pool ${schema.name} na arena da GPU.
fn particle_look_color(slot: u32, color: vec4f) -> vec4f {
    return ${color ? 'particle_look[slot].color' : 'color'};
}

fn particle_look_radius(slot: u32, radius: f32) -> f32 {
    ${size ? 'let size = particle_look[slot].size;\n    return select(radius, size, size > 0.0);' : 'return radius;'}
}

fn particle_look_rotation(slot: u32) -> f32 {
    return ${rotation ? 'particle_look[slot].rotation' : '0.0'};
}

fn particle_look_temperature(slot: u32, kelvin: f32) -> f32 {
    return ${temperature ? 'particle_look[slot].temperature' : 'kelvin'};
}
`,
        requires: [reader],
        structs: [schema],
    });
}

const layouts = new Map<string, ParticleAttributeLayout>();
let lookNone: WgslModule | undefined;

/**
 * O layout de uma declaração de atributos (memorizado pela assinatura: o mesmo layout dá o mesmo pool e o mesmo
 * módulo). Declarar o layout põe o pool dele na arena da GPU.
 * @throws RangeError atributo pronto desconhecido, nome ou tipo inválido, tipo diferente do pronto, ou repetido.
 */
export function particleAttributes(
    declaration: ParticleAttributesDeclaration = {},
): ParticleAttributeLayout {
    const fields = fieldsOf(declaration);
    const signature = Object.entries(fields)
        .map(([n, t]) => `${n}:${t}`)
        .join(',');
    const known = layouts.get(signature);
    if (known !== undefined) return known;
    if (signature === '') {
        const none: ParticleAttributeLayout = Object.freeze({
            schema: undefined,
            hash: 'none',
            fields,
            io: noneIo(),
            look: (lookNone ??= noneLook()),
        });
        layouts.set(signature, none);
        return none;
    }
    const hash = fnv(signature);
    const schema = new StructSchema(
        `ParticleAttributes:${hash}`,
        Object.fromEntries(Object.entries(fields).map(([n, t]) => [n, FieldType[t]])),
        { wgslName: 'ParticleAttributes' },
    );
    const writer = poolArenaWriter({
        name: 'particle_attributes',
        pool: schema.name,
        schema,
    });
    const color = fields.color === 'vec4f' ? '\n    a.color = color;' : '';
    const charge = fields.charge === 'f32' ? 'a.charge' : '0.0';
    const io = wgslModule({
        name: `particle_io_${hash}`,
        source: `// Os atributos do autor do layout ${signature} (spec 047, T018): o pool ${schema.name} na arena da GPU, no slot
// da partícula.
${VIEW}

fn particle_attributes_get(slot: u32) -> ParticleAttributes {
    return particle_attributes[slot];
}

fn particle_attributes_set(slot: u32, a: ParticleAttributes) {
    particle_attributes[slot] = a;
}

fn particle_attributes_born(slot: u32, color: vec4f) {
    var a = emitted_attributes;${color}
    particle_attributes[slot] = a;
}

fn particle_charge(a: ParticleAttributes) -> f32 {
    return ${charge};
}

fn particle_color_set(a: ParticleAttributes, color: vec4f) -> ParticleAttributes {
    var o = a;${fields.color === 'vec4f' ? '\n    o.color = color;' : ''}
    return o;
}
`,
        requires: [writer],
        structs: [schema],
    });
    const look = lookOf(fields, schema, hash, (lookNone ??= noneLook()));
    const layout: ParticleAttributeLayout = Object.freeze({ schema, hash, fields, io, look });
    layouts.set(signature, layout);
    return layout;
}

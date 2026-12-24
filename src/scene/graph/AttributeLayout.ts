import { FieldType } from '../descriptors/FieldType';
import { StructSchema } from '../descriptors/StructSchema';
import { NodeGraphError } from './NodeGraphError';

// Atributos com nome na geometria de um grafo de conjunto (spec 049, D2): cada domínio (ponto, face, cópia; a célula de
// um campo em grade, spec 050) leva um
// buffer só, de registro gerado — a união dos atributos que o grafo guarda naquele domínio. O compilador do grafo
// infere o layout e confere as leituras; os kernels leem e escrevem os campos pelo nome.

/** Tipo de um atributo; `color` é um `vec3f` (a distinção é do autor) e `bool` é guardado como `u32`. */
export type AttributeType = 'f32' | 'vec3f' | 'color' | 'i32' | 'bool';

/** Onde o atributo mora: por ponto, por face, por cópia ou por célula de um campo em grade (spec 050). */
export type AttributeDomain = 'point' | 'face' | 'instance' | 'cell';

/** Os domínios, na ordem em que os layouts são gerados. */
export const ATTRIBUTE_DOMAINS: readonly AttributeDomain[] = Object.freeze([
    'point',
    'face',
    'instance',
    'cell',
]);

/** Um atributo: o nome (identificador WGSL), o tipo e o domínio. */
export interface AttributeSpec {
    readonly name: string;
    readonly type: AttributeType;
    readonly domain: AttributeDomain;
}

/** A leitura de um atributo por um nó: o nome e o domínio em que é lido. */
export interface AttributeRead {
    readonly name: string;
    readonly domain: AttributeDomain;
}

/**
 * Nomes reservados: a posição, a normal e a coordenada de textura moram no vértice que o desenho já usa (e na posição,
 * rotação e escala da cópia) — lidos e escritos como atributos, mas fora do registro gerado.
 */
export const RESERVED_ATTRIBUTES: readonly string[] = Object.freeze([
    'position',
    'normal',
    'uv',
    'rotation',
    'scale',
]);

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

const FIELD: Readonly<Record<AttributeType, FieldType>> = Object.freeze({
    f32: FieldType.f32,
    vec3f: FieldType.vec3f,
    color: FieldType.vec3f,
    i32: FieldType.i32,
    bool: FieldType.u32,
});

/** O tipo WGSL com que um atributo de tipo `type` é guardado. */
export function attributeFieldType(type: AttributeType): FieldType {
    return FIELD[type];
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

const STRUCT_NAME: Readonly<Record<AttributeDomain, string>> = Object.freeze({
    point: 'PointAttributes',
    face: 'FaceAttributes',
    instance: 'InstanceAttributes',
    cell: 'CellAttributes',
});

/** Registros gerados, por nome: dois grafos com os mesmos atributos num domínio usam o mesmo registro. */
const schemas = new Map<string, StructSchema>();

/**
 * O layout dos atributos de um grafo (imutável): por domínio, os atributos em ordem de nome. A ordem não depende de
 * como o grafo foi escrito: o mesmo conjunto de atributos dá sempre o mesmo registro.
 */
export class AttributeLayout {
    /** O layout sem atributos. */
    static readonly empty = new AttributeLayout(new Map());

    private readonly byDomain: ReadonlyMap<AttributeDomain, readonly AttributeSpec[]>;

    private constructor(byDomain: ReadonlyMap<AttributeDomain, readonly AttributeSpec[]>) {
        this.byDomain = byDomain;
    }

    /**
     * O layout com os atributos `specs` (a união: o mesmo atributo declarado duas vezes conta uma).
     *
     * @throws NodeGraphError (`type-mismatch`) se o mesmo nome aparece no mesmo domínio com tipos diferentes;
     * (`node-signature`) se um nome não é identificador WGSL ou é reservado.
     */
    static of(specs: Iterable<AttributeSpec>): AttributeLayout {
        const merged = new Map<AttributeDomain, Map<string, AttributeSpec>>();
        for (const spec of specs) {
            if (!IDENT.test(spec.name))
                throw new NodeGraphError(
                    'node-signature',
                    `atributo '${spec.name}': o nome não é identificador WGSL`,
                    [spec.name],
                );
            if (RESERVED_ATTRIBUTES.includes(spec.name))
                throw new NodeGraphError(
                    'node-signature',
                    `atributo '${spec.name}': nome reservado (${RESERVED_ATTRIBUTES.join(', ')})`,
                    [spec.name],
                );
            let domain = merged.get(spec.domain);
            if (domain === undefined) merged.set(spec.domain, (domain = new Map()));
            const known = domain.get(spec.name);
            if (known !== undefined && known.type !== spec.type)
                throw new NodeGraphError(
                    'type-mismatch',
                    `atributo '${spec.name}' (${spec.domain}): guardado como ${known.type} e como ${spec.type}`,
                    [spec.name],
                );
            domain.set(spec.name, Object.freeze({ ...spec }));
        }
        const out = new Map<AttributeDomain, readonly AttributeSpec[]>();
        for (const [domain, list] of merged)
            out.set(
                domain,
                Object.freeze([...list.values()].sort((a, b) => (a.name < b.name ? -1 : 1))),
            );
        return out.size === 0 ? AttributeLayout.empty : new AttributeLayout(out);
    }

    /** A união deste layout com `other`. */
    union(other: AttributeLayout): AttributeLayout {
        return AttributeLayout.of([...this.all(), ...other.all()]);
    }

    /** Os atributos do domínio, em ordem de nome. */
    domain(domain: AttributeDomain): readonly AttributeSpec[] {
        return this.byDomain.get(domain) ?? [];
    }

    /** O atributo `name` do domínio, ou `undefined`. */
    get(name: string, domain: AttributeDomain): AttributeSpec | undefined {
        return this.domain(domain).find((a) => a.name === name);
    }

    /** Todos os atributos, domínio a domínio. */
    all(): readonly AttributeSpec[] {
        return ATTRIBUTE_DOMAINS.flatMap((d) => this.domain(d));
    }

    /** Nenhum atributo em nenhum domínio. */
    get isEmpty(): boolean {
        return this.byDomain.size === 0;
    }

    /**
     * O registro gerado do domínio (um campo por atributo, em ordem de nome), ou `undefined` sem atributos nele. O nome
     * leva o resumo dos campos: layouts iguais dão o mesmo registro.
     */
    schema(domain: AttributeDomain): StructSchema | undefined {
        const list = this.domain(domain);
        if (list.length === 0) return undefined;
        const signature = list.map((a) => `${a.name}:${FIELD[a.type]}`).join(',');
        const name = `${STRUCT_NAME[domain]}_${fnv(signature)}`;
        let schema = schemas.get(name);
        if (schema === undefined) {
            const fields: Record<string, FieldType> = {};
            for (const a of list) fields[a.name] = FIELD[a.type];
            schema = new StructSchema(name, fields);
            schemas.set(name, schema);
        }
        return schema;
    }
}

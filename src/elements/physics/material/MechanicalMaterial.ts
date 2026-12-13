import { Entity } from '../../../scene/contracts/Entity';
import { ResourceState } from '../../../scene/contracts/ResourceState';
import type { Resource } from '../../../scene/contracts/Resource';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import type { World } from '../../../scene/world/World';
import { MATERIAL_COMBINE, MechanicalMaterialSchema, type MaterialCombine } from './schemas';

/** As propriedades de um material mecânico, em unidades físicas (SI; ângulos em graus). */
export interface MechanicalMaterialOptions {
    /** Densidade em kg/m³ (padrão 1000, água). */
    readonly density?: number;
    /** Módulo de Young em Pa (padrão 5e4). */
    readonly youngModulus?: number;
    /** Coeficiente de Poisson, em (−1, 0,5) (padrão 0,3). */
    readonly poissonRatio?: number;
    /** Atrito no contato: o estático e o dinâmico com o mesmo valor (padrão 0,5). */
    readonly friction?: number;
    /** Atrito estático (padrão: `friction`). Não pode ser menor que o dinâmico. */
    readonly staticFriction?: number;
    /** Atrito dinâmico (padrão: `friction`). */
    readonly dynamicFriction?: number;
    /** Restituição no contato, em [0, 1] (padrão 0,2). */
    readonly restitution?: number;
    /** Resistência ao rolamento em metros (padrão 0). */
    readonly rollingResistance?: number;
    /** Amortecimento linear em 1/s (padrão 0,05). */
    readonly linearDamping?: number;
    /** Amortecimento angular em 1/s (padrão 0,05). */
    readonly angularDamping?: number;
    /** Viscosidade dinâmica em Pa·s (padrão 0,01). */
    readonly viscosity?: number;
    /** Tensão superficial em N/m (padrão 0, desligada; água: 0,072). */
    readonly surfaceTension?: number;
    /** Ângulo de contato com os sólidos, em graus, em [0, 180] (padrão 90: nem molha nem repele). */
    readonly contactAngle?: number;
    /** Tensão de escoamento em Pa (padrão: não escoa). */
    readonly yieldStress?: number;
    /** Módulo de endurecimento em Pa (padrão 0). */
    readonly hardening?: number;
    /** Tensão de ruptura em Pa (padrão: não rompe). */
    readonly fractureStress?: number;
    /** Ângulo de atrito interno dos granulares, em graus, em [0, 90) (padrão 0). */
    readonly frictionAngle?: number;
    /** Coesão dos granulares em Pa (padrão 0). */
    readonly cohesion?: number;
    /** Como o atrito deste material se combina com o do outro no contato (padrão `'geometric'`). */
    readonly frictionCombine?: MaterialCombine;
    /** Como a restituição se combina com a do outro no contato (padrão `'max'`). */
    readonly restitutionCombine?: MaterialCombine;
}

/** Uma propriedade declarável do material (as de `MechanicalMaterialOptions`; `friction` conta como o atrito dinâmico). */
export type DeclaredProperty = Exclude<
    keyof MechanicalMaterialOptions,
    'friction' | 'frictionCombine' | 'restitutionCombine'
>;

/** As propriedades que as opções declaram. */
function declaredOf(o: MechanicalMaterialOptions): Set<DeclaredProperty> {
    const out = new Set<DeclaredProperty>();
    for (const [key, value] of Object.entries(o)) {
        if (value === undefined || key === 'frictionCombine' || key === 'restitutionCombine')
            continue;
        // `friction` é o coeficiente único (o dinâmico; o estático o segue por padrão): o solver de um coeficiente só o
        // lê. O atrito estático conta quando declarado à parte.
        if (key === 'friction') out.add('dynamicFriction');
        else out.add(key as DeclaredProperty);
    }
    return out;
}

/** Dado de um `MechanicalMaterial` (o layout de `MechanicalMaterial.schema`). */
export interface MechanicalMaterialData {
    density: number;
    young_modulus: number;
    poisson_ratio: number;
    lame_mu: number;
    lame_lambda: number;
    static_friction: number;
    dynamic_friction: number;
    restitution: number;
    rolling_resistance: number;
    linear_damping: number;
    angular_damping: number;
    viscosity: number;
    surface_tension: number;
    contact_angle: number;
    yield_stress: number;
    hardening: number;
    fracture_stress: number;
    friction_angle: number;
    cohesion: number;
    friction_combine: number;
    restitution_combine: number;
}

const RADIANS = Math.PI / 180;

function check(name: string, value: number, ok: boolean, domain: string): number {
    if (!ok || !Number.isFinite(value)) {
        throw new RangeError(
            `MechanicalMaterial: ${name} fora do domínio físico (${domain}; recebeu ${value}).`,
        );
    }
    return value;
}

/** Os parâmetros de Lamé (μ, λ) do módulo de Young `young` e do coeficiente de Poisson `poisson`. */
export function lameOf(young: number, poisson: number): readonly [mu: number, lambda: number] {
    return [young / (2 * (1 + poisson)), (young * poisson) / ((1 + poisson) * (1 - 2 * poisson))];
}

/** O valor combinado de uma propriedade dos dois materiais de um contato pela regra `rule` (a de `material_combine`). */
export function combineMaterial(rule: MaterialCombine, a: number, b: number): number {
    switch (rule) {
        case 'average':
            return (a + b) / 2;
        case 'geometric':
            return Math.sqrt(a * b);
        case 'min':
            return Math.min(a, b);
        case 'max':
            return Math.max(a, b);
        case 'multiply':
            return a * b;
    }
}

/**
 * As regras de combinação do atrito e da restituição do material (spec 045, R4) num número: (o código do atrito + 1) +
 * 8 × (o da restituição + 1), `MATERIAL_COMBINE`; o zero de cada parte (o registro cru) vale a regra padrão — a média
 * geométrica no atrito, o maior na restituição (`rb_build_lcp.wgsl`). Sem material, as padrão.
 */
export function combineRules(material: MechanicalMaterial | undefined): number {
    const o = material?.options();
    return (
        MATERIAL_COMBINE[o?.frictionCombine ?? 'geometric']
        + 1
        + 8 * (MATERIAL_COMBINE[o?.restitutionCombine ?? 'max'] + 1)
    );
}

/** A ordem das regras quando os dois materiais de um contato declaram regras diferentes: vale a de maior código. */
function ruleOf(code: number): MaterialCombine {
    const name = (Object.keys(MATERIAL_COMBINE) as MaterialCombine[]).find(
        (k) => MATERIAL_COMBINE[k] === code,
    );
    if (name === undefined) throw new RangeError(`MechanicalMaterial: regra ${code} desconhecida.`);
    return name;
}

/**
 * MechanicalMaterial — o material mecânico de um corpo (Camada 3, spec 045, R2): do que o corpo é feito para a
 * simulação, em unidades físicas. Separado do material da aparência (o grafo) e do domínio numérico das partículas
 * (`ParticlePhysics`: espaçamento, caixa, velocidade do som). O corpo aponta para um material (`material` nas opções
 * do corpo); o corpo sem material usa o padrão (`MechanicalMaterial.defaults`). Um material serve a quantos corpos se
 * queira, de qualquer solver; cada solver lê as propriedades que a sua conta usa.
 *
 * Os valores são conferidos na criação: fora do domínio físico (Poisson ≥ 0,5, densidade ≤ 0, atrito negativo…) é erro.
 *
 * No contato, o atrito e a restituição do par saem dos dois materiais pela regra de combinação (`frictionCombine`,
 * `restitutionCombine`); com regras diferentes nos dois, vale a de maior código em `MATERIAL_COMBINE`.
 *
 * ```ts
 * const borracha = new MechanicalMaterial({ density: 1100, youngModulus: 5e6, poissonRatio: 0.48, restitution: 0.8 });
 * app.world.insert(borracha);
 * ```
 */
export class MechanicalMaterial extends Entity<MechanicalMaterialData> implements Resource {
    /** O registro de GPU (um por material, em pool). */
    static readonly schema = MechanicalMaterialSchema;

    /** Água a 20 °C: 998 kg/m³, 1,0 mPa·s, 0,072 N/m. */
    static readonly WATER: MechanicalMaterialOptions = {
        density: 998,
        viscosity: 1.0e-3,
        surfaceTension: 0.072,
        restitution: 0,
    };

    /** Óleo vegetal: 920 kg/m³, 60 mPa·s, 0,032 N/m. */
    static readonly OIL: MechanicalMaterialOptions = {
        density: 920,
        viscosity: 0.06,
        surfaceTension: 0.032,
        restitution: 0,
    };

    /** Borracha natural: 1100 kg/m³, E = 5 MPa, ν = 0,48, atrito alto e bastante restituição. */
    static readonly RUBBER: MechanicalMaterialOptions = {
        density: 1100,
        youngModulus: 5e6,
        poissonRatio: 0.48,
        friction: 0.9,
        restitution: 0.8,
    };

    /** Aço: 7850 kg/m³, E = 200 GPa, ν = 0,3, escoamento a 250 MPa. */
    static readonly STEEL: MechanicalMaterialOptions = {
        density: 7850,
        youngModulus: 2e11,
        poissonRatio: 0.3,
        friction: 0.6,
        restitution: 0.6,
        yieldStress: 2.5e8,
    };

    /** Madeira (pinho): 500 kg/m³, E = 10 GPa, ν = 0,35. */
    static readonly WOOD: MechanicalMaterialOptions = {
        density: 500,
        youngModulus: 1e10,
        poissonRatio: 0.35,
        friction: 0.5,
        restitution: 0.4,
    };

    /** Areia seca: 1600 kg/m³, ângulo de atrito interno de 33°, sem coesão. */
    static readonly SAND: MechanicalMaterialOptions = {
        density: 1600,
        youngModulus: 3.5e7,
        poissonRatio: 0.3,
        friction: 0.6,
        restitution: 0,
        frictionAngle: 33,
    };

    /**
     * O material do corpo que não declara um: densidade da água, E = 50 kPa, ν = 0,3, atrito 0,5, restituição 0,2,
     * amortecimento de 0,05/s, viscosidade 0,01 Pa·s, sem tensão superficial, sem escoamento nem ruptura.
     */
    static readonly defaults = new MechanicalMaterial();

    /**
     * O material padrão da cena `world`: o que `defaultMaterialByEvent` mantém nela, ou os valores documentados
     * (`MechanicalMaterial.defaults`) na cena sem ele.
     */
    static of(world: World): MechanicalMaterial {
        for (const id of world.queryBySchemaName(MechanicalMaterial.schema.name))
            for (const r of world.resourcesOf(id))
                if (r instanceof MechanicalMaterial && r.sceneDefault) return r;
        return MechanicalMaterial.defaults;
    }

    state: ResourceState = ResourceState.Uninitialized;

    /** Este é o material padrão da cena (o dos corpos que não declaram um; `defaultMaterialByEvent`). */
    readonly sceneDefault: boolean;

    /**
     * As propriedades que o autor declarou (spec 045, T058): as demais vêm do padrão e não contam na conferência do
     * solver (`material/support.ts`). `friction` declara o coeficiente único (o dinâmico; o estático o segue); as regras
     * de combinação não são propriedades conferidas.
     */
    get declared(): ReadonlySet<DeclaredProperty> {
        return this.declaredSet;
    }

    private declaredSet: Set<DeclaredProperty>;

    constructor(
        options: MechanicalMaterialOptions = {},
        role: { readonly sceneDefault?: boolean } = {},
    ) {
        super();
        this.sceneDefault = role.sceneDefault === true;
        this.data = MechanicalMaterial.dataOf(options);
        this.declaredSet = declaredOf(options);
    }

    /** O dado de GPU das opções, conferidas contra o domínio físico. */
    private static dataOf(o: MechanicalMaterialOptions): MechanicalMaterialData {
        const density = check('density', o.density ?? 1000, (o.density ?? 1000) > 0, '> 0');
        const young = o.youngModulus ?? 5e4;
        check('youngModulus', young, young > 0, '> 0');
        const poisson = o.poissonRatio ?? 0.3;
        check('poissonRatio', poisson, poisson > -1 && poisson < 0.5, 'em (−1, 0,5)');
        const friction = o.friction ?? 0.5;
        check('friction', friction, friction >= 0, '≥ 0');
        const dynamicFriction = o.dynamicFriction ?? friction;
        check('dynamicFriction', dynamicFriction, dynamicFriction >= 0, '≥ 0');
        const staticFriction = o.staticFriction ?? Math.max(friction, dynamicFriction);
        check(
            'staticFriction',
            staticFriction,
            staticFriction >= dynamicFriction,
            '≥ o atrito dinâmico',
        );
        const restitution = o.restitution ?? 0.2;
        check('restitution', restitution, restitution >= 0 && restitution <= 1, 'em [0, 1]');
        const positive = (name: keyof MechanicalMaterialOptions, fallback: number): number => {
            const v = (o[name] as number | undefined) ?? fallback;
            return check(name, v, v >= 0, '≥ 0');
        };
        const contactAngle = o.contactAngle ?? 90;
        check(
            'contactAngle',
            contactAngle,
            contactAngle >= 0 && contactAngle <= 180,
            'em [0, 180]',
        );
        const frictionAngle = o.frictionAngle ?? 0;
        check(
            'frictionAngle',
            frictionAngle,
            frictionAngle >= 0 && frictionAngle < 90,
            'em [0, 90)',
        );
        const [mu, lambda] = lameOf(young, poisson);
        return {
            density,
            young_modulus: young,
            poisson_ratio: poisson,
            lame_mu: mu,
            lame_lambda: lambda,
            static_friction: staticFriction,
            dynamic_friction: dynamicFriction,
            restitution,
            rolling_resistance: positive('rollingResistance', 0),
            linear_damping: positive('linearDamping', 0.05),
            angular_damping: positive('angularDamping', 0.05),
            viscosity: positive('viscosity', 0.01),
            surface_tension: positive('surfaceTension', 0),
            contact_angle: contactAngle * RADIANS,
            yield_stress: positive('yieldStress', 0),
            hardening: positive('hardening', 0),
            fracture_stress: positive('fractureStress', 0),
            friction_angle: frictionAngle * RADIANS,
            cohesion: positive('cohesion', 0),
            friction_combine: MATERIAL_COMBINE[o.frictionCombine ?? 'geometric'],
            restitution_combine: MATERIAL_COMBINE[o.restitutionCombine ?? 'max'],
        };
    }

    /** Troca as propriedades dadas (as demais ficam), com a mesma conferência da criação. */
    set(options: MechanicalMaterialOptions): void {
        this.data = MechanicalMaterial.dataOf({ ...this.options(), ...options });
        for (const p of declaredOf(options)) this.declaredSet.add(p);
    }

    /** As propriedades em unidades de autoria (ângulos em graus). */
    options(): Required<Omit<MechanicalMaterialOptions, 'friction'>> {
        const d = this.rawData;
        return {
            density: d.density,
            youngModulus: d.young_modulus,
            poissonRatio: d.poisson_ratio,
            staticFriction: d.static_friction,
            dynamicFriction: d.dynamic_friction,
            restitution: d.restitution,
            rollingResistance: d.rolling_resistance,
            linearDamping: d.linear_damping,
            angularDamping: d.angular_damping,
            viscosity: d.viscosity,
            surfaceTension: d.surface_tension,
            contactAngle: d.contact_angle / RADIANS,
            yieldStress: d.yield_stress,
            hardening: d.hardening,
            fractureStress: d.fracture_stress,
            frictionAngle: d.friction_angle / RADIANS,
            cohesion: d.cohesion,
            frictionCombine: ruleOf(d.friction_combine),
            restitutionCombine: ruleOf(d.restitution_combine),
        };
    }

    /** Densidade (kg/m³). */
    get density(): number {
        return this.rawData.density;
    }

    /**
     * O atrito dinâmico e a restituição do contato deste material com `other`, pela regra de combinação (a de maior
     * código entre as dos dois).
     */
    contactWith(other: MechanicalMaterial): {
        readonly friction: number;
        readonly restitution: number;
    } {
        const a = this.rawData;
        const b = other.rawData;
        return {
            friction: combineMaterial(
                ruleOf(Math.max(a.friction_combine, b.friction_combine)),
                a.dynamic_friction,
                b.dynamic_friction,
            ),
            restitution: combineMaterial(
                ruleOf(Math.max(a.restitution_combine, b.restitution_combine)),
                a.restitution,
                b.restitution,
            ),
        };
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [
            {
                id: 'material',
                role: 'storage-ro',
                schema: MechanicalMaterial.schema,
                storage: 'pool',
            },
        ];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}

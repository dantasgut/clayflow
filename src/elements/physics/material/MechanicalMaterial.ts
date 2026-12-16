import { Entity } from '../../../scene/contracts/Entity';
import { ResourceState } from '../../../scene/contracts/ResourceState';
import type { Resource } from '../../../scene/contracts/Resource';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import type { World } from '../../../scene/world/World';
import {
    MATERIAL_COMBINE,
    MechanicalMaterialSchema,
    MPM_LAW,
    type MaterialCombine,
} from './schemas';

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
    /** Coesão dos granulares em Pa (padrão 0). Pede o ângulo de atrito interno (o vértice do cone é c·cot φ). */
    readonly cohesion?: number;
    /**
     * A compressão crítica da neve, θc (Stomakhin et al. 2013; adimensional, em (0, 1)): os valores singulares do
     * gradiente elástico não descem de 1 − θc. Declarar `criticalCompression` ou `criticalStretch` escolhe a lei da neve.
     */
    readonly criticalCompression?: number;
    /** O alongamento crítico da neve, θs (adimensional, > 0): os valores singulares não passam de 1 + θs. */
    readonly criticalStretch?: number;
    /** O expoente de endurecimento da neve, ξ (adimensional, ≥ 0; padrão 10): μ e λ crescem por e^{ξ(1 − Jp)}. */
    readonly hardeningExponent?: number;
    /**
     * A permeância do tecido ao fluido (m/(Pa·s), ≥ 0; padrão 0, impermeável; C21): o fluido atravessa o pano com a
     * velocidade k Δp (Darcy, a permeabilidade sobre a viscosidade e a espessura), Δp a pressão do fluido encostado. Vale
     * nos corpos moles; o algodão de malha aberta passa a água a ~10⁻⁴, a lona a ~10⁻⁸.
     */
    readonly permeability?: number;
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
    critical_compression: number;
    critical_stretch: number;
    hardening_exponent: number;
    permeability: number;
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
 * A lei do sólido do MPM e os parâmetros dela (spec 045, T081; `MPMMaterialRow`), do material: a neve quando declara os
 * limites críticos (θc, θs, ξ); von Mises quando declara o escoamento (σy, H); Drucker-Prager quando declara o ângulo
 * de atrito interno; senão a elástica. O material aceita uma lei só (a conferência da criação).
 *
 * O cone de Drucker-Prager é o retorno de Klár et al. (2016) — |ε̂| + (3λ + 2μ)/(2μ)·α·tr ε ≤ 0, em Hencky —, casado
 * com Mohr-Coulomb em deformação plana: √(J₂) + B·I₁ ≤ c' com B = tan φ / √(9 + 12 tan² φ), e α = √2·B. Klár usa o
 * cone externo (o da compressão triaxial, B = 2 sen φ / (√3 (3 − sen φ))), que no talude resiste mais que φ (25° vira
 * cerca de 37°); casado em deformação plana, o talude infinito fica parado até φ e o ângulo de repouso é o declarado.
 * A tensão média de tração no vértice do cone é c·cot φ.
 */
export function mpmLawOf(m: MechanicalMaterialData): {
    law: number;
    plastic_a: number;
    plastic_b: number;
    plastic_c: number;
} {
    if (m.critical_compression > 0 || m.critical_stretch > 0)
        return {
            law: MPM_LAW.snow,
            plastic_a: m.critical_compression,
            plastic_b: m.critical_stretch,
            plastic_c: m.hardening_exponent,
        };
    if (m.yield_stress > 0)
        return {
            law: MPM_LAW.vonMises,
            plastic_a: m.yield_stress,
            plastic_b: m.hardening,
            plastic_c: 0,
        };
    if (m.friction_angle > 0) {
        const tan = Math.tan(m.friction_angle);
        return {
            law: MPM_LAW.druckerPrager,
            plastic_a: (Math.SQRT2 * tan) / Math.sqrt(9 + 12 * tan * tan),
            plastic_b: m.cohesion / tan,
            plastic_c: 0,
        };
    }
    return { law: MPM_LAW.elastic, plastic_a: 0, plastic_b: 0, plastic_c: 0 };
}

/**
 * A deformação de ruptura das ligações de um corpo do material (spec 045, T089): a tensão de ruptura sobre o módulo de
 * Young (a ligação rompe esticada além dela); 0 quando o material não rompe ou o corpo não tem material.
 */
export function breakStrainOf(material: MechanicalMaterial | undefined): number {
    const m = material?.data;
    return m === undefined || !(m.fracture_stress > 0) ? 0 : m.fracture_stress / m.young_modulus;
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

    /**
     * Neve compactada (Stomakhin et al. 2013): 400 kg/m³, E = 140 kPa, ν = 0,2, θc = 2,5 %, θs = 0,75 %, ξ = 10.
     */
    static readonly SNOW: MechanicalMaterialOptions = {
        density: 400,
        youngModulus: 1.4e5,
        poissonRatio: 0.2,
        friction: 0.3,
        criticalCompression: 2.5e-2,
        criticalStretch: 7.5e-3,
        hardeningExponent: 10,
    };

    /**
     * Areia seca (Klár et al. 2016): 2200 kg/m³, E = 354 kPa, ν = 0,3, ângulo de atrito interno de 35°, sem coesão — a
     * rigidez do grão solto da simulação (a da areia compactada, dezenas de MPa, pede passos cem vezes menores). Sem
     * restituição declarada: o grão do MPM não quica (a restituição não se aplica à grade).
     */
    static readonly SAND: MechanicalMaterialOptions = {
        density: 2200,
        youngModulus: 3.537e5,
        poissonRatio: 0.3,
        friction: 0.6,
        frictionAngle: 35,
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
        const criticalCompression = o.criticalCompression ?? 0;
        check(
            'criticalCompression',
            criticalCompression,
            criticalCompression >= 0 && criticalCompression < 1,
            'em [0, 1)',
        );
        const declaredStretch = positive('criticalStretch', 0);
        const snow = criticalCompression > 0 || declaredStretch > 0;
        // A neve com um só limite declarado: o outro é o de Stomakhin et al. (2013).
        const compression = snow && criticalCompression === 0 ? 2.5e-2 : criticalCompression;
        const criticalStretch = snow && declaredStretch === 0 ? 7.5e-3 : declaredStretch;
        const yieldStress = positive('yieldStress', 0);
        const cohesion = positive('cohesion', 0);
        const laws = [snow, yieldStress > 0, frictionAngle > 0].filter(Boolean).length;
        if (laws > 1)
            throw new RangeError(
                'MechanicalMaterial: uma lei de plasticidade por material — a neve (criticalCompression, criticalStretch), o escoamento (yieldStress) ou o granular (frictionAngle).',
            );
        if (cohesion > 0 && frictionAngle === 0)
            throw new RangeError(
                'MechanicalMaterial: a coesão pede o ângulo de atrito interno (frictionAngle > 0): o vértice do cone de Drucker-Prager é c·cot φ.',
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
            yield_stress: yieldStress,
            hardening: positive('hardening', 0),
            fracture_stress: positive('fractureStress', 0),
            friction_angle: frictionAngle * RADIANS,
            cohesion,
            friction_combine: MATERIAL_COMBINE[o.frictionCombine ?? 'geometric'],
            restitution_combine: MATERIAL_COMBINE[o.restitutionCombine ?? 'max'],
            critical_compression: compression,
            critical_stretch: criticalStretch,
            hardening_exponent: positive('hardeningExponent', 10),
            permeability: check(
                'permeability',
                o.permeability ?? 0,
                (o.permeability ?? 0) >= 0,
                '≥ 0',
            ),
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
            criticalCompression: d.critical_compression,
            criticalStretch: d.critical_stretch,
            hardeningExponent: d.hardening_exponent,
            permeability: d.permeability,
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

import { Entity } from '../../scene/contracts/Entity';
import { ResourceState } from '../../scene/contracts/ResourceState';
import type { Resource } from '../../scene/contracts/Resource';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import type { StructSchema } from '../../scene/descriptors/StructSchema';
import type { WgslModule } from '../../scene/shaders/WgslModule';
import type { Geometry } from '../geometry/Geometry';

/**
 * O desenho de um material num corpo de partículas (spec 047, fase C): o que o estágio que desenha os corpos precisa
 * saber do material, sem conhecer o tipo dele.
 */
export interface ParticleDraw {
    /** Nome do desenho (entra no id dos pipelines do corpo). */
    readonly name: string;
    /** O pool do material (o slot dele vai aos parâmetros do desenho e ao recorte). */
    readonly schema: StructSchema;
    /**
     * O shader do desenho (`vs_main`, `fs_main`, `fs_motion`) para o módulo do desenho do layout dos atributos do corpo
     * (`ParticleAttributeLayout.look`: a cor, o raio e o giro de cada partícula).
     */
    shader(look: WgslModule): WgslModule;
    /**
     * O tamanho do material para o recorte: `particle_material_radius(slot)` (o raio ou a meia-altura, que o atributo
     * `size` da partícula substitui) e `particle_material_extent(slot)` (por quanto multiplicá-lo para cobrir o que é
     * desenhado).
     */
    readonly bounds: WgslModule;
    /** O fechamento vem do ponto `material_eval`: a função `material` da entidade (um grafo) entra no shader. */
    readonly materialFunction: boolean;
    /**
     * O desenho mistura com o que está atrás pela opacidade (spec 047, T038): depois dos opacos, sem escrever
     * profundidade nem movimento, com as partículas de trás para a frente.
     */
    readonly transparent: boolean;
    /**
     * A malha desenhada em cada partícula (spec 047, T040): o desenho é indexado, com os buffers de vértice e de
     * índice dela, uma instância por partícula. Sem ela, um quadrado por partícula (o sprite, o cartão).
     */
    readonly geometry?: Geometry;
    /**
     * O rastro (spec 047, T041): o desenho lê o histórico de posições de cada partícula (`points` pontos, um a cada
     * `interval()` segundos de tempo simulado), que o estágio guarda de um quadro ao outro, e desenha `points − 1`
     * trechos de fita por partícula.
     */
    readonly trail?: { readonly points: number; readonly interval: () => number };
}

/** A esfera de uma partícula para a sombra e para os raios (`Material.particleOccluder`). */
export interface ParticleOccluder {
    /** Raio, em unidades de mundo. */
    readonly radius: number;
    /** Cor RGBA linear. */
    readonly color: readonly number[];
    /**
     * Os tipos de ponto de uma nuvem cujo desenho muda pelo tipo (o tipo no `uv.x` do vértice — 0, 1 ou 2 — e a fração
     * de vida no `uv.y`; as partículas secundárias de um fluido): a esfera de cada tipo. Com eles, `radius` é o maior.
     */
    readonly kinds?: readonly ParticleOccluderKind[];
}

/** A esfera de um tipo de ponto (`ParticleOccluder.kinds`). */
export interface ParticleOccluderKind {
    /** Raio, em unidades de mundo. */
    readonly radius: number;
    /** A fração do disco que o desenho do tipo cobre (1: o disco cheio; o anel e o pontilhado cobrem menos). */
    readonly coverage: number;
    /** A cobertura cai com a fração de vida do ponto (o tipo que se dissolve)? */
    readonly fades: boolean;
}

/** A luz que cada partícula emite (`Material.particleEmitter`; spec 047, US4). */
export interface ParticleEmitter {
    /** A intensidade: a radiância emitida é ela vezes a cor (a do material × a da partícula) ou vezes o corpo negro. */
    readonly intensity: number;
    /**
     * De onde vem a cor: a cor da partícula (`'color'`) ou o corpo negro à temperatura dela (`'temperature'`: o
     * atributo `temperature`, em kelvin — a radiância relativa à do verde a 1500 K).
     */
    readonly from: 'color' | 'temperature';
}

/**
 * Base dos materiais de render; `TData` tipa o `data` (ver `Entity`). O material decide como a geometria é desenhada
 * (spec 008): a `topology` do seu descritor de pipeline (triângulos, linhas ou pontos) e se projeta sombra.
 */
export abstract class Material<TData extends object = Record<string, unknown>>
    extends Entity<TData>
    implements Resource
{
    state: ResourceState = ResourceState.Uninitialized;
    private castsShadowOverride: boolean | undefined = undefined;
    private twoSided = false;

    abstract getDescriptors(): readonly GPUDescriptor[];
    abstract getPipelineDescriptors(): readonly PipelineDescriptor[];

    /** Topologia do desenho: a do descritor de pipeline do material (padrão `'triangle-list'`). */
    get topology(): GPUPrimitiveTopology {
        return this.getPipelineDescriptors()[0]?.topology ?? 'triangle-list';
    }

    /**
     * Família de desenho (spec 031): o estágio que desenha as entidades com este material escolhe por ela (`surface`,
     * `points`, `wire`, `fluid-surface`…), sem conhecer outros tipos. Padrão: a do descritor de pipeline do material.
     */
    get family(): string | undefined {
        return this.getPipelineDescriptors()[0]?.family;
    }

    /**
     * O material desenha corpos de partículas (sprites, superfície de água)? Um corpo de partículas com material que
     * não desenha corpos fica fora do desenho, com aviso. Padrão: não.
     */
    get drawsParticles(): boolean {
        return false;
    }

    /**
     * Como este material desenha um corpo de partículas pelo estágio dos corpos (sprites, cartões); `undefined`: não
     * é desenhado por ele (outro estágio o desenha, ou nenhum).
     */
    get particleDraw(): ParticleDraw | undefined {
        return undefined;
    }

    /**
     * A esfera que representa cada partícula de um corpo com este material para a sombra e para os raios (spec 047,
     * T042): o raio em unidades de mundo e a cor (o albedo nos acertos dos raios). As páginas de sombra e a estrutura
     * de raios não desenham o cartão, a malha ou a fita de cada partícula: usam a esfera. `undefined`: o corpo não entra
     * nelas (o material não desenha partículas, ou é transparente).
     */
    get particleOccluder(): ParticleOccluder | undefined {
        return undefined;
    }

    /**
     * A luz que cada partícula de um corpo com este material emite (spec 047, US4): a esfera dela entra no transporte
     * de luz da cena como emissor — ilumina as superfícies em volta, sem uma luz declarada por partícula. `undefined`:
     * não emite.
     */
    get particleEmitter(): ParticleEmitter | undefined {
        return undefined;
    }

    /**
     * Projeta sombra? Padrão: os triângulos e os sprites (spec 042, FR-003b: tudo o que tapa luz a tapa); as linhas
     * não. Vale para todo método de sombra — as páginas do mapa de sombra e os raios de sombra —: o material que não
     * projeta continua visível aos raios de reflexo e de refração. Atribuir antes de inserir na cena: a escolha entra
     * nos grupos de desenho e na instância da estrutura de raios na inserção.
     */
    get castsShadow(): boolean {
        return (
            this.castsShadowOverride
            ?? (this.topology === 'triangle-list' || this.topology === 'point-list')
        );
    }

    /** Define se o material projeta sombra (vale sobre o padrão da topologia). */
    set castsShadow(value: boolean) {
        this.castsShadowOverride = value;
    }

    /**
     * Superfície de dois lados (tecido, folhas, paredes de espessura zero; spec 034, T061a): as faces de trás são
     * desenhadas (com a normal voltada para quem vê) e projetam sombra. Padrão: um lado só (as de trás descartadas).
     * Atribuir antes de inserir na cena: a escolha entra nos pipelines e nos grupos de desenho na inserção.
     */
    get doubleSided(): boolean {
        return this.twoSided;
    }

    /** Define se o material é de dois lados. */
    set doubleSided(value: boolean) {
        this.twoSided = value;
    }
}

import { Entity } from '../../scene/contracts/Entity';
import { ResourceState } from '../../scene/contracts/ResourceState';
import type { Resource } from '../../scene/contracts/Resource';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';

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

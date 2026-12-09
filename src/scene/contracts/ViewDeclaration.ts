import type { Resource } from './Resource';

/**
 * O que um Resource declara para ser uma vista do quadro (spec 044, US6): uma câmera desenhada num alvo. A Camada 2
 * mantém, para cada vista que não é a principal, uma cópia dos descritores marcados `scope: 'view'` de cada Resource
 * (com a série própria e o tamanho do alvo da vista) e uma instância dos estágios registrados `perView`; a principal
 * usa os objetos de sempre.
 */
export interface ViewDeclaration {
    /** O nome da vista (único na cena): a chave das cópias e o sufixo dos estágios no grafo (`nome@vista`). */
    readonly key: string;
    /** A vista principal: a do canvas, criada pelo motor. Não tem cópias nem instâncias próprias. */
    readonly main: boolean;
    /** O tamanho (texels) do alvo da vista: o que vale, nas cópias dela, onde o descritor pede o do canvas. */
    size(): { readonly width: number; readonly height: number };
    /**
     * Onde a vista é apresentada: a textura de cor de um Resource (o `OffscreenRenderTarget`). Os estágios dela que
     * desenham "no canvas" desenham ali. Ausente na principal (o canvas).
     */
    readonly target?: { readonly resource: Resource; readonly descId: string };
    /**
     * Os Resources únicos da vista, pelo nome do schema: onde um estágio ou um fornecedor pede "o primeiro Resource do
     * schema" (a câmera da cena), os estágios da vista recebem o dela.
     */
    readonly singletons?: ReadonlyMap<string, Resource>;
}

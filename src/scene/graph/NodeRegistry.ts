import type { NodeDefinition } from './NodeDefinition';
import type { SetNodeDefinition } from './SetNode';

/** Definição registrável: nó de ponto ou de conjunto. */
export type AnyNodeDefinition = NodeDefinition | SetNodeDefinition;
import { NodeGraphError } from './NodeGraphError';

/** A função de uma família de nós: do resto do nome (depois do prefixo) à definição. */
export type NodeFamily = (rest: string) => AnyNodeDefinition | undefined;

/**
 * Registro de definições de nós por nome (spec 031): o que a serialização usa para reconstruir um grafo (`fromJSON`) e o
 * que uma biblioteca de nós publica. Um nome, uma definição.
 */
export class NodeRegistry {
    readonly #byName = new Map<string, AnyNodeDefinition>();
    readonly #families: { prefix: string; resolve: NodeFamily }[] = [];

    constructor(definitions: readonly AnyNodeDefinition[] = []) {
        for (const d of definitions) this.register(d);
    }

    /**
     * Registra `definition`.
     *
     * @throws NodeGraphError (`node-signature`) se o nome já tem outra definição.
     */
    register(definition: AnyNodeDefinition): void {
        const known = this.#byName.get(definition.name);
        if (known !== undefined && known !== definition) {
            throw new NodeGraphError(
                'node-signature',
                `NodeRegistry: o nó '${definition.name}' já está registrado com outra definição`,
                [definition.name],
            );
        }
        this.#byName.set(definition.name, definition);
    }

    /**
     * Registra uma família de nós: os nós criados por função, com o que os distingue no nome (spec 049 — o nó que
     * guarda o atributo `h` é `set.storeAttribute.mesh.point.h.f32`). `resolve` recebe o que vem depois de `prefix` e
     * devolve a definição (a mesma a cada chamada), ou `undefined` se o nome não é da família.
     *
     * @throws NodeGraphError (`node-signature`) se o prefixo já tem outra família.
     */
    family(prefix: string, resolve: NodeFamily): void {
        const known = this.#families.find((f) => f.prefix === prefix);
        if (known !== undefined && known.resolve !== resolve) {
            throw new NodeGraphError(
                'node-signature',
                `NodeRegistry: a família '${prefix}' já está registrada com outra função`,
                [prefix],
            );
        }
        if (known === undefined) this.#families.push({ prefix, resolve });
    }

    /** A definição de nome `name` (registrada, ou de uma família), ou `undefined`. */
    get(name: string): AnyNodeDefinition | undefined {
        const known = this.#byName.get(name);
        if (known !== undefined) return known;
        for (const f of this.#families) {
            if (!name.startsWith(f.prefix)) continue;
            const made = f.resolve(name.slice(f.prefix.length));
            if (made?.name === name) return made;
        }
        return undefined;
    }

    /** Nomes registrados, em ordem de registro. */
    names(): readonly string[] {
        return [...this.#byName.keys()];
    }
}

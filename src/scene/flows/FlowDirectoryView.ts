import type { Resource } from '../contracts/Resource';
import type { ResourceDirectory } from '../contracts/ResourceDirectory';

/** Um pedido de um estágio ao diretório de recursos: o descritor de um Resource, ou um pool pela chave. */
export type DirectoryAccess =
    | {
          /** O Resource pedido. */
          readonly resource: Resource;
          /** O descritor dele. */
          readonly descId: string;
      }
    | {
          /** A chave do pool pedido. */
          readonly poolKey: string;
      };

/** Os pedidos por (Resource, descritor) que alcançam o dado de outro estágio. */
const BY_DESCRIPTOR: ReadonlySet<string> = new Set([
    'bufferOf',
    'textureOf',
    'textureViewOf',
    'ensureAllocated',
    'channelOf',
    'isProduced',
]);

/** Os pedidos por chave de pool. */
const BY_POOL: ReadonlySet<string> = new Set(['ensurePoolAllocated', 'channelOfPool']);

/**
 * A vista do diretório de recursos que um estágio recebe (spec 043): o mesmo diretório, avisando `onAccess` de cada
 * pedido que alcança um dado — o buffer, a textura, a série ou a marca de produção do descritor de um Resource, ou um
 * pool. Quem recebe o aviso confere o pedido contra o que o estágio declarou que lê e escreve. Os outros métodos (as
 * escritas da CPU, os amostradores, as consultas de estrutura) passam direto.
 */
export function watchDirectory(
    directory: ResourceDirectory,
    onAccess: (access: DirectoryAccess) => void,
): ResourceDirectory {
    // Montada uma vez, com cada método já embrulhado: o pedido de um `dispatch` é uma chamada comum, sem nada criado
    // nem procurado a cada quadro.
    const view: Record<string, unknown> = {};
    const target = directory as unknown as Record<string, unknown>;
    const seen = new Set<string>();
    for (
        let proto: object | null = directory;
        proto !== null && proto !== Object.prototype;
        proto = Object.getPrototypeOf(proto) as object | null
    ) {
        for (const property of Object.getOwnPropertyNames(proto)) {
            if (property === 'constructor' || seen.has(property)) continue;
            seen.add(property);
            const descriptor = Object.getOwnPropertyDescriptor(proto, property)!;
            if (typeof descriptor.value === 'function') {
                const method = descriptor.value as (...args: unknown[]) => unknown;
                view[property] = BY_DESCRIPTOR.has(property)
                    ? (resource: Resource, descId: string, ...rest: unknown[]): unknown => {
                          onAccess({ resource, descId });
                          return method.call(directory, resource, descId, ...rest);
                      }
                    : BY_POOL.has(property)
                      ? (poolKey: string, ...rest: unknown[]): unknown => {
                            onAccess({ poolKey });
                            return method.call(directory, poolKey, ...rest);
                        }
                      : method.bind(directory);
            } else {
                // Campo ou acessor: lido no diretório de verdade, que pode depender de campos privados.
                Object.defineProperty(view, property, {
                    get: () => target[property],
                    enumerable: descriptor.enumerable ?? false,
                });
            }
        }
    }
    return view as unknown as ResourceDirectory;
}

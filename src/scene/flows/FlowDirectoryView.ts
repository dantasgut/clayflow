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
    // Cada método é embrulhado uma vez: os pedidos de um `dispatch` não criam função nova a cada quadro.
    const wrapped = new Map<string, unknown>();
    return new Proxy(directory, {
        get(target, property): unknown {
            // Lido no diretório de verdade (não na vista): um acessor dele pode depender de campos privados.
            const value: unknown = Reflect.get(target, property, target);
            if (typeof property !== 'string' || typeof value !== 'function') return value;
            const known = wrapped.get(property);
            if (known !== undefined) return known;
            const method = value as (...args: unknown[]) => unknown;
            let wrapper: unknown;
            if (BY_DESCRIPTOR.has(property)) {
                wrapper = (resource: Resource, descId: string, ...rest: unknown[]): unknown => {
                    onAccess({ resource, descId });
                    return method.call(target, resource, descId, ...rest);
                };
            } else if (BY_POOL.has(property)) {
                wrapper = (poolKey: string, ...rest: unknown[]): unknown => {
                    onAccess({ poolKey });
                    return method.call(target, poolKey, ...rest);
                };
            } else {
                wrapper = method.bind(target);
            }
            wrapped.set(property, wrapper);
            return wrapper;
        },
    });
}

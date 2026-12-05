import { describe, expect, it } from 'vitest';
import { watchDirectory, type DirectoryAccess } from '../flows/FlowDirectoryView';
import type { Resource } from '../contracts/Resource';
import type { ResourceDirectory } from '../contracts/ResourceDirectory';

/** Um diretório mínimo que registra o que foi chamado nele. */
function fakeDirectory(): { directory: ResourceDirectory; calls: string[] } {
    const calls: string[] = [];
    const directory = {
        marker: 'diretório',
        bufferOf(_resource: Resource, descId: string) {
            calls.push(`bufferOf ${descId}`);
            return { id: descId };
        },
        isProduced(_resource: Resource, descId: string) {
            calls.push(`isProduced ${descId}`);
            return true;
        },
        ensurePoolAllocated(poolKey: string) {
            calls.push(`ensurePoolAllocated ${poolKey}`);
            return undefined;
        },
        samplerOf(_resource: Resource, descId: string) {
            calls.push(`samplerOf ${descId}`);
            return undefined;
        },
        whoAmI(this: { marker: string }) {
            return this.marker;
        },
    };
    return { directory: directory as unknown as ResourceDirectory, calls };
}

describe('watchDirectory (spec 043)', () => {
    it('avisa cada pedido que alcança um dado e devolve o que o diretório devolve', () => {
        // Arrange
        const { directory, calls } = fakeDirectory();
        const seen: DirectoryAccess[] = [];
        const resource = {} as Resource;
        const view = watchDirectory(directory, (a) => seen.push(a));

        // Act
        const buffer = view.bufferOf(resource, 'vertices');
        const produced = view.isProduced(resource, 'radiance');
        view.ensurePoolAllocated('Transform');

        // Assert
        expect(buffer).toEqual({ id: 'vertices' });
        expect(produced).toBe(true);
        expect(calls).toEqual([
            'bufferOf vertices',
            'isProduced radiance',
            'ensurePoolAllocated Transform',
        ]);
        expect(seen).toEqual([
            { resource, descId: 'vertices' },
            { resource, descId: 'radiance' },
            { poolKey: 'Transform' },
        ]);
    });

    it('deixa passar sem aviso o que não alcança dado de outro estágio', () => {
        // Arrange
        const { directory, calls } = fakeDirectory();
        const seen: DirectoryAccess[] = [];
        const view = watchDirectory(directory, (a) => seen.push(a));

        // Act
        view.samplerOf({} as Resource, 'linear');
        const who = (view as unknown as { whoAmI(): string }).whoAmI();

        // Assert: o método segue ligado ao diretório de verdade.
        expect(calls).toEqual(['samplerOf linear']);
        expect(who).toBe('diretório');
        expect(seen).toEqual([]);
    });
});

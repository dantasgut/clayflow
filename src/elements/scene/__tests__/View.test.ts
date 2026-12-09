import { describe, expect, it } from 'vitest';
import { Camera } from '../Camera';
import { OffscreenRenderTarget } from '../RenderTarget';
import { MAIN_VIEW, View } from '../View';

describe('View (spec 044, US6)', () => {
    it('a principal: sem câmera nem alvo próprios (a primeira câmera da cena no canvas)', () => {
        const view = new View();
        const d = view.getView();
        expect(d.key).toBe(MAIN_VIEW);
        expect(d.main).toBe(true);
        expect(d.target).toBeUndefined();
        expect(d.singletons).toBeUndefined();
    });

    it('uma vista a mais: a chave é o nome, o tamanho e o alvo são os do alvo fora da tela, a câmera é a dela', () => {
        const camera = new Camera({ fov: 1 });
        const target = new OffscreenRenderTarget({ width: 512, height: 256 });
        const view = new View({ name: 'mirror', camera, target });
        const d = view.getView();
        expect(d.key).toBe('mirror');
        expect(d.main).toBe(false);
        expect(d.size()).toEqual({ width: 512, height: 256 });
        expect(d.target).toEqual({ resource: target, descId: 'color' });
        expect(d.singletons?.get(Camera.schema.name)).toBe(camera);
        // A câmera da vista passa a ter a razão do alvo.
        expect(camera.data.aspectMode).toBe(1);
        expect(camera.data.aspect).toBe(2);
        // O alvo declara a textura de cor, do tamanho e do formato dados.
        expect(target.getDescriptors()).toEqual([
            {
                id: 'color',
                role: 'texture',
                textureShape: { format: 'rgba16float', width: 512, height: 256 },
            },
        ]);
    });

    it('o nome da principal é reservado', () => {
        const camera = new Camera();
        const target = new OffscreenRenderTarget({});
        expect(() => new View({ name: MAIN_VIEW, camera, target })).toThrow(/vista principal/);
    });
});

import { describe, expect, it } from 'vitest';
import { composeWgsl } from '../../../../scene/shaders/composeWgsl';
import { SCENE_BACKGROUND_COLOR, sceneBackgroundReady } from '../lighting';

// O fundo de uma cena sem céu: a mesma cor na limpeza do quadro e atrás da névoa (as cenas com névoa e sem céu
// saíam com o fundo preto).

describe('scene_background: o fundo sem céu', () => {
    it('sem contribuinte, o ponto devolve a cor do fundo da cena, não preto', () => {
        const source = composeWgsl(sceneBackgroundReady).spec.source;
        expect(source).toContain('fn scene_background(dir: vec3f) -> vec3f');
        expect(source).toContain(
            `return vec3f(${SCENE_BACKGROUND_COLOR.map((c) => c.toFixed(2)).join(', ')});`,
        );
        expect(SCENE_BACKGROUND_COLOR.every((c) => c > 0)).toBe(true);
    });
});
